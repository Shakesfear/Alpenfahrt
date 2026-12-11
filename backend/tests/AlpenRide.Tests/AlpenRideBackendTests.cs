using System.Buffers.Binary;
using System.Net.Http.Json;
using System.Text.Json;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Terrain;
using Microsoft.AspNetCore.Mvc.Testing;
using Xunit;

namespace AlpenRide.Tests;

public sealed class AlpenRideBackendTests
{
    [Fact]
    public void Wgs84ToLV95_MatchesBernOriginAndRoundTripsWithin5mm()
    {
        // Bern Old Observatory (46°57'08.66"N, 7°26'22.50"E on Bessel) -> (2,600,000, 1,200,000)
        var (east, north) = SwissCoordinates.BesselToLV95(46.0 + 57.0 / 60.0 + 8.66 / 3600.0, 7.0 + 26.0 / 60.0 + 22.5 / 3600.0);
        Assert.InRange(Math.Abs(east - 2_600_000.0), 0, 0.005);
        Assert.InRange(Math.Abs(north - 1_200_000.0), 0, 0.005);

        // Gotthard Pass WGS84 -> LV95 -> WGS84 round-trip
        var lv = SwissCoordinates.Wgs84ToLV95(46.5564, 8.5665, 2091.0);
        var (lat, lon, ele) = SwissCoordinates.LV95ToWgs84(lv.East, lv.North, lv.Elevation);
        Assert.InRange(Math.Abs(lat - 46.5564), 0, 1e-6);
        Assert.InRange(Math.Abs(lon - 8.5665), 0, 1e-6);
        Assert.Equal(2091.0, ele);
    }

    [Fact]
    public void RouteDeduplication_MergesDriftedOutAndBackOntoSingleRoad()
    {
        var stations = new List<RouteStation>();
        for (int i = 0; i <= 30; i++)
            stations.Add(new RouteStation { DistanceM = i * 10, East = 2_665_000, North = 1_260_000 + i * 10, ElevationM = 400 + i * 0.4, RoadWidthM = 6 });

        stations.Add(new RouteStation { DistanceM = 320, East = 2_665_025, North = 1_260_320, ElevationM = 412, RoadWidthM = 6 });
        stations.Add(new RouteStation { DistanceM = 350, East = 2_665_040, North = 1_260_325, ElevationM = 412, RoadWidthM = 6 });
        stations.Add(new RouteStation { DistanceM = 380, East = 2_665_015, North = 1_260_295, ElevationM = 411, RoadWidthM = 6 });

        for (int i = 0; i <= 25; i++)
            stations.Add(new RouteStation { DistanceM = 400 + i * 10, East = 2_665_007, North = 1_260_250 - i * 10, ElevationM = 400 + (25 - i) * 0.4, RoadWidthM = 6 });

        int merged = GpxAndRouteBuilder.DeduplicateSharedRoadStations(stations);
        Assert.True(merged >= 20);
        Assert.True(stations[^10].SharedRoad);
        Assert.InRange(Math.Abs(stations[^10].East - 2_665_000), 0, 0.2);
    }

    [Fact]
    public void QuantizedMeshAndCarver_DecodesCarvesAndPacksArm1BinaryMesh()
    {
        // Build minimal valid synthetic Cesium Quantized Mesh 1.0 buffer (4 vertices, 2 triangles)
        var raw = new byte[88 + 4 + 4 * 6 + 4 + 6 * 2];
        var span = raw.AsSpan();
        BinaryPrimitives.WriteSingleLittleEndian(span.Slice(24, 4), 1000f); // minH
        BinaryPrimitives.WriteSingleLittleEndian(span.Slice(28, 4), 1200f); // maxH
        int off = 88;
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(off, 4), 4); off += 4;
        // ZigZag u: 0, +32767, 0, -32767 -> 0, 32767, 32767, 0
        static ushort EncZZ(int v) => (ushort)((v << 1) ^ (v >> 31));
        ushort[] u = [EncZZ(0), EncZZ(32767), EncZZ(0), EncZZ(-32767)];
        ushort[] v = [EncZZ(0), EncZZ(0), EncZZ(32767), EncZZ(0)];
        ushort[] h = [EncZZ(16383), EncZZ(0), EncZZ(0), EncZZ(0)];
        foreach (var x in u) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), x); off += 2; }
        foreach (var x in v) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), x); off += 2; }
        foreach (var x in h) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), x); off += 2; }
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(off, 4), 2); off += 4;
        // High-water-mark indices for (0,1,2) and (0,2,3): codes = 0,0,0, 3,1,0
        ushort[] codes = [0, 0, 0, 3, 1, 0];
        foreach (var c in codes) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), c); off += 2; }

        var origin = SwissCoordinates.Wgs84ToLV95(46.55, 8.57, 1100);
        var route = new RoutePackage
        {
            Id = "test-route",
            OriginLV95 = origin,
            Stations = [
                new RouteStation { DistanceM = 0, East = origin.East, North = origin.North, ElevationM = 1100, RoadWidthM = 6 },
                new RouteStation { DistanceM = 100, East = origin.East, North = origin.North + 100, ElevationM = 1105, RoadWidthM = 6 },
            ],
        };
        var carver = new RouteCorridorCarver(route);
        var packet = TerrainMeshBuilder.BuildCarvedBinaryMesh(raw, 14, 17162, 12440, "core", origin, carver);

        Assert.Equal(TerrainMeshBuilder.MagicArm1, BinaryPrimitives.ReadUInt32LittleEndian(packet.AsSpan(0, 4)));
        uint vertCount = BinaryPrimitives.ReadUInt32LittleEndian(packet.AsSpan(4, 4));
        uint idxCount = BinaryPrimitives.ReadUInt32LittleEndian(packet.AsSpan(8, 4));
        // 4 base vertices + 4 perimeter skirt vertices = at least 8; 2 base tris + 8 skirt tris = at least 30 indices
        Assert.True(vertCount >= 8);
        Assert.True(idxCount >= 30);
        Assert.Equal(32 + (int)vertCount * 32 + (int)idxCount * 4, packet.Length);
    }

    [Fact]
    public void TerrainMeshBuilder_NeverEmitsInteriorSkirtWallsAcrossSubdividedRoad()
    {
        // Synthetic 3x3 grid tile (9 verts, 8 tris) with a road running right across its interior center
        var raw = new byte[88 + 4 + 9 * 6 + 4 + 24 * 2];
        var span = raw.AsSpan();
        BinaryPrimitives.WriteSingleLittleEndian(span.Slice(24, 4), 350f);
        BinaryPrimitives.WriteSingleLittleEndian(span.Slice(28, 4), 450f);
        int off = 88;
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(off, 4), 9); off += 4;

        static ushort EncZZ(int v) => (ushort)((v << 1) ^ (v >> 31));
        // 9 vertices ordered by first appearance in HWM triangulation (3x3 grid)
        // idx: 0=(0,0), 1=(0.5,0), 2=(0.5,0.5), 3=(0,0.5), 4=(1,0), 5=(1,0.5), 6=(0.5,1), 7=(0,1), 8=(1,1)
        int[] uVals = [0, 16384, 16384, 0, 32767, 32767, 16384, 0, 32767];
        int[] vVals = [0, 0, 16384, 16384, 0, 16384, 32767, 32767, 32767];
        int[] hVals = [10000, 12000, 18000, 14000, 10000, 14000, 24000, 20000, 20000];

        int prev = 0;
        foreach (var val in uVals) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), EncZZ(val - prev)); prev = val; off += 2; }
        prev = 0;
        foreach (var val in vVals) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), EncZZ(val - prev)); prev = val; off += 2; }
        prev = 0;
        foreach (var val in hVals) { BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), EncZZ(val - prev)); prev = val; off += 2; }

        // 8 CCW triangles covering the 2x2 quads in HWM first-appearance order
        uint[] tris =
        [
            0, 1, 2,  0, 2, 3,
            1, 4, 5,  1, 5, 2,
            3, 2, 6,  3, 6, 7,
            2, 5, 8,  2, 8, 6,
        ];
        BinaryPrimitives.WriteUInt32LittleEndian(span.Slice(off, 4), 8); off += 4;
        uint highest = 0;
        foreach (var idx in tris)
        {
            uint code = highest - idx;
            BinaryPrimitives.WriteUInt16LittleEndian(span.Slice(off, 2), (ushort)code);
            off += 2;
            if (code == 0) highest++;
        }

        // Put a road directly across the center of tile (14, 17136, 12515) so adaptive subdivision splits interior triangles
        var bounds = SwissCoordinates.GetGeodeticTileBounds(17136, 12515, 14);
        double midLat = (bounds.SouthDeg + bounds.NorthDeg) * 0.5;
        double midLon = (bounds.WestDeg + bounds.EastDeg) * 0.5;
        var origin = SwissCoordinates.Wgs84ToLV95(midLat, midLon, 380);
        var route = new RoutePackage
        {
            Id = "subdiv-test",
            OriginLV95 = origin,
            Stations =
            [
                new RouteStation { DistanceM = 0, East = origin.East - 80, North = origin.North, ElevationM = 380, RoadWidthM = 6 },
                new RouteStation { DistanceM = 80, East = origin.East, North = origin.North, ElevationM = 380, RoadWidthM = 6 },
                new RouteStation { DistanceM = 160, East = origin.East + 80, North = origin.North, ElevationM = 380, RoadWidthM = 6 },
            ],
        };

        var carver = new RouteCorridorCarver(route);
        var packet = TerrainMeshBuilder.BuildCarvedBinaryMesh(raw, 14, 17136, 12515, "core", origin, carver);
        uint vc = BinaryPrimitives.ReadUInt32LittleEndian(packet.AsSpan(4, 4));
        uint ic = BinaryPrimitives.ReadUInt32LittleEndian(packet.AsSpan(8, 4));
        // Confirm subdivision actually happened
        Assert.True(vc > 30);

        // Compute outer XZ tile bounding box
        float minX = float.PositiveInfinity, maxX = float.NegativeInfinity;
        float minZ = float.PositiveInfinity, maxZ = float.NegativeInfinity;
        var pos = new float[vc * 3];
        Buffer.BlockCopy(packet, 32, pos, 0, pos.Length * 4);
        for (int i = 0; i < vc; i++)
        {
            minX = MathF.Min(minX, pos[i * 3]);
            maxX = MathF.Max(maxX, pos[i * 3]);
            minZ = MathF.Min(minZ, pos[i * 3 + 2]);
            maxZ = MathF.Max(maxZ, pos[i * 3 + 2]);
        }

        // Verify ZERO vertical skirt triangles exist inside the tile interior!
        var indices = new uint[ic];
        Buffer.BlockCopy(packet, 32 + (int)vc * 32, indices, 0, indices.Length * 4);
        int borderSkirts = 0;
        int interiorSkirts = 0;
        for (int t = 0; t + 2 < ic; t += 3)
        {
            int ia = (int)indices[t] * 3, ib = (int)indices[t + 1] * 3, ic2 = (int)indices[t + 2] * 3;
            float ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
            float bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
            float cx = pos[ic2], cy = pos[ic2 + 1], cz = pos[ic2 + 2];
            float areaXZ = MathF.Abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) * 0.5f;
            float dy = MathF.Max(ay, MathF.Max(by, cy)) - MathF.Min(ay, MathF.Min(by, cy));
            if (areaXZ < 0.05f && dy > 15f)
            {
                float mx = (ax + bx + cx) / 3f;
                float mz = (az + bz + cz) / 3f;
                bool onOuterBorder = (mx - minX < 15f) || (maxX - mx < 15f) || (mz - minZ < 15f) || (maxZ - mz < 15f);
                if (onOuterBorder) borderSkirts++;
                else interiorSkirts++;
            }
        }

        Assert.True(borderSkirts >= 16);
        Assert.Equal(0, interiorSkirts);
    }

    [Fact]
    public async Task ApiEndpoints_ServeHealthRoutesAndWeatherPresets()
    {
        Environment.SetEnvironmentVariable("CYCLING_DB_PATH", ":memory:");
        await using var factory = new WebApplicationFactory<Program>();
        using var client = factory.CreateClient();

        var health = await client.GetFromJsonAsync<JsonElement>("/api/health");
        Assert.Equal("ok", health.GetProperty("status").GetString());
        Assert.Contains(".NET 9", health.GetProperty("service").GetString());

        var routes = await client.GetFromJsonAsync<JsonElement>("/api/routes");
        Assert.True(routes.GetProperty("routes").GetArrayLength() >= 4);

        var presets = await client.GetFromJsonAsync<JsonElement>("/api/weather/presets");
        Assert.True(presets.GetProperty("presets").TryGetProperty("alpine_morning", out _));
        Assert.True(presets.GetProperty("presets").TryGetProperty("thunderstorm", out _));
    }
}
