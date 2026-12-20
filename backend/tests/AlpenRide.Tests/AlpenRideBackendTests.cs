using System.Buffers.Binary;
using System.Net.Http.Json;
using System.Text;
using System.Text.Json;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Terrain;
using AlpenRide.Vector;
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
        var tempDownloads = Path.Combine(Path.GetTempPath(), $"alpenride_dl_{Guid.NewGuid():N}");
        var prevDownloads = Environment.GetEnvironmentVariable("ALPENRIDE_DOWNLOADS_DIR");
        Environment.SetEnvironmentVariable("CYCLING_DB_PATH", ":memory:");
        Environment.SetEnvironmentVariable("ALPENRIDE_DOWNLOADS_DIR", tempDownloads);
        try
        {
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

        // Phase B4: Ride persistence + binary .FIT & .GPX export endpoints
        var rideReq = new RideSession
        {
            RouteId = "swiss-gotthard-tremola",
            RouteName = "Gotthard Test Ride",
            StartedAtUnixMs = 1_750_000_000_000,
            Samples =
            [
                new RideSample { ElapsedSec = 0, Lat = 46.530, Lon = 8.560, ElevationM = 1180, DistanceM = 0, SpeedMs = 5.5, PowerW = 240, CadenceRpm = 84, HeartRateBpm = 148, Grade = 0.06 },
                new RideSample { ElapsedSec = 5, Lat = 46.5303, Lon = 8.5602, ElevationM = 1182, DistanceM = 27.5, SpeedMs = 5.5, PowerW = 260, CadenceRpm = 86, HeartRateBpm = 152, Grade = 0.07 },
            ],
        };
        var saveRes = await client.PostAsJsonAsync("/api/rides", rideReq);
        Assert.Equal(System.Net.HttpStatusCode.Created, saveRes.StatusCode);
        var savedJson = await saveRes.Content.ReadFromJsonAsync<JsonElement>();
        var savedId = savedJson.GetProperty("ride").GetProperty("id").GetString();
        Assert.False(string.IsNullOrEmpty(savedId));

        // POST /api/rides automatically saves the .FIT file to the server's Downloads directory (basename only in JSON)
        var autoSavedFileName = savedJson.GetProperty("serverFitFile").GetString();
        Assert.False(string.IsNullOrWhiteSpace(autoSavedFileName));
        Assert.Equal(autoSavedFileName, Path.GetFileName(autoSavedFileName));
        Assert.True(savedJson.GetProperty("serverFitBytes").GetInt32() > 40);
        var autoSavedFiles = Directory.GetFiles(tempDownloads, "*.fit");
        Assert.Single(autoSavedFiles);
        var autoSavedBytes = File.ReadAllBytes(autoSavedFiles[0]);

        var ridesList = await client.GetFromJsonAsync<JsonElement>("/api/rides");
        Assert.True(ridesList.GetProperty("rides").GetArrayLength() >= 1);

        // GET export.fit stays pure (no hidden server Downloads write or local path header leak)
        Directory.Delete(tempDownloads, true);
        var fitRes = await client.GetAsync($"/api/rides/{savedId}/export.fit");
        fitRes.EnsureSuccessStatusCode();
        var fitBytes = await fitRes.Content.ReadAsByteArrayAsync();
        Assert.True(fitBytes.Length > 40);
        Assert.Equal(".FIT", Encoding.ASCII.GetString(fitBytes, 8, 4));
        Assert.Equal(autoSavedBytes, fitBytes);
        Assert.False(fitRes.Headers.Contains("X-Server-Fit-Path"));
        Assert.False(Directory.Exists(tempDownloads));

        // Explicit POST save-to-downloads writes the workstation copy deterministically without leaking full path
        var saveDlRes = await client.PostAsync($"/api/rides/{savedId}/save-to-downloads", null);
        saveDlRes.EnsureSuccessStatusCode();
        var saveDlJson = await saveDlRes.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(saveDlJson.GetProperty("saved").GetBoolean());
        var savedFileName = saveDlJson.GetProperty("fileName").GetString();
        Assert.Equal(autoSavedFileName, savedFileName);
        var savedFiles = Directory.GetFiles(tempDownloads, "*.fit");
        Assert.Single(savedFiles);
        Assert.Equal(fitBytes, File.ReadAllBytes(savedFiles[0]));

        // Saving the same ride twice keeps a single deterministic file in server Downloads
        var saveDlRes2 = await client.PostAsync($"/api/rides/{savedId}/save-to-downloads", null);
        saveDlRes2.EnsureSuccessStatusCode();
        Assert.Single(Directory.GetFiles(tempDownloads, "*.fit"));

        var gpxXml = await client.GetStringAsync($"/api/rides/{savedId}/export.gpx");
        Assert.Contains("<gpx", gpxXml);
        Assert.Contains("<gpxtpx:hr>152</gpxtpx:hr>", gpxXml);
        Assert.Contains("<power>260</power>", gpxXml);

        var delRes = await client.DeleteAsync($"/api/rides/{savedId}");
        Assert.Equal(System.Net.HttpStatusCode.OK, delRes.StatusCode);
        }
        finally
        {
            Environment.SetEnvironmentVariable("ALPENRIDE_DOWNLOADS_DIR", prevDownloads);
            if (Directory.Exists(tempDownloads)) Directory.Delete(tempDownloads, true);
        }
    }

    [Fact]
    public void MvtDecoderAndVectorProcessor_DecodesSyntheticTileAndPacksArv1Bundle()
    {
        static void WriteVarint(List<byte> buf, ulong v)
        {
            while (v >= 0x80) { buf.Add((byte)((v & 0x7F) | 0x80)); v >>= 7; }
            buf.Add((byte)v);
        }
        static uint ZigZag(int v) => (uint)((v << 1) ^ (v >> 31));
        static void WriteFieldBytes(List<byte> buf, int field, ReadOnlySpan<byte> data)
        {
            WriteVarint(buf, (ulong)((field << 3) | 2));
            WriteVarint(buf, (ulong)data.Length);
            buf.AddRange(data.ToArray());
        }
        static void WriteFieldVarint(List<byte> buf, int field, ulong v)
        {
            WriteVarint(buf, (ulong)((field << 3) | 0));
            WriteVarint(buf, v);
        }
        static byte[] BuildValueString(string s)
        {
            var b = new List<byte>();
            WriteFieldBytes(b, 1, Encoding.UTF8.GetBytes(s));
            return b.ToArray();
        }
        static byte[] BuildPackedUints(params uint[] vals)
        {
            var b = new List<byte>();
            foreach (var v in vals) WriteVarint(b, v);
            return b.ToArray();
        }
        static byte[] BuildLayer(string name, int geomType, string propKey, string propVal, uint[] geomCmds)
        {
            var feat = new List<byte>();
            WriteFieldBytes(feat, 2, BuildPackedUints(0, 0)); // tags: key[0] = val[0]
            WriteFieldVarint(feat, 3, (ulong)geomType);
            WriteFieldBytes(feat, 4, BuildPackedUints(geomCmds));

            var layer = new List<byte>();
            WriteFieldBytes(layer, 1, Encoding.UTF8.GetBytes(name));
            WriteFieldBytes(layer, 2, feat.ToArray());
            WriteFieldBytes(layer, 3, Encoding.UTF8.GetBytes(propKey));
            WriteFieldBytes(layer, 4, BuildValueString(propVal));
            WriteFieldVarint(layer, 5, 4096); // extent
            return layer.ToArray();
        }

        // MVT command encoding: MoveTo(1, count=1) = (1<<3)|1 = 9; LineTo(2, count=3) = (3<<3)|2 = 26; ClosePath(7, 1) = (1<<3)|7 = 15
        // Water square CW in tile coords (signed area < 0): (500,500) -> (2500,500) -> (2500,2500) -> (500,2500)
        // Wait: in MVT screen-Y-down coords: RingSignedArea2 = sum (bx-ax)*(by+ay).
        // CW in screen-Y-down: (500,500)->(2500,500)->(2500,2500)->(500,2500):
        //   (2000)*(1000) + 0 + (-2000)*(5000) + 0 = 2e6 - 10e6 = -8e6 (< 0 => outer ring!)
        // Island hole CCW in screen-Y-down: (1000,1000)->(1000,1500)->(1500,1500)->(1500,1000) -> signed area > 0!
        uint[] waterGeom =
        [
            9, ZigZag(500), ZigZag(500),
            26, ZigZag(2000), ZigZag(0), ZigZag(0), ZigZag(2000), ZigZag(-2000), ZigZag(0),
            15,
            // Hole starting from last cursor (500,2500) -> (1000,1000) delta=(500,-1500)
            9, ZigZag(500), ZigZag(-1500),
            26, ZigZag(0), ZigZag(500), ZigZag(500), ZigZag(0), ZigZag(0), ZigZag(-500),
            15,
        ];
        // Forest square in bottom-right: (3000,3000)->(3800,3000)->(3800,3800)->(3000,3800)
        uint[] forestGeom =
        [
            9, ZigZag(3000), ZigZag(3000),
            26, ZigZag(800), ZigZag(0), ZigZag(0), ZigZag(800), ZigZag(-800), ZigZag(0),
            15,
        ];
        // Primary road LineString: (100,200) -> (3900,200)
        uint[] roadGeom =
        [
            9, ZigZag(100), ZigZag(200),
            (1u << 3) | 2u, ZigZag(3800), ZigZag(0),
        ];

        var tileBytes = new List<byte>();
        WriteFieldBytes(tileBytes, 3, BuildLayer("water", 3, "class", "lake", waterGeom));
        WriteFieldBytes(tileBytes, 3, BuildLayer("landcover", 3, "class", "wood", forestGeom));
        WriteFieldBytes(tileBytes, 3, BuildLayer("transportation", 2, "class", "primary", roadGeom));

        var processed = SwissVectorTileProcessor.ProcessTile(tileBytes.ToArray(), 8568, 5742);
        Assert.Equal(256 * 256, processed.Mask256.Length);
        Assert.Single(processed.WaterPolygons);
        Assert.Equal("lake", processed.WaterPolygons[0].WaterClass);
        Assert.Single(processed.WaterPolygons[0].HolesLV95);
        Assert.Single(processed.RoadPolylines);
        Assert.Equal(2, processed.RoadPolylines[0].ClassCode); // primary = 2

        // Check rasterized water bit inside lake (e.g. tile pixel 700,700 -> mask pixel ~43,43)
        Assert.True((processed.Mask256[43 * 256 + 43] & LandcoverBits.Water) != 0);
        // Inside island hole (1250,1250 -> mask pixel 78,78) even-odd scanline leaves water bit cleared!
        Assert.True((processed.Mask256[78 * 256 + 78] & LandcoverBits.Water) == 0);
        // Inside forest (3400,3400 -> mask pixel 212,212)
        Assert.True((processed.Mask256[212 * 256 + 212] & LandcoverBits.Forest) != 0);

        var bundle = SwissVectorTileProcessor.PackRouteVectorBundle([processed]);
        Assert.Equal(SwissVectorTileProcessor.MagicArv1, BinaryPrimitives.ReadUInt32LittleEndian(bundle.AsSpan(0, 4)));
        Assert.Equal(1u, BinaryPrimitives.ReadUInt32LittleEndian(bundle.AsSpan(4, 4)));
        Assert.Equal(1u, BinaryPrimitives.ReadUInt32LittleEndian(bundle.AsSpan(8, 4)));
        Assert.Equal(1u, BinaryPrimitives.ReadUInt32LittleEndian(bundle.AsSpan(12, 4)));
    }

    [Fact]
    public void ActivityExporter_GeneratesValidBinaryFitWithCrcAndGpxWithExtensions()
    {
        var session = new RideSession
        {
            Id = "ride-unit-1",
            RouteId = "swiss-gotthard-tremola",
            RouteName = "St. Gotthard Pass",
            StartedAtUnixMs = 1_750_000_000_000,
            DurationSec = 10,
            TotalDistanceM = 85.0,
            TotalAscentM = 6.0,
            AvgPowerW = 250,
            MaxPowerW = 280,
            AvgSpeedKmh = 30.6,
            AvgCadenceRpm = 88,
            AvgHeartRateBpm = 154,
            Samples =
            [
                new RideSample { ElapsedSec = 0, Lat = 46.5564, Lon = 8.5665, ElevationM = 2085, DistanceM = 0, SpeedMs = 8.0, PowerW = 220, CadenceRpm = 86, HeartRateBpm = 150, Grade = 0.07 },
                new RideSample { ElapsedSec = 10, Lat = 46.5570, Lon = 8.5670, ElevationM = 2091, DistanceM = 85, SpeedMs = 8.5, PowerW = 280, CadenceRpm = 90, HeartRateBpm = 158, Grade = 0.07 },
            ],
        };

        var fit = ActivityExporter.ExportFit(session);
        Assert.Equal(14, fit[0]); // 14-byte FIT header
        Assert.Equal(".FIT", Encoding.ASCII.GetString(fit, 8, 4));
        uint dataSize = BinaryPrimitives.ReadUInt32LittleEndian(fit.AsSpan(4, 4));
        Assert.Equal(14 + (int)dataSize + 2, fit.Length);
        ushort headerCrc = BinaryPrimitives.ReadUInt16LittleEndian(fit.AsSpan(12, 2));
        Assert.Equal(ActivityExporter.ComputeFitCrc16(fit.AsSpan(0, 12)), headerCrc);
        ushort fileCrc = BinaryPrimitives.ReadUInt16LittleEndian(fit.AsSpan(fit.Length - 2, 2));
        Assert.Equal(ActivityExporter.ComputeFitCrc16(fit.AsSpan(0, fit.Length - 2)), fileCrc);

        // Verify FIT binary encodes GPS semicircles and sub_sport=58 (virtual_activity) so Strava displays the route map
        var parsedSession = ParseFitSessionAndRecords(fit);
        Assert.Equal((byte)2, parsedSession.Sport);
        Assert.Equal((byte)58, parsedSession.SubSport);
        Assert.Equal(2, parsedSession.RecordGpsCount);
        Assert.InRange(parsedSession.FirstLatDeg, 46.556, 46.557);
        Assert.InRange(parsedSession.FirstLonDeg, 8.566, 8.567);

        // Without GPS coordinates, sub_sport falls back to 6 (indoor_cycling)
        var noGpsSession = new RideSession
        {
            Id = "fit-nogps",
            RouteId = "indoor",
            RouteName = "ERG Session",
            StartedAtUnixMs = session.StartedAtUnixMs,
            DurationSec = 10,
            Samples = [new RideSample { ElapsedSec = 0, Lat = 0, Lon = 0, PowerW = 200 }],
        };
        var parsedNoGps = ParseFitSessionAndRecords(ActivityExporter.ExportFit(noGpsSession));
        Assert.Equal((byte)6, parsedNoGps.SubSport);
        Assert.Equal(0, parsedNoGps.RecordGpsCount);

        var gpx = ActivityExporter.ExportGpx(session);
        Assert.Contains("xmlns:gpxtpx=", gpx);
        Assert.Contains("<name>St. Gotthard Pass</name>", gpx);
        Assert.Contains("<gpxtpx:hr>158</gpxtpx:hr>", gpx);
        Assert.Contains("<gpxtpx:cad>90</gpxtpx:cad>", gpx);
        Assert.Contains("<power>280</power>", gpx);
    }

    private static (byte Sport, byte SubSport, int RecordGpsCount, double FirstLatDeg, double FirstLonDeg) ParseFitSessionAndRecords(byte[] fit)
    {
        int headerSize = fit[0];
        uint dataSize = BinaryPrimitives.ReadUInt32LittleEndian(fit.AsSpan(4, 4));
        int pos = headerSize;
        int end = headerSize + (int)dataSize;
        var defs = new Dictionary<int, (ushort GlobalMsg, List<(byte Num, byte Size)> Fields)>();
        byte sport = 0, subSport = 0;
        int gpsCount = 0;
        double firstLat = 0, firstLon = 0;

        while (pos < end)
        {
            byte hdr = fit[pos++];
            int local = hdr & 0x0F;
            if ((hdr & 0x40) != 0)
            {
                pos++; // reserved
                pos++; // arch (LE)
                ushort globalMsg = BinaryPrimitives.ReadUInt16LittleEndian(fit.AsSpan(pos, 2));
                pos += 2;
                byte numFields = fit[pos++];
                var fields = new List<(byte Num, byte Size)>(numFields);
                for (int i = 0; i < numFields; i++)
                {
                    byte fNum = fit[pos++];
                    byte fSize = fit[pos++];
                    pos++; // base type
                    fields.Add((fNum, fSize));
                }
                defs[local] = (globalMsg, fields);
            }
            else
            {
                var (globalMsg, fields) = defs[local];
                int recLat = int.MaxValue, recLon = int.MaxValue;
                foreach (var (fNum, fSize) in fields)
                {
                    if (globalMsg == 18 && fNum == 5 && fSize == 1) sport = fit[pos];
                    else if (globalMsg == 18 && fNum == 6 && fSize == 1) subSport = fit[pos];
                    else if (globalMsg == 20 && fNum == 0 && fSize == 4) recLat = BinaryPrimitives.ReadInt32LittleEndian(fit.AsSpan(pos, 4));
                    else if (globalMsg == 20 && fNum == 1 && fSize == 4) recLon = BinaryPrimitives.ReadInt32LittleEndian(fit.AsSpan(pos, 4));
                    pos += fSize;
                }
                if (globalMsg == 20 && recLat != int.MaxValue && recLon != int.MaxValue)
                {
                    if (gpsCount == 0)
                    {
                        firstLat = recLat * (180.0 / 2147483648.0);
                        firstLon = recLon * (180.0 / 2147483648.0);
                    }
                    gpsCount++;
                }
            }
        }
        return (sport, subSport, gpsCount, firstLat, firstLon);
    }

    [Fact]
    public void SanitizeRouteElevations_BridgesRiverDtmDropoutAndClampsCliffSpikes()
    {
        // Simulate Evening_Ride Limmat viaduct dropout: flat 363m approach -> drops 17m into 346m riverbed -> climbs back to 365m
        double[] profile = [363, 363, 363, 356, 349, 346, 347, 352, 359, 364, 365, 365];
        var stations = new List<RouteStation>();
        for (int i = 0; i < profile.Length; i++)
        {
            stations.Add(new RouteStation
            {
                DistanceM = i * 10.0,
                East = 2_660_000 + i * 10.0,
                North = 1_260_000,
                ElevationM = profile[i],
                RoadWidthM = 6.0,
                Structure = "normal",
            });
        }
        var route = new RoutePackage
        {
            Id = "bridge-test",
            IsSwiss = true,
            OriginLV95 = new LV95Coordinate(2_660_000, 1_260_000, 363),
            Stations = stations,
        };

        bool repaired = GpxAndRouteBuilder.SanitizeRouteElevations(route);
        Assert.True(repaired);
        // Center of river bridge must now sit cleanly on the ~363–364m bridge deck and be tagged "bridge"
        Assert.InRange(route.Stations[5].ElevationM, 362.0, 365.5);
        Assert.Equal("bridge", route.Stations[5].Structure);
        // No unphysical >17% cliff grades remain anywhere
        Assert.All(route.Stations, s => Assert.InRange(Math.Abs(s.Grade), 0.0, 0.17));
    }

    [Fact]
    public void RouteCorridorCarver_SplitsGiantTriangleStraddlingRoadAndNeverPokesAboveAsphalt()
    {
        // One giant 240m x 240m hillside triangle whose vertices are all > 60m away from the road
        // (and high up at 420m) while a road passes right across its interior at 400m (off-center!)
        var easts = new List<double> { 2_660_000, 2_660_240, 2_660_000 };
        var norths = new List<double> { 1_260_000, 1_260_000, 1_260_240 };
        var elevations = new List<double> { 420.0, 420.0, 420.0 };
        var uvs = new List<float> { 0, 0, 1, 0, 0, 1 };
        uint[] indices = [0, 1, 2];

        var stations = new List<RouteStation>();
        for (int i = 0; i <= 20; i++)
        {
            stations.Add(new RouteStation
            {
                DistanceM = i * 10.0,
                East = 2_660_010 + i * 10.0,
                North = 1_260_055,
                ElevationM = 400.0,
                RoadWidthM = 6.0,
                Structure = "normal",
            });
        }
        var route = new RoutePackage
        {
            Id = "giant-tri-test",
            IsSwiss = true,
            OriginLV95 = new LV95Coordinate(2_660_010, 1_260_055, 400.0),
            Stations = stations,
        };

        var carver = new RouteCorridorCarver(route);
        var refined = carver.RefineAndCarveMesh(easts, norths, elevations, uvs, indices, maxSubdivPasses: 5);

        // Must have subdivided the giant triangle along the road corridor
        Assert.True(easts.Count > 40);

        // Verify EVERY refined triangle crossing the roadbed lies strictly below the 400.0m asphalt!
        for (int t = 0; t + 2 < refined.Length; t += 3)
        {
            int ia = (int)refined[t], ib = (int)refined[t + 1], ic = (int)refined[t + 2];
            double ce = (easts[ia] + easts[ib] + easts[ic]) / 3.0;
            double cn = (norths[ia] + norths[ib] + norths[ic]) / 3.0;
            var q = carver.QueryNearest(ce, cn);
            if (q.HasValue && q.Value.Dist <= q.Value.HalfWidthM)
            {
                double triEle = (elevations[ia] + elevations[ib] + elevations[ic]) / 3.0;
                Assert.True(triEle <= q.Value.RoadEleM - 0.15, $"Terrain triangle poked up to {triEle:F2}m over {q.Value.RoadEleM:F2}m road!");
            }
        }
    }

    [Fact]
    public void SwissRoadAligner_AssignsAuthenticRoadClassWidthAndGravelSurface()
    {
        var stations = new List<RouteStation>();
        for (int i = 0; i <= 29; i++)
        {
            stations.Add(new RouteStation
            {
                DistanceM = i * 10.0,
                East = 2_660_000,
                North = 1_260_000 + i * 10.0,
                ElevationM = 450.0,
                RoadWidthM = 6.0,
                Surface = i is >= 25 and <= 29 ? "cobblestone" : "asphalt",
            });
        }
        var route = new RoutePackage
        {
            Id = "road-class-test",
            IsSwiss = true,
            OriginLV95 = new LV95Coordinate(2_660_000, 1_260_000, 450.0),
            Stations = stations,
        };

        // 0..90m: primary (code 2), 100..160m: cycleway/Radweg (code 7), 170..230m: unpaved gravel track (code 9), 240..290m: minor cobblestone (code 5)
        var roads = new List<ProcessedRoadPolyline>
        {
            new() { ClassCode = 2, PointsLV95 = [(2_660_000, 1_260_000), (2_660_000, 1_260_095)] },
            new() { ClassCode = 7, PointsLV95 = [(2_660_000, 1_260_095), (2_660_000, 1_260_165)] },
            new() { ClassCode = 9, PointsLV95 = [(2_660_000, 1_260_165), (2_660_000, 1_260_235)] },
            new() { ClassCode = 5, PointsLV95 = [(2_660_000, 1_260_235), (2_660_000, 1_260_295)] },
        };

        int snapped = SwissRoadAligner.AlignRouteToMvtRoads(route, roads);
        Assert.Equal(30, snapped);
        Assert.Equal("primary", route.Stations[3].RoadClass);
        Assert.Equal(6.8, route.Stations[3].RoadWidthM);
        Assert.Equal("asphalt", route.Stations[3].Surface);

        Assert.Equal("cycleway", route.Stations[13].RoadClass);
        Assert.Equal(2.6, route.Stations[13].RoadWidthM);
        Assert.Equal("asphalt", route.Stations[13].Surface);

        Assert.Equal("path", route.Stations[20].RoadClass);
        Assert.Equal(2.8, route.Stations[20].RoadWidthM);
        Assert.Equal("gravel", route.Stations[20].Surface);

        // Cobblestone surface & width preserved on historic pass roads like Via Tremola
        Assert.Equal("minor", route.Stations[27].RoadClass);
        Assert.Equal("cobblestone", route.Stations[27].Surface);
        Assert.Equal(6.0, route.Stations[27].RoadWidthM);
    }

    [Fact]
    public void OsmRoadClassifier_DistinguishesTwoLaneTertiarySingleLaneFarmRoadCyclewayAndGravel()
    {
        var stations = new List<RouteStation>();
        for (int i = 0; i <= 39; i++)
        {
            stations.Add(new RouteStation
            {
                DistanceM = i * 10.0,
                East = 2_665_000,
                North = 1_260_000 + i * 10.0,
                ElevationM = 420.0,
                RoadWidthM = 6.0,
                Surface = "asphalt",
            });
        }
        var route = new RoutePackage
        {
            Id = "osm-class-test",
            IsSwiss = true,
            OriginLV95 = new LV95Coordinate(2_665_000, 1_260_000, 420.0),
            Stations = stations,
        };

        var ways = new List<AlpenRide.Api.Services.OsmRoadWay>
        {
            // 0..90m: 2-lane Swiss tertiary with bike lane (like Hertensteinstrasse!)
            new("tertiary", 2, null, "asphalt", null, true, false, false, [(2_665_000, 1_260_000), (2_665_000, 1_260_095)]),
            // 100..190m: narrow Swiss residential street (no centerline)
            new("residential", null, null, "asphalt", null, false, false, false, [(2_665_000, 1_260_095), (2_665_000, 1_260_195)]),
            // 200..290m: dedicated paved bike path (Radweg)
            new("cycleway", null, null, "asphalt", null, false, false, true, [(2_665_000, 1_260_195), (2_665_000, 1_260_295)]),
            // 300..390m: unpaved gravel forest track (grade2)
            new("track", null, null, null, "grade2", false, false, false, [(2_665_000, 1_260_295), (2_665_000, 1_260_395)]),
        };

        int matched = AlpenRide.Api.Services.OsmRoadClassifierService.ApplyOsmWaysToRoute(route, ways);
        Assert.Equal(40, matched);

        Assert.Equal("tertiary", route.Stations[4].RoadClass);
        Assert.Equal(2, route.Stations[4].Lanes);
        Assert.True(route.Stations[4].RoadWidthM >= 6.4); // includes Radstreifen!

        Assert.Equal("residential", route.Stations[14].RoadClass);
        Assert.Equal(1, route.Stations[14].Lanes);
        Assert.Equal(4.4, route.Stations[14].RoadWidthM);

        Assert.Equal("cycleway", route.Stations[24].RoadClass);
        Assert.Equal(2.6, route.Stations[24].RoadWidthM);
        Assert.Equal("asphalt", route.Stations[24].Surface);

        Assert.Equal("track", route.Stations[35].RoadClass);
        Assert.Equal(2.9, route.Stations[35].RoadWidthM);
        Assert.Equal("gravel", route.Stations[35].Surface);
    }

    [Fact]
    public void ForestChunkBinary_PacksAndDecodesExactArf1Layout()
    {
        var payload = new AlpenRide.Api.Services.SwissVectorService.Ue5ForestChunkPayload(
            "test-route",
            12345.5,
            [
                new(47.501117, 8.428871, 504.3, 2, 1.45, 215.5, 5),
                new(46.556400, 8.566500, 2091.2, 0, 2.80, 42.0, 1),
            ]);

        byte[] bin = AlpenRide.Api.Services.SwissVectorService.PackForestChunkBinary(payload);
        Assert.Equal(16 + 2 * 32, bin.Length);
        Assert.Equal(AlpenRide.Api.Services.SwissVectorService.MagicArf1, System.Buffers.Binary.BinaryPrimitives.ReadUInt32LittleEndian(bin.AsSpan(0, 4)));
        Assert.Equal(2u, System.Buffers.Binary.BinaryPrimitives.ReadUInt32LittleEndian(bin.AsSpan(4, 4)));
        Assert.Equal(12345.5, System.Buffers.Binary.BinaryPrimitives.ReadDoubleLittleEndian(bin.AsSpan(8, 8)));
        Assert.Equal(47.501117, System.Buffers.Binary.BinaryPrimitives.ReadDoubleLittleEndian(bin.AsSpan(16, 8)), 6);
        Assert.Equal(8.428871, System.Buffers.Binary.BinaryPrimitives.ReadDoubleLittleEndian(bin.AsSpan(24, 8)), 6);
        Assert.Equal(504.3f, System.Buffers.Binary.BinaryPrimitives.ReadSingleLittleEndian(bin.AsSpan(32, 4)), 2);
        Assert.Equal((ushort)2, System.Buffers.Binary.BinaryPrimitives.ReadUInt16LittleEndian(bin.AsSpan(44, 2)));
        Assert.Equal((ushort)5, System.Buffers.Binary.BinaryPrimitives.ReadUInt16LittleEndian(bin.AsSpan(46, 2)));
    }

    [Fact]
    public void TileDemGrid_BilinearSampleAndMercatorRoundTripAreExact()
    {
        var (tx, ty) = SwissCoordinates.LonLatToMercatorTileFrac(8.428871, 47.501117, 14);
        var (lon, lat) = SwissCoordinates.MercatorTileFracToLonLat(tx, ty, 14);
        Assert.InRange(Math.Abs(lon - 8.428871), 0.0, 1e-6);
        Assert.InRange(Math.Abs(lat - 47.501117), 0.0, 1e-6);

        int n = AlpenRide.Api.Services.SwissVectorService.DemGridN;
        var grid = new float[n * n];
        for (int y = 0; y < n; y++)
            for (int x = 0; x < n; x++)
                grid[y * n + x] = 400.0f + x * 10.0f + y * 20.0f;

        double mid = AlpenRide.Api.Services.SwissVectorService.BilinearSampleDemGrid(grid, 0.5, 0.5);
        Assert.InRange(mid, 639.9, 640.1);
    }

    [Fact]
    public void LandcoverPngEncoder_WritesValidRgbPngHeaderAndFooter()
    {
        var rgb = new byte[16 * 16 * 3];
        rgb[0] = 255; // forest
        byte[] png = AlpenRide.Api.Services.SwissVectorService.EncodeRgbPng(16, 16, rgb);
        Assert.True(png.Length > 40);
        Assert.Equal(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }, png[0..8]);
        Assert.Equal("IHDR", System.Text.Encoding.ASCII.GetString(png, 12, 4));
        Assert.Equal("IEND", System.Text.Encoding.ASCII.GetString(png, png.Length - 8, 4));
    }

    [Fact]
    public void SwissTlm3dService_MapsOfficialWidthAndSurfaceCodes()
    {
        Assert.Equal(14.0, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(2, 4.0));
        Assert.Equal(9.0, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(20, 4.0));
        Assert.Equal(7.0, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(8, 4.0));
        Assert.Equal(5.2, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(10, 4.0));
        Assert.Equal(2.4, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(15, 4.0));
        Assert.Equal(4.5, AlpenRide.Api.Services.SwissTlm3dService.MapObjektartToWidthM(999, 4.5));

        Assert.False(AlpenRide.Api.Services.SwissTlm3dService.MapBelagsartToIsGravel(100, true));
        Assert.True(AlpenRide.Api.Services.SwissTlm3dService.MapBelagsartToIsGravel(200, false));
        Assert.True(AlpenRide.Api.Services.SwissTlm3dService.MapBelagsartToIsGravel(0, true));
    }

    [Fact]
    public void SwissLidarCanopyService_DecodesLegendPaletteAndRoundTripPng()
    {
        Assert.Equal((byte)0, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(255, 255, 255));
        Assert.Equal((byte)2, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(255, 255, 171));
        Assert.Equal((byte)3, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(255, 255, 87));
        Assert.Equal((byte)4, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(236, 252, 0));
        Assert.Equal((byte)10, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(171, 245, 0));
        Assert.Equal((byte)18, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(102, 235, 0));
        Assert.Equal((byte)25, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(0, 201, 30));
        Assert.Equal((byte)35, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(0, 158, 140));
        Assert.Equal((byte)45, AlpenRide.Api.Services.SwissLidarCanopyService.DecodeVhmRgbToMeters(0, 105, 92));

        // Round-trip 256x256 RGB PNG encoding -> decoding into exact LiDAR canopy height meters
        var rgb = new byte[256 * 256 * 3];
        for (int i = 0; i < 256 * 256; i++)
        {
            rgb[i * 3] = 255; rgb[i * 3 + 1] = 255; rgb[i * 3 + 2] = 255;
        }
        int idx = (10 * 256 + 20) * 3;
        rgb[idx] = 0; rgb[idx + 1] = 158; rgb[idx + 2] = 140; // 35 m fir
        var png = AlpenRide.Api.Services.SwissVectorService.EncodeRgbPng(256, 256, rgb);
        var heights = AlpenRide.Api.Services.SwissLidarCanopyService.DecodePngToHeights(png);
        Assert.NotNull(heights);
        Assert.Equal((byte)0, heights![0]);
        Assert.Equal((byte)35, heights[10 * 256 + 20]);
    }
}
