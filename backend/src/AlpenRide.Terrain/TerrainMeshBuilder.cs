using System.Buffers.Binary;
using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Terrain;

/// <summary>
/// Builds GPU-ready binary terrain tile meshes (`ARM1` format) on the C# server:
/// decodes swisstopo Quantized Mesh, projects to route-origin local ENU, runs 3-pass
/// adaptive corridor carving, computes smooth vertex normals and exact SWISSIMAGE UVs,
/// and packs into a zero-copy little-endian binary buffer for direct Three.js upload.
/// </summary>
public static class TerrainMeshBuilder
{
    public const uint MagicArm1 = 0x41524D31; // "ARM1"

    public static byte[] BuildCarvedBinaryMesh(
        ReadOnlySpan<byte> rawQuantizedMesh,
        int z,
        int x,
        int y,
        string tier,
        LV95Coordinate routeOrigin,
        RouteCorridorCarver? carver)
    {
        var decoded = QuantizedMeshDecoder.Parse(rawQuantizedMesh);
        var bounds = SwissCoordinates.GetGeodeticTileBounds(x, y, z);

        bool isNear = tier != "far";
        int imgZoom = tier == "core" ? 16 : tier == "near" ? 15 : 13;
        double verticalBias = tier == "core" ? 0.0 : tier == "near" ? -0.2 : -6.0;

        var (tlTx, tlTy) = SwissCoordinates.LonLatToMercatorTileFrac(bounds.WestDeg, bounds.NorthDeg, imgZoom);
        var (brTx, brTy) = SwissCoordinates.LonLatToMercatorTileFrac(bounds.EastDeg, bounds.SouthDeg, imgZoom);

        int minTx = (int)Math.Floor(tlTx);
        int maxTx = (int)Math.Floor(brTx);
        int minTy = (int)Math.Floor(tlTy);
        int maxTy = (int)Math.Floor(brTy);
        double spanTx = maxTx - minTx + 1;
        double spanTy = maxTy - minTy + 1;

        int vc = decoded.VertexCount;
        var easts = new List<double>(vc + 512);
        var norths = new List<double>(vc + 512);
        var elevations = new List<double>(vc + 512);
        var uvs = new List<float>((vc + 512) * 2);

        double lonSpan = bounds.EastDeg - bounds.WestDeg;
        double latSpan = bounds.NorthDeg - bounds.SouthDeg;

        for (int i = 0; i < vc; i++)
        {
            double lonDeg = bounds.WestDeg + decoded.UNorm[i] * lonSpan;
            double latDeg = bounds.SouthDeg + decoded.VNorm[i] * latSpan;
            double orthoH = decoded.Heights[i];

            var lv = SwissCoordinates.Wgs84ToLV95(latDeg, lonDeg, orthoH);
            easts.Add(lv.East);
            norths.Add(lv.North);
            elevations.Add(orthoH);

            var (mTx, mTy) = SwissCoordinates.LonLatToMercatorTileFrac(lonDeg, latDeg, imgZoom);
            uvs.Add((float)((mTx - minTx) / spanTx));
            uvs.Add((float)(1.0 - (mTy - minTy) / spanTy));
        }

        uint[] finalIndices = decoded.Indices;
        if (isNear && carver != null)
        {
            int subdivPasses = tier == "core" ? 3 : 2;
            finalIndices = carver.RefineAndCarveMesh(easts, norths, elevations, uvs, decoded.Indices, subdivPasses);
        }

        int finalVertCount = easts.Count;
        var positions = new float[finalVertCount * 3];
        double origE = routeOrigin.East;
        double origN = routeOrigin.North;
        double origEle = routeOrigin.Elevation;

        for (int i = 0; i < finalVertCount; i++)
        {
            positions[i * 3] = (float)(easts[i] - origE);
            positions[i * 3 + 1] = (float)(elevations[i] + verticalBias - origEle);
            positions[i * 3 + 2] = (float)-(norths[i] - origN);
        }

        // Compute smooth area-weighted vertex normals in compiled C#
        var normals = new float[finalVertCount * 3];
        for (int t = 0; t + 2 < finalIndices.Length; t += 3)
        {
            int i0 = (int)finalIndices[t] * 3;
            int i1 = (int)finalIndices[t + 1] * 3;
            int i2 = (int)finalIndices[t + 2] * 3;

            float ax = positions[i0], ay = positions[i0 + 1], az = positions[i0 + 2];
            float abx = positions[i1] - ax, aby = positions[i1 + 1] - ay, abz = positions[i1 + 2] - az;
            float acx = positions[i2] - ax, acy = positions[i2 + 1] - ay, acz = positions[i2 + 2] - az;

            float nx = aby * acz - abz * acy;
            float ny = abz * acx - abx * acz;
            float nz = abx * acy - aby * acx;

            normals[i0] += nx; normals[i0 + 1] += ny; normals[i0 + 2] += nz;
            normals[i1] += nx; normals[i1 + 1] += ny; normals[i1 + 2] += nz;
            normals[i2] += nx; normals[i2 + 1] += ny; normals[i2 + 2] += nz;
        }
        for (int i = 0; i < finalVertCount; i++)
        {
            int o = i * 3;
            float nx = normals[o], ny = normals[o + 1], nz = normals[o + 2];
            float len = MathF.Sqrt(nx * nx + ny * ny + nz * nz);
            if (len > 1e-6f)
            {
                float inv = 1f / len;
                normals[o] = nx * inv;
                normals[o + 1] = ny * inv;
                normals[o + 2] = nz * inv;
            }
            else
            {
                normals[o] = 0; normals[o + 1] = 1; normals[o + 2] = 0;
            }
        }

        // Pack ARM1 binary response: 32-byte header + positions + normals + uvs + indices
        int posBytes = positions.Length * 4;
        int normBytes = normals.Length * 4;
        int uvBytes = finalVertCount * 2 * 4;
        int idxBytes = finalIndices.Length * 4;
        var packet = new byte[32 + posBytes + normBytes + uvBytes + idxBytes];
        var span = packet.AsSpan();

        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(0, 4), MagicArm1);
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(4, 4), (uint)finalVertCount);
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(8, 4), (uint)finalIndices.Length);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(12, 4), imgZoom);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(16, 4), minTx);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(20, 4), maxTx);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(24, 4), minTy);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(28, 4), maxTy);

        int cursor = 32;
        Buffer.BlockCopy(positions, 0, packet, cursor, posBytes); cursor += posBytes;
        Buffer.BlockCopy(normals, 0, packet, cursor, normBytes); cursor += normBytes;
        for (int i = 0; i < finalVertCount * 2; i++)
        {
            BinaryPrimitives.WriteSingleLittleEndian(span.Slice(cursor, 4), uvs[i]);
            cursor += 4;
        }
        Buffer.BlockCopy(finalIndices, 0, packet, cursor, idxBytes);

        return packet;
    }
}
