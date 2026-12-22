using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using System.Text.Json;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Terrain;

namespace AlpenRide.Api.Services;

public sealed class SwisstopoElevationService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;

    public SwisstopoElevationService(AppDatabase db, HttpClient http)
    {
        _db = db;
        _http = http;
    }

    public async Task<(double[] Elevations, int CacheHits, int Fetched, int Fallback)> SampleElevationsAsync(
        IReadOnlyList<(double East, double North, double FallbackEle)> pts,
        CancellationToken ct = default,
        bool bypassCache = false)
    {
        var keys = pts.Select(p => $"{(int)Math.Round(p.East / 2.0)}:{(int)Math.Round(p.North / 2.0)}").ToArray();
        var cached = bypassCache ? new Dictionary<string, double>() : _db.GetElevations(keys);
        var result = new double[pts.Count];
        var missingIdx = new List<int>();
        int cacheHits = 0;

        for (int i = 0; i < pts.Count; i++)
        {
            if (!bypassCache && cached.TryGetValue(keys[i], out double ele))
            {
                result[i] = ele;
                cacheHits++;
            }
            else
            {
                result[i] = pts[i].FallbackEle;
                missingIdx.Add(i);
            }
        }

        int fetched = 0, fallback = 0;
        if (missingIdx.Count > 0)
        {
            // Parallelize swisstopo DTM2 profile.json calls (8 workers x 180 pts) so 140km routes (~14k stations) finish in ~2.5s!
            const int batchSize = 180;
            var batches = new List<List<int>>((missingIdx.Count + batchSize - 1) / batchSize);
            for (int start = 0; start < missingIdx.Count; start += batchSize)
            {
                batches.Add(missingIdx.GetRange(start, Math.Min(batchSize, missingIdx.Count - start)));
            }

            var toStoreBag = new ConcurrentBag<(string Key, double Ele)>();
            await Parallel.ForEachAsync(
                batches,
                new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct },
                async (slice, token) =>
                {
                    var coords = slice.Select(i => new[] { Math.Round(pts[i].East, 1), Math.Round(pts[i].North, 1) }).ToArray();
                    var geomJson = JsonSerializer.Serialize(new { type = "LineString", coordinates = coords });

                    try
                    {
                        using var batchCts = CancellationTokenSource.CreateLinkedTokenSource(token);
                        batchCts.CancelAfter(TimeSpan.FromSeconds(12));
                        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
                        {
                            ["geom"] = geomJson,
                            ["sr"] = "2056",
                            ["nb_points"] = "2",
                            ["distinct_points"] = "true",
                        });
                        using var res = await _http.PostAsync(SwisstopoEndpoints.ProfileRestApi, form, batchCts.Token);
                        if (!res.IsSuccessStatusCode)
                        {
                            Interlocked.Add(ref fallback, slice.Count);
                            return;
                        }
                        using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(batchCts.Token));
                        var arr = doc.RootElement;
                        if (arr.ValueKind != JsonValueKind.Array || arr.GetArrayLength() == 0)
                        {
                            Interlocked.Add(ref fallback, slice.Count);
                            return;
                        }

                        int arrLen = arr.GetArrayLength();
                        var profPts = new (double E, double N, double Ele)[arrLen];
                        for (int a = 0; a < arrLen; a++)
                        {
                            var el = arr[a];
                            double pe = el.TryGetProperty("easting", out var ep) && ep.ValueKind == JsonValueKind.Number ? ep.GetDouble() : 0;
                            double pn = el.TryGetProperty("northing", out var np) && np.ValueKind == JsonValueKind.Number ? np.GetDouble() : 0;
                            var alts = el.GetProperty("alts");
                            double eleVal = double.NaN;
                            if (alts.TryGetProperty("DTM2", out var dtm) && dtm.ValueKind == JsonValueKind.Number)
                                eleVal = dtm.GetDouble();
                            else if (alts.TryGetProperty("COMB", out var comb) && comb.ValueKind == JsonValueKind.Number)
                                eleVal = comb.GetDouble();
                            else if (alts.TryGetProperty("DTM25", out var dtm25) && dtm25.ValueKind == JsonValueKind.Number)
                                eleVal = dtm25.GetDouble();
                            profPts[a] = (pe, pn, eleVal);
                        }

                        for (int k = 0; k < slice.Count; k++)
                        {
                            int ptIdx = slice[k];
                            double targetE = pts[ptIdx].East;
                            double targetN = pts[ptIdx].North;
                            int bestA = Math.Min(arrLen - 1, (int)Math.Round((double)k / Math.Max(1, slice.Count - 1) * (arrLen - 1)));
                            double bestD2 = double.MaxValue;
                            for (int a = 0; a < arrLen; a++)
                            {
                                if (double.IsNaN(profPts[a].Ele)) continue;
                                double de = profPts[a].E - targetE;
                                double dn = profPts[a].N - targetN;
                                double d2 = de * de + dn * dn;
                                if (d2 < bestD2)
                                {
                                    bestD2 = d2;
                                    bestA = a;
                                }
                            }

                            double eleVal = !double.IsNaN(profPts[bestA].Ele) ? profPts[bestA].Ele : pts[ptIdx].FallbackEle;
                            result[ptIdx] = eleVal;
                            toStoreBag.Add((keys[ptIdx], eleVal));
                            Interlocked.Increment(ref fetched);
                        }
                    }
                    catch
                    {
                        Interlocked.Add(ref fallback, slice.Count);
                    }
                });

            if (!toStoreBag.IsEmpty) _db.PutElevations(toStoreBag.ToList());
        }

        return (result, cacheHits, fetched, fallback);
    }
}

public sealed class RoadSnapService
{
    private readonly HttpClient _http;
    private const string BaseUrl = "https://router.project-osrm.org";

    public RoadSnapService(HttpClient http) => _http = http;

    private static double HaversineM(RawGpxPoint a, RawGpxPoint b)
    {
        const double R = 6371000.0;
        double dLat = (b.Lat - a.Lat) * Math.PI / 180.0;
        double dLon = (b.Lon - a.Lon) * Math.PI / 180.0;
        double s1 = Math.Sin(dLat * 0.5), s2 = Math.Sin(dLon * 0.5);
        double h = s1 * s1 + Math.Cos(a.Lat * Math.PI / 180.0) * Math.Cos(b.Lat * Math.PI / 180.0) * s2 * s2;
        return 2.0 * R * Math.Asin(Math.Min(1.0, Math.Sqrt(h)));
    }

    public async Task<List<RawGpxPoint>?> RouteWaypointsAsync(
        IReadOnlyList<RawGpxPoint> waypoints, string preferProfile = "driving", CancellationToken ct = default)
    {
        if (waypoints.Count < 2) return null;
        string coords = string.Join(";", waypoints.Select(p =>
            $"{p.Lon.ToString("F6", CultureInfo.InvariantCulture)},{p.Lat.ToString("F6", CultureInfo.InvariantCulture)}"));
        string[] profiles = preferProfile == "cycling" ? ["cycling", "driving"] : ["driving", "cycling"];

        foreach (var profile in profiles)
        {
            try
            {
                using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                cts.CancelAfter(TimeSpan.FromSeconds(8));
                var url = $"{BaseUrl}/route/v1/{profile}/{coords}?overview=full&geometries=geojson&continue_straight=true";
                using var res = await _http.GetAsync(url, cts.Token);
                if (!res.IsSuccessStatusCode) continue;

                using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(cts.Token));
                if (!doc.RootElement.TryGetProperty("routes", out var routes) || routes.GetArrayLength() == 0) continue;
                var geoCoords = routes[0].GetProperty("geometry").GetProperty("coordinates");
                if (geoCoords.GetArrayLength() < 2) continue;

                var list = new List<RawGpxPoint>(geoCoords.GetArrayLength());
                foreach (var c in geoCoords.EnumerateArray())
                {
                    double lon = c[0].GetDouble(), lat = c[1].GetDouble();
                    double bestEle = waypoints[0].ElevationM ?? 1000.0;
                    double bestD = double.PositiveInfinity;
                    foreach (var wp in waypoints)
                    {
                        double d = (wp.Lat - lat) * (wp.Lat - lat) + (wp.Lon - lon) * (wp.Lon - lon);
                        if (d < bestD) { bestD = d; if (wp.ElevationM.HasValue) bestEle = wp.ElevationM.Value; }
                    }
                    list.Add(new RawGpxPoint(lat, lon, bestEle));
                }
                return list;
            }
            catch { }
        }
        return null;
    }

    public async Task<(List<RawGpxPoint> Points, int SnappedChunks)> SnapGpxPointsAsync(
        IReadOnlyList<RawGpxPoint> points, CancellationToken ct = default)
    {
        if (points.Count < 3) return (points.ToList(), 0);
        var thinned = new List<RawGpxPoint> { points[0] };
        for (int i = 1; i < points.Count - 1; i++)
            if (HaversineM(thinned[^1], points[i]) >= 28.0) thinned.Add(points[i]);
        thinned.Add(points[^1]);

        const int chunkSize = 75, overlap = 2;
        var chunks = new List<(int Idx, List<RawGpxPoint> Chunk, double RawLen)>();
        for (int start = 0; start < thinned.Count; start += chunkSize - overlap)
        {
            int end = Math.Min(thinned.Count, start + chunkSize);
            var chunk = thinned.GetRange(start, end - start);
            if (chunk.Count < 2) break;
            double rawLen = 0;
            for (int i = 1; i < chunk.Count; i++) rawLen += HaversineM(chunk[i - 1], chunk[i]);
            chunks.Add((chunks.Count, chunk, rawLen));
            if (end == thinned.Count) break;
        }

        // Parallelize OSRM chunks (4 workers) with a 12s overall budget & failure breaker so 140km+ GPX imports NEVER hang!
        var matchedChunks = new List<RawGpxPoint>?[chunks.Count];
        int snapped = 0;
        int failCount = 0;
        using var budgetCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budgetCts.CancelAfter(TimeSpan.FromSeconds(12));

        try
        {
            await Parallel.ForEachAsync(
                chunks,
                new ParallelOptions { MaxDegreeOfParallelism = 4, CancellationToken = budgetCts.Token },
                async (item, token) =>
                {
                    if (Volatile.Read(ref failCount) >= 4) return;
                    var matched = await MatchChunkAsync(item.Chunk, item.RawLen, token);
                    if (matched != null)
                    {
                        matchedChunks[item.Idx] = matched;
                        Interlocked.Increment(ref snapped);
                    }
                    else
                    {
                        Interlocked.Increment(ref failCount);
                    }
                });
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            // Overall 12s OSRM budget elapsed: keep already-snapped chunks and use raw GPX for remainder (SwissRoadAligner aligns to swisstopo MVT!)
        }

        var result = new List<RawGpxPoint>(thinned.Count);
        for (int c = 0; c < chunks.Count; c++)
        {
            var pts = matchedChunks[c] ?? chunks[c].Chunk;
            int skip = result.Count > 0 ? 1 : 0;
            for (int i = skip; i < pts.Count; i++)
                if (result.Count == 0 || HaversineM(result[^1], pts[i]) > 0.5) result.Add(pts[i]);
        }
        return (result.Count >= 2 ? result : points.ToList(), snapped);
    }

    private async Task<List<RawGpxPoint>?> MatchChunkAsync(
        List<RawGpxPoint> chunk, double rawLenM, CancellationToken ct)
    {
        try
        {
            using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            cts.CancelAfter(TimeSpan.FromSeconds(5));
            string coords = string.Join(";", chunk.Select(p =>
                $"{p.Lon.ToString("F6", CultureInfo.InvariantCulture)},{p.Lat.ToString("F6", CultureInfo.InvariantCulture)}"));
            string rads = string.Join(";", Enumerable.Repeat("25", chunk.Count));
            var url = $"{BaseUrl}/match/v1/cycling/{coords}?overview=full&geometries=geojson&gaps=ignore&tidy=true&radiuses={rads}";
            using var res = await _http.GetAsync(url, cts.Token);
            if (!res.IsSuccessStatusCode) return null;

            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(cts.Token));
            if (doc.RootElement.GetProperty("code").GetString() != "Ok") return null;
            var matchings = doc.RootElement.GetProperty("matchings");
            if (matchings.GetArrayLength() == 0) return null;

            var coordsOut = new List<(double Lon, double Lat)>();
            double matchedDist = 0;
            foreach (var m in matchings.EnumerateArray())
            {
                matchedDist += m.GetProperty("distance").GetDouble();
                if (m.TryGetProperty("geometry", out var g) && g.TryGetProperty("coordinates", out var arr))
                    foreach (var c in arr.EnumerateArray()) coordsOut.Add((c[0].GetDouble(), c[1].GetDouble()));
            }
            if (coordsOut.Count < 2 || matchedDist > rawLenM * 1.45 + 60 || matchedDist < rawLenM * 0.65 - 60)
                return null;

            return coordsOut.Select(c =>
            {
                double? bestEle = null;
                double bestD = double.PositiveInfinity;
                foreach (var p in chunk)
                {
                    double d = (p.Lat - c.Lat) * (p.Lat - c.Lat) + (p.Lon - c.Lon) * (p.Lon - c.Lon);
                    if (d < bestD) { bestD = d; bestEle = p.ElevationM; }
                }
                return new RawGpxPoint(c.Lat, c.Lon, bestEle);
            }).ToList();
        }
        catch { return null; }
    }
}

public sealed class WeatherService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private const long CacheTtlMs = 10 * 60 * 1000;
    private const long SlfStationsTtlMs = 24L * 60 * 60 * 1000;
    private const long SlfMeasurementsTtlMs = 30L * 60 * 1000;

    public static readonly Dictionary<string, WeatherState> Presets = new()
    {
        ["spring_blossom"] = new() { Preset = "spring_blossom", TemperatureC = 13.5, ReferenceElevationM = 900, SeaLevelPressureHpa = 1020, HumidityPct = 60, WindSpeedMs = 2.6, WindFromDeg = 225, WindGustsMs = 5.2, PrecipitationMmH = 0, FreezingLevelM = 1950, FogDensity = 0.05, FogTopElevationM = 650, CloudCover = 0.24, Wetness = 0.08, TimeOfDayHours = 10.25, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 36, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 32000, ShortwaveWm2 = 640, SoilMoisture = 0.34, SeasonPhase = "spring", RainbowIntensity = 0, LightningRate = 0 },
        ["alpine_morning"] = new() { Preset = "alpine_morning", TemperatureC = 15, ReferenceElevationM = 1200, SeaLevelPressureHpa = 1018, HumidityPct = 58, WindSpeedMs = 1.8, WindFromDeg = 210, WindGustsMs = 3.4, PrecipitationMmH = 0, FreezingLevelM = 3100, FogDensity = 0.08, FogTopElevationM = 800, CloudCover = 0.2, Wetness = 0.06, TimeOfDayHours = 8.75, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 28000, ShortwaveWm2 = 520, SoilMoisture = 0.28, SeasonPhase = "summer", RainbowIntensity = 0, LightningRate = 0 },
        ["foehn"] = new() { Preset = "foehn", TemperatureC = 21, ReferenceElevationM = 1200, SeaLevelPressureHpa = 1006, HumidityPct = 32, WindSpeedMs = 10.5, WindFromDeg = 175, WindGustsMs = 18.5, PrecipitationMmH = 0, FreezingLevelM = 3600, FogDensity = 0, FogTopElevationM = 0, CloudCover = 0.35, Wetness = 0, TimeOfDayHours = 14.0, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 60000, ShortwaveWm2 = 860, SoilMoisture = 0.16, SeasonPhase = "summer", RainbowIntensity = 0, LightningRate = 0 },
        ["valley_fog"] = new() { Preset = "valley_fog", TemperatureC = 9, ReferenceElevationM = 1000, SeaLevelPressureHpa = 1024, HumidityPct = 92, WindSpeedMs = 1.0, WindFromDeg = 45, WindGustsMs = 2.0, PrecipitationMmH = 0, FreezingLevelM = 2300, FogDensity = 0.72, FogTopElevationM = 1450, CloudCover = 0.45, Wetness = 0.25, TimeOfDayHours = 10.0, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 450, ShortwaveWm2 = 180, SoilMoisture = 0.38, SeasonPhase = "autumn", RainbowIntensity = 0, LightningRate = 0 },
        ["thunderstorm"] = new() { Preset = "thunderstorm", TemperatureC = 11, ReferenceElevationM = 1400, SeaLevelPressureHpa = 1002, HumidityPct = 95, WindSpeedMs = 8.2, WindFromDeg = 280, WindGustsMs = 17.0, PrecipitationMmH = 14.0, FreezingLevelM = 2700, FogDensity = 0.35, FogTopElevationM = 2600, CloudCover = 0.96, Wetness = 1.0, TimeOfDayHours = 16.5, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", CapeJkg = 1450, VisibilityM = 2800, ShortwaveWm2 = 95, SoilMoisture = 0.48, SeasonPhase = "summer", RainbowIntensity = 0, LightningRate = 0.85 },
        ["after_storm_rainbow"] = new() { Preset = "after_storm_rainbow", TemperatureC = 16.5, ReferenceElevationM = 1100, SeaLevelPressureHpa = 1013, HumidityPct = 82, WindSpeedMs = 3.2, WindFromDeg = 255, WindGustsMs = 6.4, PrecipitationMmH = 0.6, FreezingLevelM = 2900, FogDensity = 0.14, FogTopElevationM = 1100, CloudCover = 0.48, Wetness = 0.86, TimeOfDayHours = 18.55, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", CapeJkg = 180, VisibilityM = 22000, ShortwaveWm2 = 410, SoilMoisture = 0.44, SeasonPhase = "summer", RainbowIntensity = 0.92, LightningRate = 0 },
        ["golden_autumn"] = new() { Preset = "golden_autumn", TemperatureC = 11.0, ReferenceElevationM = 1100, SeaLevelPressureHpa = 1023, HumidityPct = 66, WindSpeedMs = 3.8, WindFromDeg = 235, WindGustsMs = 7.2, PrecipitationMmH = 0, FreezingLevelM = 2250, FogDensity = 0.12, FogTopElevationM = 850, CloudCover = 0.26, Wetness = 0.10, TimeOfDayHours = 15.6, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 24, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 26000, ShortwaveWm2 = 430, SoilMoisture = 0.30, SeasonPhase = "autumn", RainbowIntensity = 0, LightningRate = 0 },
        ["winter_bluebird"] = new() { Preset = "winter_bluebird", TemperatureC = -5.5, ReferenceElevationM = 1600, SeaLevelPressureHpa = 1028, HumidityPct = 58, WindSpeedMs = 2.8, WindFromDeg = 45, PrecipitationMmH = 0.0, FreezingLevelM = 550, FogDensity = 0.04, FogTopElevationM = 700, CloudCover = 0.10, Wetness = 0.12, TimeOfDayHours = 11.2, SnowDepthM = 1.10, SnowfallCmH = 0.0, SnowAgeHours = 4.0, LakeIceFraction = 0.72, RoadClearState = "packed_snow", SoilTemp0Cm = -4.2, SnowSource = "preset", SeasonPhase = "winter" },
        ["high_pass_snow"] = new() { Preset = "high_pass_snow", TemperatureC = -1.5, ReferenceElevationM = 1800, SeaLevelPressureHpa = 1009, HumidityPct = 90, WindSpeedMs = 5.5, WindFromDeg = 320, PrecipitationMmH = 4.5, FreezingLevelM = 1650, FogDensity = 0.4, FogTopElevationM = 2800, CloudCover = 0.9, Wetness = 0.78, TimeOfDayHours = 13.0, SnowDepthM = 0.85, SnowfallCmH = 4.5, SnowAgeHours = 6.0, LakeIceFraction = 0.45, RoadClearState = "slush", SoilTemp0Cm = -0.8, SnowSource = "preset", SeasonPhase = "winter" },
        ["winter_blizzard"] = new() { Preset = "winter_blizzard", TemperatureC = -6.5, ReferenceElevationM = 1800, SeaLevelPressureHpa = 994, HumidityPct = 96, WindSpeedMs = 14.5, WindFromDeg = 305, WindGustsMs = 22.0, PrecipitationMmH = 9.5, FreezingLevelM = 450, FogDensity = 0.76, FogTopElevationM = 3200, CloudCover = 0.99, Wetness = 0.55, TimeOfDayHours = 14.0, SnowDepthM = 1.35, SnowfallCmH = 12.0, SnowAgeHours = 1.5, LakeIceFraction = 0.80, RoadClearState = "packed_snow", SoilTemp0Cm = -5.0, SnowSource = "preset", SeasonPhase = "winter" },
        ["march_thaw"] = new() { Preset = "march_thaw", TemperatureC = 3.5, ReferenceElevationM = 1100, SeaLevelPressureHpa = 1012, HumidityPct = 66, WindSpeedMs = 6.8, WindFromDeg = 185, PrecipitationMmH = 0.0, FreezingLevelM = 1850, FogDensity = 0.12, FogTopElevationM = 900, CloudCover = 0.36, Wetness = 0.74, TimeOfDayHours = 13.5, SnowDepthM = 0.38, SnowfallCmH = 0.0, SnowAgeHours = 72.0, LakeIceFraction = 0.18, RoadClearState = "slush", SoilTemp0Cm = 1.4, SnowSource = "preset", SeasonPhase = "winter" },
        ["winter_alpenglow"] = new() { Preset = "winter_alpenglow", TemperatureC = -3.8, ReferenceElevationM = 1700, SeaLevelPressureHpa = 1021, HumidityPct = 78, WindSpeedMs = 3.4, WindFromDeg = 290, PrecipitationMmH = 1.2, FreezingLevelM = 600, FogDensity = 0.16, FogTopElevationM = 900, CloudCover = 0.32, Wetness = 0.25, TimeOfDayHours = 16.55, SnowDepthM = 0.95, SnowfallCmH = 1.2, SnowAgeHours = 10.0, LakeIceFraction = 0.58, RoadClearState = "damp_salt", SoilTemp0Cm = -2.6, SnowSource = "preset", SeasonPhase = "winter" },
        ["golden_hour"] = new() { Preset = "golden_hour", TemperatureC = 14, ReferenceElevationM = 1500, SeaLevelPressureHpa = 1017, HumidityPct = 58, WindSpeedMs = 2.2, WindFromDeg = 240, WindGustsMs = 4.0, PrecipitationMmH = 0, FreezingLevelM = 3000, FogDensity = 0.12, FogTopElevationM = 900, CloudCover = 0.3, Wetness = 0, TimeOfDayHours = 19.25, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 30000, ShortwaveWm2 = 240, SoilMoisture = 0.24, SeasonPhase = "summer", RainbowIntensity = 0, LightningRate = 0 },
        ["alpine_night"] = new() { Preset = "alpine_night", TemperatureC = 13.5, ReferenceElevationM = 1500, SeaLevelPressureHpa = 1019, HumidityPct = 70, WindSpeedMs = 1.5, WindFromDeg = 200, WindGustsMs = 2.6, PrecipitationMmH = 0, FreezingLevelM = 2600, FogDensity = 0.14, FogTopElevationM = 950, CloudCover = 0.18, Wetness = 0, TimeOfDayHours = 21.75, SnowDepthM = 0, SnowfallCmH = 0, SnowAgeHours = 12, LakeIceFraction = 0, RoadClearState = "dry", SnowSource = "preset", VisibilityM = 25000, ShortwaveWm2 = 0, SoilMoisture = 0.25, SeasonPhase = "summer", RainbowIntensity = 0, LightningRate = 0 },
    };

    public WeatherService(AppDatabase db, HttpClient http) { _db = db; _http = http; }

    public static (string SeasonPhase, double LightningRate, double RainbowIntensity) ComputeNonWinterMetrics(
        int month,
        double snowDepthM,
        double precipMmH,
        double cloudCover,
        double capeJkg,
        double shortwaveWm2,
        int wmoCode,
        double localHour)
    {
        string seasonPhase = (snowDepthM >= 0.15 || month is 12 or 1 or 2)
            ? "winter"
            : (month is 3 or 4 or 5)
                ? "spring"
                : (month is 9 or 10 or 11)
                    ? "autumn"
                    : "summer";

        bool isStormWmo = wmoCode is 95 or 96 or 99;
        double lightningRate = 0.0;
        if (isStormWmo)
        {
            lightningRate = Math.Clamp(0.55 + Math.Min(0.45, capeJkg / 2400.0 + precipMmH * 0.02), 0.55, 1.0);
        }
        else if (capeJkg >= 450.0 && precipMmH >= 1.5)
        {
            lightningRate = Math.Clamp((capeJkg - 350.0) / 1800.0 * Math.Min(1.0, precipMmH / 6.0), 0.0, 0.95);
        }

        // Physical rainbow condition: low-to-mid sun (early morning or late afternoon), light shower/mist, breaks in cloud deck
        bool goodSunWindow = (localHour >= 6.5 && localHour <= 10.2) || (localHour >= 15.2 && localHour <= 19.8);
        double rainbowIntensity = 0.0;
        if (goodSunWindow && snowDepthM < 0.05 && precipMmH >= 0.15 && precipMmH <= 4.5 && cloudCover >= 0.22 && cloudCover <= 0.85 && shortwaveWm2 >= 140.0)
        {
            double sunFactor = Math.Clamp((shortwaveWm2 - 120.0) / 380.0, 0.0, 1.0);
            double rainFactor = Math.Clamp(1.0 - Math.Abs(precipMmH - 1.2) / 3.5, 0.25, 1.0);
            rainbowIntensity = Math.Clamp(sunFactor * rainFactor * 0.95, 0.0, 0.95);
        }

        return (seasonPhase, lightningRate, rainbowIntensity);
    }

    public static (double SnowAgeHours, double LakeIceFraction, string RoadClearState) ComputeSnowpackMetrics(
        double tempC,
        double elevationM,
        double wetness,
        double snowDepthM,
        double snowfallCmH,
        int wmoCode,
        double? soilTemp0Cm = null)
    {
        double clampedDepth = Math.Clamp(snowDepthM, 0.0, 5.0);
        double clampedFall = Math.Clamp(snowfallCmH, 0.0, 50.0);
        double clampedWet = Math.Clamp(wetness, 0.0, 1.0);
        bool isSnowWmo = wmoCode is 71 or 73 or 75 or 77 or 85 or 86;
        if (isSnowWmo && clampedFall < 0.2)
        {
            clampedFall = 0.5;
        }

        double snowAgeHours;
        if (clampedFall >= 1.5)
        {
            snowAgeHours = Math.Clamp(8.0 - clampedFall * 1.1, 1.0, 8.0);
        }
        else if (clampedFall >= 0.2)
        {
            snowAgeHours = 14.0;
        }
        else if (clampedDepth > 0.02)
        {
            if (tempC > 0.5) snowAgeHours = Math.Clamp(48.0 + tempC * 18.0, 48.0, 168.0);
            else if (tempC <= -4.0) snowAgeHours = 24.0;
            else snowAgeHours = 36.0;
        }
        else
        {
            snowAgeHours = 12.0;
        }

        double lakeIceFraction = 0.0;
        if (tempC < 1.5 || clampedDepth >= 0.25)
        {
            double coldFactor = Math.Clamp((1.2 - tempC) / 10.0, 0.0, 1.0);
            double eleBoost = Math.Clamp((elevationM - 700.0) / 1400.0, 0.0, 1.0) * 0.60;
            double snowBoost = Math.Clamp(clampedDepth / 1.25, 0.0, 0.45);
            double thawGate = (tempC > 0.5 && clampedDepth < 0.15) ? 0.0 : 1.0;
            lakeIceFraction = Math.Clamp((coldFactor * 0.80 + eleBoost * 0.55 + snowBoost * 0.55) * thawGate, 0.0, 1.0);
        }

        string roadClearState;
        if ((clampedDepth >= 0.05 && clampedFall >= 2.0 && tempC <= -2.0)
            || (clampedDepth >= 0.35 && tempC <= -3.5)
            || (clampedDepth >= 0.01 && tempC <= -3.0))
        {
            roadClearState = "packed_snow";
        }
        else if (clampedWet >= 0.15
                 && (tempC <= 0.5 || (soilTemp0Cm.HasValue && soilTemp0Cm.Value <= -0.2))
                 && clampedFall < 0.8
                 && clampedDepth < 0.08)
        {
            roadClearState = "black_ice";
        }
        else if ((clampedDepth >= 0.02 || clampedFall >= 0.2) && tempC > -3.0 && tempC <= 3.5)
        {
            roadClearState = "slush";
        }
        else if (clampedWet >= 0.12 && tempC <= 4.0)
        {
            roadClearState = "damp_salt";
        }
        else
        {
            roadClearState = "dry";
        }

        return (snowAgeHours, lakeIceFraction, roadClearState);
    }

    public async Task<(WeatherState Weather, bool CacheHit, string Source)> GetLiveWeatherAsync(
        double lat, double lon, double elevationM, CancellationToken ct = default)
    {
        string key = $"v3:{lat.ToString("F2", CultureInfo.InvariantCulture)}:{lon.ToString("F2", CultureInfo.InvariantCulture)}";
        var cachedJson = _db.GetExpiringJson("weather_cache", "grid_key", key);
        if (cachedJson != null)
        {
            var cached = JsonSerializer.Deserialize<WeatherState>(cachedJson, AlpenJson.Options);
            if (cached != null)
            {
                var nowLocal = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, GetZurichTimeZone());
                cached.TimeOfDayHours = nowLocal.Hour + nowLocal.Minute / 60.0;
                return (cached, true, "open-meteo-cache");
            }
        }

        try
        {
            var url =
                $"https://api.open-meteo.com/v1/forecast?latitude={lat.ToString("F4", CultureInfo.InvariantCulture)}" +
                $"&longitude={lon.ToString("F4", CultureInfo.InvariantCulture)}" +
                "&current=temperature_2m,relative_humidity_2m,precipitation,snowfall,snow_depth,cloud_cover,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code" +
                "&hourly=freezing_level_height,snow_depth,soil_temperature_0cm,cape,visibility,shortwave_radiation,soil_moisture_0_to_1cm&forecast_days=1&wind_speed_unit=ms&timezone=Europe%2FZurich";
            using var res = await _http.GetAsync(url, ct);
            res.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
            var cur = doc.RootElement.GetProperty("current");
            double tempC = cur.GetProperty("temperature_2m").GetDouble();
            double precip = cur.GetProperty("precipitation").GetDouble();
            double cloud = cur.GetProperty("cloud_cover").GetDouble() / 100.0;
            double rh = cur.GetProperty("relative_humidity_2m").GetDouble();
            int wmoCode = cur.TryGetProperty("weather_code", out var wcProp) && wcProp.ValueKind == JsonValueKind.Number
                ? wcProp.GetInt32()
                : 0;
            double seaLevelPressure = cur.TryGetProperty("pressure_msl", out var pmsl) && pmsl.ValueKind == JsonValueKind.Number
                ? pmsl.GetDouble()
                : 1013.25;
            double windSpeed = cur.GetProperty("wind_speed_10m").GetDouble();
            double windGusts = cur.TryGetProperty("wind_gusts_10m", out var wgProp) && wgProp.ValueKind == JsonValueKind.Number
                ? Math.Max(windSpeed, wgProp.GetDouble())
                : windSpeed * 1.4;
            double snowfallCmH = cur.TryGetProperty("snowfall", out var sfProp) && sfProp.ValueKind == JsonValueKind.Number
                ? Math.Max(0.0, sfProp.GetDouble())
                : 0.0;
            double snowDepthM = cur.TryGetProperty("snow_depth", out var sdProp) && sdProp.ValueKind == JsonValueKind.Number
                ? Math.Max(0.0, sdProp.GetDouble())
                : 0.0;

            var tzZurich = GetZurichTimeZone();
            var localZurich = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, tzZurich);
            double freezingLevelM = Math.Max(0, elevationM + tempC / 0.0065);
            double? soilTemp0Cm = null;
            double capeJkg = 0.0;
            double visibilityM = 24000.0;
            double shortwaveWm2 = 0.0;
            double soilMoisture = 0.25;
            if (doc.RootElement.TryGetProperty("hourly", out var hourly))
            {
                double? SampleHourly(string propName)
                {
                    if (hourly.TryGetProperty(propName, out var arr) && arr.ValueKind == JsonValueKind.Array && arr.GetArrayLength() > 0)
                    {
                        int idx = Math.Clamp(localZurich.Hour, 0, arr.GetArrayLength() - 1);
                        if (arr[idx].ValueKind == JsonValueKind.Number) return arr[idx].GetDouble();
                    }
                    return null;
                }
                if (SampleHourly("freezing_level_height") is double fl) freezingLevelM = Math.Max(0, fl);
                if (snowDepthM <= 0.0 && SampleHourly("snow_depth") is double sd) snowDepthM = Math.Max(0.0, sd);
                soilTemp0Cm = SampleHourly("soil_temperature_0cm");
                if (SampleHourly("cape") is double cp) capeJkg = Math.Max(0.0, cp);
                if (SampleHourly("visibility") is double vis) visibilityM = Math.Max(100.0, vis);
                if (SampleHourly("shortwave_radiation") is double sw) shortwaveWm2 = Math.Max(0.0, sw);
                if (SampleHourly("soil_moisture_0_to_1cm") is double sm) soilMoisture = Math.Clamp(sm, 0.0, 1.0);
            }

            string snowSource = "open-meteo";
            var slfDepth = await TryGetNearbySlfSnowDepthAsync(lat, lon, elevationM, ct);
            if (slfDepth.HasValue)
            {
                snowDepthM = Math.Clamp(slfDepth.Value, 0.0, 5.0);
                snowSource = "slf-imis";
            }

            bool isFogCode = wmoCode is 45 or 48;
            double wetness = precip > 0.1 ? Math.Min(1.0, 0.35 + precip * 0.12) : (snowDepthM > 0.05 && tempC > -1.0 ? 0.35 : 0.0);
            var (snowAgeHours, lakeIceFraction, roadClearState) = ComputeSnowpackMetrics(
                tempC, elevationM, wetness, snowDepthM, snowfallCmH, wmoCode, soilTemp0Cm);
            double localHour = localZurich.Hour + localZurich.Minute / 60.0;
            var (seasonPhase, lightningRate, rainbowIntensity) = ComputeNonWinterMetrics(
                localZurich.Month, snowDepthM, precip, cloud, capeJkg, shortwaveWm2, wmoCode, localHour);

            var ws = new WeatherState
            {
                Preset = "live",
                TemperatureC = tempC,
                ReferenceElevationM = elevationM,
                SeaLevelPressureHpa = Math.Clamp(seaLevelPressure, 940, 1055),
                HumidityPct = rh,
                WindSpeedMs = windSpeed,
                WindFromDeg = cur.GetProperty("wind_direction_10m").GetDouble(),
                WindGustsMs = windGusts,
                PrecipitationMmH = precip,
                FreezingLevelM = freezingLevelM,
                FogDensity = isFogCode ? 0.55 : visibilityM < 1500 ? 0.48 : rh > 92 ? 0.35 : 0.06,
                FogTopElevationM = elevationM + (isFogCode ? 280 : 400),
                CloudCover = cloud,
                Wetness = wetness,
                TimeOfDayHours = localHour,
                SnowDepthM = snowDepthM,
                SnowfallCmH = snowfallCmH,
                SnowAgeHours = snowAgeHours,
                LakeIceFraction = lakeIceFraction,
                RoadClearState = roadClearState,
                SoilTemp0Cm = soilTemp0Cm,
                SnowSource = snowSource,
                CapeJkg = capeJkg,
                VisibilityM = visibilityM,
                ShortwaveWm2 = shortwaveWm2,
                SoilMoisture = soilMoisture,
                SeasonPhase = seasonPhase,
                RainbowIntensity = rainbowIntensity,
                LightningRate = lightningRate,
            };
            _db.PutExpiringJson("weather_cache", "grid_key", key, JsonSerializer.Serialize(ws, AlpenJson.Options), CacheTtlMs);
            return (ws, false, snowSource == "slf-imis" ? "open-meteo+slf-imis" : "open-meteo-live");
        }
        catch
        {
            return (Presets["alpine_morning"], false, "fallback");
        }
    }

    private async Task<double?> TryGetNearbySlfSnowDepthAsync(double lat, double lon, double elevationM, CancellationToken ct)
    {
        try
        {
            string? stationsJson = _db.GetExpiringJson("weather_cache", "grid_key", "slf:stations:v1");
            if (stationsJson == null)
            {
                using var sCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                sCts.CancelAfter(TimeSpan.FromSeconds(3.5));
                using var sRes = await _http.GetAsync("https://measurement-api.slf.ch/public/api/imis/stations", sCts.Token);
                if (!sRes.IsSuccessStatusCode) return null;
                stationsJson = await sRes.Content.ReadAsStringAsync(sCts.Token);
                _db.PutExpiringJson("weather_cache", "grid_key", "slf:stations:v1", stationsJson, SlfStationsTtlMs);
            }

            string? latestJson = _db.GetExpiringJson("weather_cache", "grid_key", "slf:latest:v1");
            if (latestJson == null)
            {
                using var mCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                mCts.CancelAfter(TimeSpan.FromSeconds(3.5));
                using var mRes = await _http.GetAsync("https://measurement-api.slf.ch/public/api/imis/measurements", mCts.Token);
                if (!mRes.IsSuccessStatusCode) return null;
                latestJson = await mRes.Content.ReadAsStringAsync(mCts.Token);
                _db.PutExpiringJson("weather_cache", "grid_key", "slf:latest:v1", latestJson, SlfMeasurementsTtlMs);
            }

            var latestByCode = new Dictionary<string, double>(StringComparer.OrdinalIgnoreCase);
            using (var mDoc = JsonDocument.Parse(latestJson))
            {
                if (mDoc.RootElement.ValueKind != JsonValueKind.Array) return null;
                foreach (var item in mDoc.RootElement.EnumerateArray())
                {
                    if (!item.TryGetProperty("station_code", out var cProp) || cProp.ValueKind != JsonValueKind.String) continue;
                    if (!item.TryGetProperty("HS", out var hsProp) || hsProp.ValueKind != JsonValueKind.Number) continue;
                    double hsCm = hsProp.GetDouble();
                    if (hsCm >= 0.0 && hsCm <= 600.0)
                    {
                        string code = cProp.GetString()!;
                        latestByCode[code] = hsCm / 100.0;
                    }
                }
            }
            if (latestByCode.Count == 0) return null;

            double bestScore = double.MaxValue;
            double? bestDepthM = null;
            using (var sDoc = JsonDocument.Parse(stationsJson))
            {
                if (sDoc.RootElement.ValueKind != JsonValueKind.Array) return null;
                foreach (var st in sDoc.RootElement.EnumerateArray())
                {
                    if (!st.TryGetProperty("code", out var cProp) || cProp.ValueKind != JsonValueKind.String) continue;
                    string code = cProp.GetString()!;
                    if (!latestByCode.TryGetValue(code, out double depthM)) continue;
                    if (!st.TryGetProperty("lat", out var latProp) || !st.TryGetProperty("lon", out var lonProp)) continue;
                    if (!st.TryGetProperty("elevation", out var eleProp)) continue;
                    double sLat = latProp.GetDouble();
                    double sLon = lonProp.GetDouble();
                    double sEle = eleProp.GetDouble();

                    double dEle = Math.Abs(sEle - elevationM);
                    if (dEle > 450.0) continue;
                    double dLatKm = (sLat - lat) * 111.32;
                    double dLonKm = (sLon - lon) * 111.32 * Math.Cos(lat * Math.PI / 180.0);
                    double distKm = Math.Sqrt(dLatKm * dLatKm + dLonKm * dLonKm);
                    if (distKm > 20.0) continue;

                    double score = distKm + dEle * 0.025;
                    if (score < bestScore)
                    {
                        bestScore = score;
                        bestDepthM = depthM;
                    }
                }
            }
            return bestDepthM;
        }
        catch
        {
            return null;
        }
    }

    private static TimeZoneInfo GetZurichTimeZone()
    {
        try { return TimeZoneInfo.FindSystemTimeZoneById("Europe/Zurich"); }
        catch
        {
            try { return TimeZoneInfo.FindSystemTimeZoneById("W. Europe Standard Time"); }
            catch { return TimeZoneInfo.Local; }
        }
    }
}

public sealed class TileProxyService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private const long TileTtlMs = 14L * 24 * 60 * 60 * 1000;

    public TileProxyService(AppDatabase db, HttpClient http) { _db = db; _http = http; }

    public async Task<(string ContentType, byte[] Data)?> GetTileAsync(
        string layer, int z, int x, int y, CancellationToken ct = default)
    {
        if (z < 0 || z > 19) return null;
        int maxTile = 1 << z;
        if (x < 0 || y < 0 || x >= maxTile || y >= maxTile) return null;
        string key = $"{layer}:{z}:{x}:{y}";
        var cached = _db.GetMapTile(key);
        if (cached.HasValue) return cached;

        string? url = layer switch
        {
            "osm" => $"https://tile.openstreetmap.org/{z}/{x}/{y}.png",
            "swisstopo" => $"https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/{z}/{x}/{y}.jpeg",
            _ => null,
        };
        if (url == null) return null;

        try
        {
            using var res = await _http.GetAsync(url, ct);
            if (!res.IsSuccessStatusCode) return null;
            var bytes = await res.Content.ReadAsByteArrayAsync(ct);
            var contentType = res.Content.Headers.ContentType?.MediaType
                ?? (layer == "osm" ? "image/png" : "image/jpeg");
            _db.PutMapTile(key, contentType, bytes, TileTtlMs);
            return (contentType, bytes);
        }
        catch { return null; }
    }
}

/// <summary>
/// Heavy-compute C# Terrain Pipeline:
/// - Caches raw swisstopo Quantized Mesh `.terrain` tiles in SQLite (`terrain_tile_cache`)
/// - Compiles & caches per-route `RouteCorridorCarver` spatial hashes
/// - Builds, carves, and caches GPU-ready `ARM1` binary meshes off the browser main thread!
/// </summary>
public sealed class TerrainTileService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private readonly SemaphoreSlim _layerLock = new(1, 1);
    private string? _tileUrlTemplate;
    private string _tileVersion = "1.43646.0";

    private readonly ConcurrentDictionary<string, (RoutePackage Route, RouteCorridorCarver Carver)> _carvers = new();
    private readonly ConcurrentDictionary<string, byte[]> _carvedCache = new();

    public TerrainTileService(AppDatabase db, HttpClient http) { _db = db; _http = http; }

    public void InvalidateRoute(string routeId)
    {
        _carvers.TryRemove(routeId, out _);
        foreach (var k in _carvedCache.Keys.Where(k => k.StartsWith(routeId + "|", StringComparison.Ordinal)).ToList())
            _carvedCache.TryRemove(k, out _);
    }

    private async Task EnsureLayerMetaAsync(CancellationToken ct)
    {
        if (_tileUrlTemplate != null) return;
        await _layerLock.WaitAsync(ct);
        try
        {
            if (_tileUrlTemplate != null) return;
            using var res = await _http.GetAsync(SwisstopoEndpoints.TerrainQuantizedMesh + "layer.json", ct);
            res.EnsureSuccessStatusCode();
            using var doc = JsonDocument.Parse(await res.Content.ReadAsStringAsync(ct));
            string tpl = "{z}/{x}/{y}.terrain";
            if (doc.RootElement.TryGetProperty("tiles", out var tiles) && tiles.GetArrayLength() > 0)
                tpl = tiles[0].GetString() ?? tpl;
            if (doc.RootElement.TryGetProperty("version", out var ver) && ver.ValueKind == JsonValueKind.String)
                _tileVersion = ver.GetString() ?? _tileVersion;

            _tileUrlTemplate = tpl.StartsWith("http", StringComparison.OrdinalIgnoreCase)
                ? tpl
                : SwisstopoEndpoints.TerrainQuantizedMesh + tpl.TrimStart('/');
        }
        finally
        {
            _layerLock.Release();
        }
    }

    public async Task<byte[]?> GetCarvedTerrainMeshAsync(
        string routeId, int z, int x, int y, string tier, CancellationToken ct = default)
    {
        string carvedKey = $"{routeId}|{tier}|{z}/{x}/{y}";
        if (_carvedCache.TryGetValue(carvedKey, out var cachedMesh))
            return cachedMesh;

        if (!_carvers.TryGetValue(routeId, out var routeEntry))
        {
            var route = _db.GetRoute(routeId);
            if (route == null) return null;
            routeEntry = (route, new RouteCorridorCarver(route));
            _carvers[routeId] = routeEntry;
        }

        string rawKey = $"{z}/{x}/{y}";
        byte[]? rawBytes = _db.GetTerrainTile(rawKey);
        if (rawBytes == null)
        {
            await EnsureLayerMetaAsync(ct);
            if (_tileUrlTemplate == null) return null;

            string url = _tileUrlTemplate
                .Replace("{z}", z.ToString(CultureInfo.InvariantCulture))
                .Replace("{x}", x.ToString(CultureInfo.InvariantCulture))
                .Replace("{y}", y.ToString(CultureInfo.InvariantCulture))
                .Replace("{version}", _tileVersion);

            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.TryAddWithoutValidation("Accept", "application/vnd.quantized-mesh,application/octet-stream;q=0.9,*/*;q=0.01");
            using var res = await _http.SendAsync(req, ct);
            if (!res.IsSuccessStatusCode) return null;
            rawBytes = await res.Content.ReadAsByteArrayAsync(ct);
            _db.PutTerrainTile(rawKey, rawBytes);
        }

        // Execute heavy Quantized Mesh decoding, LV95 projection, 3-pass subdivision & carving on threadpool!
        var built = await Task.Run(() =>
            TerrainMeshBuilder.BuildCarvedBinaryMesh(
                rawBytes, z, x, y, tier, routeEntry.Route.OriginLV95, routeEntry.Carver), ct);

        if (_carvedCache.Count > 300) _carvedCache.Clear();
        _carvedCache[carvedKey] = built;
        return built;
    }
}
