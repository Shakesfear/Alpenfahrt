using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Globalization;
using System.IO.Compression;
using System.Text.Json;
using AlpenRide.Geo;

namespace AlpenRide.Api.Services;

public sealed record Tlm3dRoadMatch(double WidthM, bool IsGravel, string? Name);

public sealed record StreetViewPhotoDto(
    string Id,
    double Lat,
    double Lon,
    double DistanceM,
    double? AzimuthDeg,
    string? CapturedAt,
    string ThumbUrl,
    string ImageUrl,
    string Producer,
    string License,
    string ViewerUrl);

public sealed record StreetViewResponseDto(
    double QueryLat,
    double QueryLon,
    string Source,
    IReadOnlyList<StreetViewPhotoDto> Photos);

/// <summary>
/// Authoritative swisstopo swissTLM3D (`ch.swisstopo.swisstlm3d-strassen`) road enrichment service.
/// Queries official road width (`objektart`), paved vs gravel surface (`belagsart`: 100=Hart, 200=Natur),
/// and street name (`strassenname`) in 1km LV95 cells, cached in memory with graceful offline fallback.
/// </summary>
public sealed class SwissTlm3dService
{
    private sealed record TlmSegment(
        double MinE, double MinN, double MaxE, double MaxN,
        List<(double E, double N)> Pts,
        double WidthM,
        bool IsGravel,
        string? Name);

    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, List<TlmSegment>> _cellCache = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _failedCells = new();
    private readonly SemaphoreSlim _inflight = new(4, 4);

    public SwissTlm3dService(HttpClient http)
    {
        _http = http;
    }

    public static double MapObjektartToWidthM(int objektart, double fallbackWidthM) => objektart switch
    {
        // Official swissTLM3D TLM_STRASSE_OBJEKTART_CD codes
        2 => 14.0,  // Autobahn
        3 => 10.5,  // Autostrasse
        6 => 10.5,  // 10m Strasse
        8 => 7.0,   // 6m Strasse
        10 => 5.2,  // 4m Strasse
        11 => 3.5,  // 3m Strasse
        15 => 2.4,  // 2m Weg
        16 => 1.5,  // 1m Weg
        20 => 9.0,  // 8m Strasse
        _ => fallbackWidthM,
    };

    public static bool MapBelagsartToIsGravel(int belagsart, bool fallbackIsGravel) => belagsart switch
    {
        100 => false, // Hart (asphalt / concrete)
        200 => true,  // Natur (gravel / dirt / grass)
        _ => fallbackIsGravel,
    };

    public async Task<Dictionary<int, Tlm3dRoadMatch>> MatchSideRoadsAsync(
        double centerEastLV95,
        double centerNorthLV95,
        IReadOnlyList<(double MidEast, double MidNorth, double DefaultWidthM, bool DefaultGravel)> roads,
        CancellationToken ct)
    {
        var matches = new Dictionary<int, Tlm3dRoadMatch>();
        if (roads.Count == 0) return matches;

        // Fetch 1km cell around rider (and immediate cell covering midpoint cluster)
        int cellE = (int)Math.Floor(centerEastLV95 / 1000.0);
        int cellN = (int)Math.Floor(centerNorthLV95 / 1000.0);
        var segs = await GetCellSegmentsAsync(cellE, cellN, ct);
        if (segs.Count == 0) return matches;

        const double maxMatchDistSq = 5.5 * 5.5;
        for (int i = 0; i < roads.Count; i++)
        {
            var r = roads[i];
            double bestD2 = maxMatchDistSq;
            TlmSegment? bestSeg = null;
            for (int s = 0; s < segs.Count; s++)
            {
                var seg = segs[s];
                if (r.MidEast < seg.MinE - 6.0 || r.MidEast > seg.MaxE + 6.0 ||
                    r.MidNorth < seg.MinN - 6.0 || r.MidNorth > seg.MaxN + 6.0)
                    continue;
                for (int p = 0; p + 1 < seg.Pts.Count; p++)
                {
                    double d2 = DistSqPointToSeg(r.MidEast, r.MidNorth, seg.Pts[p].E, seg.Pts[p].N, seg.Pts[p + 1].E, seg.Pts[p + 1].N);
                    if (d2 < bestD2)
                    {
                        bestD2 = d2;
                        bestSeg = seg;
                    }
                }
            }
            if (bestSeg != null)
            {
                matches[i] = new Tlm3dRoadMatch(bestSeg.WidthM, bestSeg.IsGravel, bestSeg.Name);
            }
        }
        return matches;
    }

    private async Task<List<TlmSegment>> GetCellSegmentsAsync(int cellE, int cellN, CancellationToken ct)
    {
        var key = $"{cellE}:{cellN}";
        if (_cellCache.TryGetValue(key, out var cached)) return cached;
        if (_failedCells.TryGetValue(key, out var failAt) && DateTimeOffset.UtcNow - failAt < TimeSpan.FromMinutes(2))
            return [];

        if (!await _inflight.WaitAsync(TimeSpan.FromMilliseconds(250), ct))
            return [];

        try
        {
            if (_cellCache.TryGetValue(key, out cached)) return cached;

            double minE = cellE * 1000.0 - 80.0;
            double minN = cellN * 1000.0 - 80.0;
            double maxE = (cellE + 1) * 1000.0 + 80.0;
            double maxN = (cellN + 1) * 1000.0 + 80.0;

            var url = string.Create(CultureInfo.InvariantCulture,
                $"https://api3.geo.admin.ch/rest/services/ech/MapServer/identify" +
                $"?geometry={minE:F0},{minN:F0},{maxE:F0},{maxN:F0}" +
                $"&geometryType=esriGeometryEnvelope&tolerance=0" +
                $"&layers=all:ch.swisstopo.swisstlm3d-strassen" +
                $"&mapExtent={minE:F0},{minN:F0},{maxE:F0},{maxN:F0}" +
                $"&imageDisplay=1000,1000,96&sr=2056&geometryFormat=geojson&limit=200");

            using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            reqCts.CancelAfter(TimeSpan.FromSeconds(4));
            using var res = await _http.GetAsync(url, reqCts.Token);
            if (!res.IsSuccessStatusCode)
            {
                _failedCells[key] = DateTimeOffset.UtcNow;
                return [];
            }

            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(reqCts.Token));
            if (!doc.RootElement.TryGetProperty("results", out var results) || results.ValueKind != JsonValueKind.Array)
            {
                _failedCells[key] = DateTimeOffset.UtcNow;
                return [];
            }

            var parsed = new List<TlmSegment>(results.GetArrayLength());
            foreach (var feat in results.EnumerateArray())
            {
                if (!feat.TryGetProperty("properties", out var props) || !feat.TryGetProperty("geometry", out var geom))
                    continue;
                int objCode = ReadIntProp(props, "objektart");
                int belagCode = ReadIntProp(props, "belagsart");
                string? name = props.TryGetProperty("strassenname", out var np) && np.ValueKind == JsonValueKind.String
                    ? np.GetString()
                    : null;
                if (string.IsNullOrWhiteSpace(name)) name = null;

                double widthM = MapObjektartToWidthM(objCode, 4.5);
                bool isGravel = MapBelagsartToIsGravel(belagCode, false);

                if (!geom.TryGetProperty("type", out var gt) || !geom.TryGetProperty("coordinates", out var coords))
                    continue;
                var typeStr = gt.GetString();
                if (typeStr == "LineString")
                {
                    AddTlmLine(coords, widthM, isGravel, name, parsed);
                }
                else if (typeStr == "MultiLineString")
                {
                    foreach (var line in coords.EnumerateArray())
                        AddTlmLine(line, widthM, isGravel, name, parsed);
                }
            }

            if (_cellCache.Count > 256) _cellCache.Clear();
            _cellCache[key] = parsed;
            return parsed;
        }
        catch
        {
            _failedCells[key] = DateTimeOffset.UtcNow;
            return [];
        }
        finally
        {
            _inflight.Release();
        }
    }

    private static void AddTlmLine(JsonElement line, double widthM, bool isGravel, string? name, List<TlmSegment> output)
    {
        if (line.ValueKind != JsonValueKind.Array) return;
        var pts = new List<(double E, double N)>(line.GetArrayLength());
        double minE = double.MaxValue, minN = double.MaxValue, maxE = double.MinValue, maxN = double.MinValue;
        foreach (var p in line.EnumerateArray())
        {
            if (p.ValueKind != JsonValueKind.Array || p.GetArrayLength() < 2) continue;
            double e = p[0].GetDouble();
            double n = p[1].GetDouble();
            pts.Add((e, n));
            if (e < minE) minE = e;
            if (n < minN) minN = n;
            if (e > maxE) maxE = e;
            if (n > maxN) maxN = n;
        }
        if (pts.Count >= 2)
            output.Add(new TlmSegment(minE, minN, maxE, maxN, pts, widthM, isGravel, name));
    }

    private static int ReadIntProp(JsonElement props, string key)
    {
        if (!props.TryGetProperty(key, out var val)) return -1;
        if (val.ValueKind == JsonValueKind.Number && val.TryGetInt32(out int iv)) return iv;
        if (val.ValueKind == JsonValueKind.String && int.TryParse(val.GetString(), out int sv)) return sv;
        return -1;
    }

    private static double DistSqPointToSeg(double px, double py, double ax, double ay, double bx, double by)
    {
        double abx = bx - ax, aby = by - ay;
        double lenSq = abx * abx + aby * aby;
        double t = lenSq > 1e-6 ? Math.Clamp(((px - ax) * abx + (py - ay) * aby) / lenSq, 0.0, 1.0) : 0.0;
        double dx = px - (ax + abx * t);
        double dy = py - (ay + aby * t);
        return dx * dx + dy * dy;
    }
}

/// <summary>
/// Official Swiss Federal Office for the Environment (BAFU/FOEN) swissSURFACE3D LiDAR Vegetation
/// Height Model (`ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar`, 0.5m source, z=14 WMTS PNG).
/// Pure C# PNG decoder maps each pixel to its measured canopy height in meters [0..45m], eliminating
/// phantom trees inside clearings and matching tree scale to real Swiss LiDAR forest canopies!
/// </summary>
public sealed class SwissLidarCanopyService
{
    // Exact 9-band palette sampled from official BAFU VHM legend PNG
    private static readonly (byte R, byte G, byte B, byte HeightM)[] LegendPalette =
    [
        (255, 255, 255, 0),  // 0 - 1 m (open ground / road / clearing)
        (255, 255, 171, 2),  // 1 - 2 m (low shrub / hedge)
        (255, 255, 87,  3),  // 2 - 3 m (hedge / sapling)
        (236, 252, 0,   4),  // 3 - 5 m (young tree)
        (171, 245, 0,   10), // 5 - 15 m (medium tree)
        (102, 235, 0,   18), // 15 - 20 m (mature broadleaf / pine)
        (0,   201, 30,  25), // 20 - 30 m (tall spruce / fir)
        (0,   158, 140, 35), // 30 - 40 m (giant alpine fir)
        (0,   105, 92,  45), // 40 - 65 m (old-growth canopy)
    ];

    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, byte[]> _tileCache = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _failedTiles = new();
    private readonly SemaphoreSlim _inflight = new(8, 8);

    public SwissLidarCanopyService(HttpClient http)
    {
        _http = http;
    }

    public static byte DecodeVhmRgbToMeters(byte r, byte g, byte b)
    {
        int bestDistSq = int.MaxValue;
        byte bestH = 0;
        for (int i = 0; i < LegendPalette.Length; i++)
        {
            var e = LegendPalette[i];
            int dr = r - e.R;
            int dg = g - e.G;
            int db = b - e.B;
            int d2 = dr * dr + dg * dg + db * db;
            if (d2 < bestDistSq)
            {
                bestDistSq = d2;
                bestH = e.HeightM;
            }
        }
        return bestH;
    }

    public async Task PrefetchTilesAsync(IEnumerable<(int Tx, int Ty)> tiles, CancellationToken ct)
    {
        await Parallel.ForEachAsync(
            tiles.Distinct().Take(25),
            new ParallelOptions { MaxDegreeOfParallelism = 6, CancellationToken = ct },
            async (t, token) => { _ = await GetTileHeightsAsync(t.Tx, t.Ty, token); });
    }

    public bool TrySampleHeightM(int tx, int ty, int px, int py, out byte heightM)
    {
        heightM = 0;
        if (!_tileCache.TryGetValue($"{tx}/{ty}", out var grid) || grid.Length != 256 * 256)
            return false;
        int sx = Math.Clamp(px, 0, 255);
        int sy = Math.Clamp(py, 0, 255);
        heightM = grid[sy * 256 + sx];
        return true;
    }

    public async Task<byte[]?> GetTileHeightsAsync(int tx, int ty, CancellationToken ct)
    {
        var key = $"{tx}/{ty}";
        if (_tileCache.TryGetValue(key, out var cached)) return cached;
        if (_failedTiles.TryGetValue(key, out var failAt) && DateTimeOffset.UtcNow - failAt < TimeSpan.FromMinutes(3))
            return null;

        if (!await _inflight.WaitAsync(TimeSpan.FromMilliseconds(250), ct))
            return null;

        try
        {
            if (_tileCache.TryGetValue(key, out cached)) return cached;

            var url = $"https://wmts.geo.admin.ch/1.0.0/ch.bafu.landesforstinventar-vegetationshoehenmodell_lidar/default/current/3857/14/{tx}/{ty}.png";
            using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            reqCts.CancelAfter(TimeSpan.FromSeconds(4));
            using var res = await _http.GetAsync(url, reqCts.Token);
            if (!res.IsSuccessStatusCode)
            {
                _failedTiles[key] = DateTimeOffset.UtcNow;
                return null;
            }
            var png = await res.Content.ReadAsByteArrayAsync(reqCts.Token);
            var heights = DecodePngToHeights(png);
            if (heights == null)
            {
                _failedTiles[key] = DateTimeOffset.UtcNow;
                return null;
            }
            if (_tileCache.Count > 512) _tileCache.Clear();
            _tileCache[key] = heights;
            return heights;
        }
        catch
        {
            _failedTiles[key] = DateTimeOffset.UtcNow;
            return null;
        }
        finally
        {
            _inflight.Release();
        }
    }

    /// <summary>Decodes non-interlaced 8-bit RGB (colorType 2) or RGBA (colorType 6) PNG directly into a 256x256 height grid.</summary>
    public static byte[]? DecodePngToHeights(ReadOnlySpan<byte> png)
    {
        if (png.Length < 33) return null;
        ReadOnlySpan<byte> sig = [137, 80, 78, 71, 13, 10, 26, 10];
        if (!png[..8].SequenceEqual(sig)) return null;

        int width = 0, height = 0;
        byte bitDepth = 0, colorType = 0, interlace = 0;
        using var idat = new MemoryStream();

        int pos = 8;
        while (pos + 12 <= png.Length)
        {
            int len = BinaryPrimitives.ReadInt32BigEndian(png.Slice(pos, 4));
            if (len < 0 || pos + 12 + len > png.Length) return null;
            var type = png.Slice(pos + 4, 4);
            var data = png.Slice(pos + 8, len);

            if (type.SequenceEqual("IHDR"u8) && len >= 13)
            {
                width = BinaryPrimitives.ReadInt32BigEndian(data[0..4]);
                height = BinaryPrimitives.ReadInt32BigEndian(data[4..8]);
                bitDepth = data[8];
                colorType = data[9];
                interlace = data[12];
            }
            else if (type.SequenceEqual("IDAT"u8))
            {
                idat.Write(data);
            }
            else if (type.SequenceEqual("IEND"u8))
            {
                break;
            }
            pos += 12 + len;
        }

        if (width != 256 || height != 256 || bitDepth != 8 || interlace != 0) return null;
        int bpp = colorType switch
        {
            2 => 3, // RGB
            6 => 4, // RGBA
            _ => 0,
        };
        if (bpp == 0) return null;

        int stride = width * bpp;
        int expectedRaw = height * (1 + stride);
        byte[] raw = new byte[expectedRaw];
        try
        {
            idat.Position = 0;
            using var zlib = new ZLibStream(idat, CompressionMode.Decompress);
            int totalRead = 0;
            while (totalRead < expectedRaw)
            {
                int n = zlib.Read(raw, totalRead, expectedRaw - totalRead);
                if (n <= 0) break;
                totalRead += n;
            }
            if (totalRead < expectedRaw) return null;
        }
        catch
        {
            return null;
        }

        byte[] prev = new byte[stride];
        byte[] cur = new byte[stride];
        byte[] heights = new byte[width * height];

        for (int y = 0; y < height; y++)
        {
            int rowStart = y * (1 + stride);
            byte filter = raw[rowStart];
            raw.AsSpan(rowStart + 1, stride).CopyTo(cur);

            switch (filter)
            {
                case 0: break;
                case 1: // Sub
                    for (int i = bpp; i < stride; i++) cur[i] = (byte)(cur[i] + cur[i - bpp]);
                    break;
                case 2: // Up
                    for (int i = 0; i < stride; i++) cur[i] = (byte)(cur[i] + prev[i]);
                    break;
                case 3: // Average
                    for (int i = 0; i < stride; i++)
                    {
                        int left = i >= bpp ? cur[i - bpp] : 0;
                        int up = prev[i];
                        cur[i] = (byte)(cur[i] + ((left + up) >> 1));
                    }
                    break;
                case 4: // Paeth
                    for (int i = 0; i < stride; i++)
                    {
                        int a = i >= bpp ? cur[i - bpp] : 0;
                        int b = prev[i];
                        int c = i >= bpp ? prev[i - bpp] : 0;
                        int p = a + b - c;
                        int pa = Math.Abs(p - a), pb = Math.Abs(p - b), pc = Math.Abs(p - c);
                        int pr = (pa <= pb && pa <= pc) ? a : (pb <= pc ? b : c);
                        cur[i] = (byte)(cur[i] + pr);
                    }
                    break;
                default:
                    return null;
            }

            int dstRow = y * width;
            for (int x = 0; x < width; x++)
            {
                int px = x * bpp;
                byte alpha = bpp == 4 ? cur[px + 3] : (byte)255;
                heights[dstRow + x] = alpha < 64
                    ? (byte)0
                    : DecodeVhmRgbToMeters(cur[px], cur[px + 1], cur[px + 2]);
            }
            Buffer.BlockCopy(cur, 0, prev, 0, stride);
        }

        return heights;
    }
}

/// <summary>
/// Free, keyless open street-level reference photo lookup powered by Panoramax (CC-BY-SA-4.0).
/// Read-only reference card for tuning/checking Swiss road furniture, signage & scenery — never scraped or baked into textures!
/// </summary>
public sealed class PanoramaxReferenceService
{
    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, (DateTimeOffset CachedAt, StreetViewResponseDto Data)> _cache = new();

    public PanoramaxReferenceService(HttpClient http)
    {
        _http = http;
    }

    public async Task<StreetViewResponseDto> FindNearbyAsync(
        double lat, double lon, double? headingDeg, CancellationToken ct)
    {
        var key = $"{Math.Round(lat * 1000)}:{Math.Round(lon * 1000)}";
        if (_cache.TryGetValue(key, out var hit) && DateTimeOffset.UtcNow - hit.CachedAt < TimeSpan.FromMinutes(15))
            return hit.Data;

        var photos = await SearchRadiusAsync(lat, lon, 300.0, headingDeg, ct);
        if (photos.Count == 0)
        {
            photos = await SearchRadiusAsync(lat, lon, 1200.0, headingDeg, ct);
        }

        var resp = new StreetViewResponseDto(lat, lon, "Panoramax (CC-BY-SA-4.0)", photos);
        if (_cache.Count > 256) _cache.Clear();
        _cache[key] = (DateTimeOffset.UtcNow, resp);
        return resp;
    }

    private async Task<List<StreetViewPhotoDto>> SearchRadiusAsync(
        double lat, double lon, double radiusM, double? headingDeg, CancellationToken ct)
    {
        double dLat = radiusM / 111320.0;
        double dLon = radiusM / (111320.0 * Math.Max(0.2, Math.Cos(lat * Math.PI / 180.0)));
        var url = string.Create(CultureInfo.InvariantCulture,
            $"https://api.panoramax.xyz/api/search?bbox={lon - dLon:F6},{lat - dLat:F6},{lon + dLon:F6},{lat + dLat:F6}&limit=10");

        try
        {
            using var reqCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            reqCts.CancelAfter(TimeSpan.FromSeconds(6));
            using var res = await _http.GetAsync(url, reqCts.Token);
            if (!res.IsSuccessStatusCode) return [];

            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(reqCts.Token));
            if (!doc.RootElement.TryGetProperty("features", out var features) || features.ValueKind != JsonValueKind.Array)
                return [];

            var list = new List<StreetViewPhotoDto>();
            foreach (var f in features.EnumerateArray())
            {
                if (!f.TryGetProperty("id", out var idEl) || idEl.ValueKind != JsonValueKind.String) continue;
                string id = idEl.GetString()!;
                if (!f.TryGetProperty("geometry", out var geom) || !geom.TryGetProperty("coordinates", out var coords) || coords.GetArrayLength() < 2)
                    continue;
                double pLon = coords[0].GetDouble();
                double pLat = coords[1].GetDouble();

                string thumbUrl = "";
                string imgUrl = "";
                if (f.TryGetProperty("assets", out var assets))
                {
                    if (assets.TryGetProperty("thumb", out var th) && th.TryGetProperty("href", out var thH)) thumbUrl = thH.GetString() ?? "";
                    if (assets.TryGetProperty("sd", out var sd) && sd.TryGetProperty("href", out var sdH)) imgUrl = sdH.GetString() ?? "";
                    if (string.IsNullOrEmpty(imgUrl)) imgUrl = thumbUrl;
                    if (string.IsNullOrEmpty(thumbUrl)) thumbUrl = imgUrl;
                }
                if (string.IsNullOrEmpty(imgUrl)) continue;

                double? az = null;
                string? dt = null;
                string producer = "Panoramax contributor";
                string license = "CC-BY-SA-4.0";
                if (f.TryGetProperty("properties", out var props))
                {
                    if (props.TryGetProperty("view:azimuth", out var azEl) && azEl.ValueKind == JsonValueKind.Number)
                        az = azEl.GetDouble();
                    if (props.TryGetProperty("datetime", out var dtEl) && dtEl.ValueKind == JsonValueKind.String)
                        dt = dtEl.GetString();
                    if (props.TryGetProperty("geovisio:producer", out var prEl) && prEl.ValueKind == JsonValueKind.String)
                        producer = prEl.GetString() ?? producer;
                    if (props.TryGetProperty("license", out var licEl) && licEl.ValueKind == JsonValueKind.String)
                        license = licEl.GetString() ?? license;
                }

                double distM = Math.Sqrt(
                    Math.Pow((pLat - lat) * 111320.0, 2) +
                    Math.Pow((pLon - lon) * 111320.0 * Math.Max(0.2, Math.Cos(lat * Math.PI / 180.0)), 2));

                list.Add(new StreetViewPhotoDto(
                    id,
                    pLat,
                    pLon,
                    Math.Round(distM, 1),
                    az,
                    dt,
                    thumbUrl,
                    imgUrl,
                    producer,
                    license,
                    $"https://api.panoramax.xyz/#focus=pic&pic={Uri.EscapeDataString(id)}"));
            }

            list.Sort((a, b) =>
            {
                double sa = a.DistanceM + (headingDeg.HasValue && a.AzimuthDeg.HasValue
                    ? Math.Abs(AngleDiffDeg(headingDeg.Value, a.AzimuthDeg.Value)) * 0.45
                    : 0.0);
                double sb = b.DistanceM + (headingDeg.HasValue && b.AzimuthDeg.HasValue
                    ? Math.Abs(AngleDiffDeg(headingDeg.Value, b.AzimuthDeg.Value)) * 0.45
                    : 0.0);
                return sa.CompareTo(sb);
            });

            if (list.Count > 6) list.RemoveRange(6, list.Count - 6);
            return list;
        }
        catch
        {
            return [];
        }
    }

    private static double AngleDiffDeg(double a, double b)
    {
        double d = (a - b) % 360.0;
        if (d > 180.0) d -= 360.0;
        if (d < -180.0) d += 360.0;
        return d;
    }
}
