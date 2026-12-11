using System.Buffers.Binary;
using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Terrain;

/// <summary>
/// Builds GPU-ready binary terrain tile meshes (`ARM1` format) on the C# server:
/// - Decodes swisstopo Quantized Mesh
/// - Projects to route-origin local ENU
/// - Runs 4-pass adaptive corridor carving so steep cliffs never spill onto asphalt
/// - Extrudes watertight perimeter skirts around all boundary half-edges to eliminate
///   holes & sky-cracks between adjacent tiles and LOD rings (z=14 / z=13 / z=11)
/// - Computes smooth vertex normals and exact SWISSIMAGE UVs
/// - Packs into a zero-copy little-endian binary buffer for direct Three.js upload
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
        float skirtDepthM = tier == "core" ? 18f : tier == "near" ? 45f : 140f;

        var (tlTx, tlTy) = SwissCoordinates.LonLatToMercatorTileFrac(bounds.WestDeg, bounds.NorthDeg, imgZoom);
        var (brTx, brTy) = SwissCoordinates.LonLatToMercatorTileFrac(bounds.EastDeg, bounds.SouthDeg, imgZoom);

        int minTx = (int)Math.Floor(tlTx);
        int maxTx = (int)Math.Floor(brTx);
        int minTy = (int)Math.Floor(tlTy);
        int maxTy = (int)Math.Floor(brTy);
        double spanTx = maxTx - minTx + 1;
        double spanTy = maxTy - minTy + 1;

        int vc = decoded.VertexCount;
        var easts = new List<double>(vc + 1024);
        var norths = new List<double>(vc + 1024);
        var elevations = new List<double>(vc + 1024);
        var uvs = new List<float>((vc + 1024) * 2);
        // 4-bit outer tile border bitmask (W=1, E=2, S=4, N=8) so skirts ONLY extrude on true outer tile borders
        var borderMasks = new List<byte>(vc + 1024);

        double lonSpan = bounds.EastDeg - bounds.WestDeg;
        double latSpan = bounds.NorthDeg - bounds.SouthDeg;

        for (int i = 0; i < vc; i++)
        {
            float u = decoded.UNorm[i];
            float v = decoded.VNorm[i];
            double lonDeg = bounds.WestDeg + u * lonSpan;
            double latDeg = bounds.SouthDeg + v * latSpan;
            double orthoH = decoded.Heights[i];

            byte mask = 0;
            if (u <= 1e-5f) mask |= 0x01;
            if (u >= 1f - 1e-5f) mask |= 0x02;
            if (v <= 1e-5f) mask |= 0x04;
            if (v >= 1f - 1e-5f) mask |= 0x08;
            borderMasks.Add(mask);

            var lv = SwissCoordinates.Wgs84ToLV95(latDeg, lonDeg, orthoH);
            easts.Add(lv.East);
            norths.Add(lv.North);
            elevations.Add(orthoH);

            var (mTx, mTy) = SwissCoordinates.LonLatToMercatorTileFrac(lonDeg, latDeg, imgZoom);
            uvs.Add((float)((mTx - minTx) / spanTx));
            uvs.Add((float)(1.0 - (mTy - minTy) / spanTy));
        }

        uint[] surfaceIndices = decoded.Indices;
        if (isNear && carver != null)
        {
            int subdivPasses = tier == "core" ? 4 : 2;
            surfaceIndices = carver.RefineAndCarveMesh(easts, norths, elevations, uvs, decoded.Indices, subdivPasses, borderMasks);
        }

        int surfVertCount = easts.Count;
        var posList = new List<float>(surfVertCount * 3 + 1024);
        var normList = new List<float>(surfVertCount * 3 + 1024);
        var uvOut = new List<float>(surfVertCount * 2 + 1024);
        var idxList = new List<uint>(surfaceIndices.Length + 1024);

        double origE = routeOrigin.East;
        double origN = routeOrigin.North;
        double origEle = routeOrigin.Elevation;

        for (int i = 0; i < surfVertCount; i++)
        {
            posList.Add((float)(easts[i] - origE));
            posList.Add((float)(elevations[i] + verticalBias - origEle));
            posList.Add((float)-(norths[i] - origN));
            normList.Add(0f); normList.Add(0f); normList.Add(0f);
            uvOut.Add(uvs[i * 2]);
            uvOut.Add(uvs[i * 2 + 1]);
        }

        // Compute smooth area-weighted surface normals AND track directed half-edges to locate tile boundaries
        var halfEdges = new HashSet<ulong>(surfaceIndices.Length);
        for (int t = 0; t + 2 < surfaceIndices.Length; t += 3)
        {
            uint ua = surfaceIndices[t], ub = surfaceIndices[t + 1], uc = surfaceIndices[t + 2];
            idxList.Add(ua); idxList.Add(ub); idxList.Add(uc);

            halfEdges.Add(((ulong)ua << 32) | ub);
            halfEdges.Add(((ulong)ub << 32) | uc);
            halfEdges.Add(((ulong)uc << 32) | ua);

            int i0 = (int)ua * 3, i1 = (int)ub * 3, i2 = (int)uc * 3;
            float ax = posList[i0], ay = posList[i0 + 1], az = posList[i0 + 2];
            float abx = posList[i1] - ax, aby = posList[i1 + 1] - ay, abz = posList[i1 + 2] - az;
            float acx = posList[i2] - ax, acy = posList[i2 + 1] - ay, acz = posList[i2 + 2] - az;

            float nx = aby * acz - abz * acy;
            float ny = abz * acx - abx * acz;
            float nz = abx * acy - aby * acx;

            normList[i0] += nx; normList[i0 + 1] += ny; normList[i0 + 2] += nz;
            normList[i1] += nx; normList[i1 + 1] += ny; normList[i1 + 2] += nz;
            normList[i2] += nx; normList[i2 + 1] += ny; normList[i2 + 2] += nz;
        }

        for (int i = 0; i < surfVertCount; i++)
        {
            int o = i * 3;
            float nx = normList[o], ny = normList[o + 1], nz = normList[o + 2];
            float len = MathF.Sqrt(nx * nx + ny * ny + nz * nz);
            if (len > 1e-6f)
            {
                float inv = 1f / len;
                normList[o] = nx * inv;
                normList[o + 1] = ny * inv;
                normList[o + 2] = nz * inv;
            }
            else
            {
                normList[o] = 0; normList[o + 1] = 1; normList[o + 2] = 0;
            }
        }

        // Emit watertight perimeter skirts along every boundary half-edge (eliminates all tile/LOD holes!)
        var skirtVertMap = new Dictionary<uint, uint>();
        uint GetSkirtVertex(uint surfIdx)
        {
            if (skirtVertMap.TryGetValue(surfIdx, out uint existing)) return existing;
            uint newIdx = (uint)(posList.Count / 3);
            int o = (int)surfIdx * 3;
            posList.Add(posList[o]);
            posList.Add(posList[o + 1] - skirtDepthM);
            posList.Add(posList[o + 2]);
            // Copy surface normal so skirt shading blends invisibly with the mountainside!
            normList.Add(normList[o]);
            normList.Add(normList[o + 1]);
            normList.Add(normList[o + 2]);
            uvOut.Add(uvOut[(int)surfIdx * 2]);
            uvOut.Add(uvOut[(int)surfIdx * 2 + 1]);
            skirtVertMap[surfIdx] = newIdx;
            return newIdx;
        }

        foreach (ulong he in halfEdges)
        {
            uint a = (uint)(he >> 32);
            uint b = (uint)(he & 0xFFFFFFFF);
            // ONLY extrude perimeter skirts along edges lying on the exact same outer tile border (W/E/S/N);
            // NEVER emit interior curtain walls!
            if ((borderMasks[(int)a] & borderMasks[(int)b]) == 0) continue;
            ulong twin = ((ulong)b << 32) | a;
            if (halfEdges.Contains(twin)) continue; // Interior edge

            // Boundary half-edge (a -> b): hang skirt quad downward with matching outward winding
            uint aDown = GetSkirtVertex(a);
            uint bDown = GetSkirtVertex(b);
            idxList.Add(b); idxList.Add(a); idxList.Add(bDown);
            idxList.Add(a); idxList.Add(aDown); idxList.Add(bDown);
        }

        int finalVertCount = posList.Count / 3;
        int finalIdxCount = idxList.Count;
        var positions = posList.ToArray();
        var normals = normList.ToArray();
        var uvsArr = uvOut.ToArray();
        var indices = idxList.ToArray();

        // Pack ARM1 binary response: 32-byte header + positions + normals + uvs + indices
        int posBytes = positions.Length * 4;
        int normBytes = normals.Length * 4;
        int uvBytes = uvsArr.Length * 4;
        int idxBytes = indices.Length * 4;
        var packet = new byte[32 + posBytes + normBytes + uvBytes + idxBytes];
        var span = packet.AsSpan();

        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(0, 4), MagicArm1);
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(4, 4), (uint)finalVertCount);
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(8, 4), (uint)finalIdxCount);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(12, 4), imgZoom);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(16, 4), minTx);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(20, 4), maxTx);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(24, 4), minTy);
        BinaryPrimitives.WriteInt32LittleEndian(span.Slice(28, 4), maxTy);

        int cursor = 32;
        Buffer.BlockCopy(positions, 0, packet, cursor, posBytes); cursor += posBytes;
        Buffer.BlockCopy(normals, 0, packet, cursor, normBytes); cursor += normBytes;
        Buffer.BlockCopy(uvsArr, 0, packet, cursor, uvBytes); cursor += uvBytes;
        Buffer.BlockCopy(indices, 0, packet, cursor, idxBytes);

        return packet;
    }
}
