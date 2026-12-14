using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Api.Services;

public sealed record OsmRoadWay(
    string Highway,
    int? Lanes,
    double? WidthM,
    string? Surface,
    string? TrackType,
    bool HasBikeLane,
    bool IsOneWay,
    bool BicycleDesignated,
    List<(double East, double North)> PointsLV95);

/// <summary>
/// Enriches route stations with real OpenStreetMap road classification (`highway`, `lanes`,
/// `width`, `surface`, `tracktype`, `cycleway`) cached permanently in SQLite `overpass_cache`.
/// Complements official swisstopo `ch.swisstopo.base.vt` MVT geometry alignment (which merges
/// tertiary, residential, service, and paved farm lanes into a single `minor` class) so every
/// road renders with its true Swiss lane count, width, markings, and surface (2-lane Haupt-/
/// Kantonsstrasse vs narrow village/country lane vs single-lane farm track vs Radweg vs gravel)!
/// </summary>
public sealed class OsmRoadClassifierService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private static readonly SemaphoreSlim OverpassGate = new(1, 1);
    private static readonly string[] Endpoints =
    [
        "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
        "https://overpass.openstreetmap.fr/api/interpreter",
        "https://overpass-api.de/api/interpreter",
    ];
    private static readonly Regex WidthNumRegex = new(@"(\d+(?:[.,]\d+)?)", RegexOptions.Compiled);

    public OsmRoadClassifierService(AppDatabase db, HttpClient http)
    {
        _db = db;
        _http = http;
    }

    public async Task<int> ClassifyRouteAsync(RoutePackage route, CancellationToken ct)
    {
        if (route.Stations.Count < 2) return 0;

        string cacheKey = $"osm_roads_v1:{route.Id}";
        string? cachedJson = _db.GetExpiringJson("overpass_cache", "corridor_key", cacheKey);
        List<OsmRoadWay>? ways = null;
        bool allBoxesOk = true;

        if (!string.IsNullOrEmpty(cachedJson))
        {
            ways = ParseCachedWays(cachedJson);
        }

        if (ways == null || ways.Count == 0)
        {
            var (fetchedWays, complete) = await FetchWaysFromOverpassAsync(route, ct);
            ways = fetchedWays;
            allBoxesOk = complete;
            if (ways.Count > 0 && complete)
            {
                string serialized = SerializeWays(ways);
                _db.PutExpiringJson("overpass_cache", "corridor_key", cacheKey, serialized, ttlMs: 180L * 24 * 3600 * 1000);
            }
        }

        if (ways.Count == 0) return 0;

        int matched = ApplyOsmWaysToRoute(route, ways);
        if (matched > 0 && allBoxesOk)
        {
            route.OsmRoadClassified = true;
        }
        return matched;
    }

    private async Task<(List<OsmRoadWay> Ways, bool Complete)> FetchWaysFromOverpassAsync(RoutePackage route, CancellationToken ct)
    {
        await OverpassGate.WaitAsync(ct);
        try
        {
        var stations = route.Stations;
        // Group stations into ~5.5km corridor bounding boxes (3x fewer Overpass calls on 140km+ routes,
        // each box individually cached in SQLite `overpass_cache` so partial progress is never lost!)
        const double padDeg = 0.0012; // ~130m margin around route corridor
        var boxes = new List<(double S, double W, double N, double E)>();
        int idx = 0;
        while (idx < stations.Count)
        {
            double startDist = stations[idx].DistanceM;
            double minLat = stations[idx].Lat, maxLat = stations[idx].Lat;
            double minLon = stations[idx].Lon, maxLon = stations[idx].Lon;
            while (idx < stations.Count && stations[idx].DistanceM - startDist <= 5500.0)
            {
                var st = stations[idx];
                if (st.Lat < minLat) minLat = st.Lat;
                if (st.Lat > maxLat) maxLat = st.Lat;
                if (st.Lon < minLon) minLon = st.Lon;
                if (st.Lon > maxLon) maxLon = st.Lon;
                idx++;
            }
            boxes.Add((minLat - padDeg, minLon - padDeg, maxLat + padDeg, maxLon + padDeg));
        }

        const string hwRegex = "^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|cycleway|track|path)$";
        var dedupById = new Dictionary<long, OsmRoadWay>();
        int succeededBoxes = 0;
        int consecutiveFailures = 0;

        for (int b = 0; b < boxes.Count; b++)
        {
            var box = boxes[b];
            string boxKey = string.Create(CultureInfo.InvariantCulture,
                $"osm_box_v1:{box.S:F3}_{box.W:F3}_{box.N:F3}_{box.E:F3}");

            string? cachedBox = _db.GetExpiringJson("overpass_cache", "corridor_key", boxKey);
            if (!string.IsNullOrEmpty(cachedBox))
            {
                var boxWays = ParseCachedWays(cachedBox);
                if (boxWays != null)
                {
                    foreach (var w in boxWays)
                    {
                        long syntheticId = HashCode.Combine(w.Highway, w.PointsLV95[0].East, w.PointsLV95[0].North, w.PointsLV95[^1].East);
                        dedupById.TryAdd(syntheticId, w);
                    }
                    succeededBoxes++;
                    consecutiveFailures = 0;
                    continue;
                }
            }

            if (consecutiveFailures >= 3)
            {
                Console.WriteLine($"[OsmRoadClassifier] Public Overpass mirrors overloaded — stopping early after {succeededBoxes}/{boxes.Count} boxes (swisstopo MVT classes already active).");
                break;
            }

            string query = string.Create(CultureInfo.InvariantCulture,
                $"[out:json][timeout:10];way[\"highway\"~\"{hwRegex}\"]({box.S:F4},{box.W:F4},{box.N:F4},{box.E:F4});out tags geom;");

            bool boxOk = false;
            foreach (var ep in Endpoints)
            {
                try
                {
                    using var cts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                    cts.CancelAfter(TimeSpan.FromSeconds(10));
                    using var content = new StringContent(
                        "data=" + Uri.EscapeDataString(query),
                        System.Text.Encoding.UTF8,
                        "application/x-www-form-urlencoded");
                    using var res = await _http.PostAsync(ep, content, cts.Token);
                    if (!res.IsSuccessStatusCode)
                    {
                        Console.WriteLine($"[OsmRoadClassifier] {ep} HTTP {(int)res.StatusCode} (box {b + 1}/{boxes.Count})");
                        continue;
                    }

                    string body = await res.Content.ReadAsStringAsync(cts.Token);
                    if (string.IsNullOrWhiteSpace(body) || !body.TrimStart().StartsWith('{')) continue;

                    var localBox = new Dictionary<long, OsmRoadWay>();
                    ParseOverpassResponse(body, localBox);
                    foreach (var kv in localBox) dedupById.TryAdd(kv.Key, kv.Value);
                    _db.PutExpiringJson("overpass_cache", "corridor_key", boxKey, SerializeWays(localBox.Values.ToList()), ttlMs: 180L * 24 * 3600 * 1000);
                    boxOk = true;
                    succeededBoxes++;
                    consecutiveFailures = 0;
                    break;
                }
                catch (Exception ex)
                {
                    Console.WriteLine($"[OsmRoadClassifier] {ep} failed (box {b + 1}/{boxes.Count}): {ex.GetType().Name}: {ex.Message}");
                }
            }

            if (!boxOk)
            {
                consecutiveFailures++;
            }
            else if (b + 1 < boxes.Count)
            {
                await Task.Delay(250, ct);
            }
        }

        bool complete = succeededBoxes >= Math.Max(1, (int)Math.Ceiling(boxes.Count * 0.85));
        Console.WriteLine($"[OsmRoadClassifier] Classified '{route.Name}' with {dedupById.Count} OSM ways ({succeededBoxes}/{boxes.Count} boxes, complete={complete}).");
        return (dedupById.Values.ToList(), complete);
        }
        finally
        {
            OverpassGate.Release();
        }
    }

    private static void ParseOverpassResponse(string json, Dictionary<long, OsmRoadWay> output)
    {
        using var doc = JsonDocument.Parse(json);
        if (!doc.RootElement.TryGetProperty("elements", out var elements) || elements.ValueKind != JsonValueKind.Array)
            return;

        foreach (var el in elements.EnumerateArray())
        {
            if (!el.TryGetProperty("id", out var idEl) || !idEl.TryGetInt64(out long id)) continue;
            if (output.ContainsKey(id)) continue;
            if (!el.TryGetProperty("tags", out var tags) || tags.ValueKind != JsonValueKind.Object) continue;
            if (!el.TryGetProperty("geometry", out var geom) || geom.ValueKind != JsonValueKind.Array) continue;

            string hw = GetTag(tags, "highway");
            if (string.IsNullOrEmpty(hw)) continue;

            var pts = new List<(double East, double North)>(geom.GetArrayLength());
            foreach (var pt in geom.EnumerateArray())
            {
                if (!pt.TryGetProperty("lat", out var latEl) || !pt.TryGetProperty("lon", out var lonEl)) continue;
                var lv = SwissCoordinates.Wgs84ToLV95(latEl.GetDouble(), lonEl.GetDouble(), 0);
                pts.Add((lv.East, lv.North));
            }
            if (pts.Count < 2) continue;

            int? lanes = ParseIntTag(GetTag(tags, "lanes"));
            double? widthM = ParseWidthM(GetTag(tags, "width"));
            string? surface = NullIfEmpty(GetTag(tags, "surface"));
            string? trackType = NullIfEmpty(GetTag(tags, "tracktype"));
            string cw = GetTag(tags, "cycleway");
            string cwr = GetTag(tags, "cycleway:right");
            string cwl = GetTag(tags, "cycleway:left");
            string cwb = GetTag(tags, "cycleway:both");
            bool hasBikeLane =
                IsLaneValue(cw) || IsLaneValue(cwr) || IsLaneValue(cwl) || IsLaneValue(cwb);
            bool isOneWay = GetTag(tags, "oneway") is "yes" or "true" or "1";
            string bicycle = GetTag(tags, "bicycle");
            bool bikeDesig = bicycle is "designated" or "official" or "yes";

            output[id] = new OsmRoadWay(hw, lanes, widthM, surface, trackType, hasBikeLane, isOneWay, bikeDesig, pts);
        }
    }

    private static bool IsLaneValue(string v) =>
        v is "lane" or "shared_lane" or "opposite_lane" or "track";

    private static string GetTag(JsonElement tags, string key) =>
        tags.TryGetProperty(key, out var val) && val.ValueKind == JsonValueKind.String
            ? val.GetString()!.Trim().ToLowerInvariant()
            : string.Empty;

    private static string? NullIfEmpty(string s) => string.IsNullOrEmpty(s) ? null : s;

    private static int? ParseIntTag(string s)
    {
        if (string.IsNullOrEmpty(s)) return null;
        if (int.TryParse(s, NumberStyles.Integer, CultureInfo.InvariantCulture, out int v) && v is >= 1 and <= 8)
            return v;
        return null;
    }

    private static double? ParseWidthM(string s)
    {
        if (string.IsNullOrEmpty(s)) return null;
        var m = WidthNumRegex.Match(s);
        if (!m.Success) return null;
        var norm = m.Groups[1].Value.Replace(',', '.');
        if (double.TryParse(norm, NumberStyles.Float, CultureInfo.InvariantCulture, out double v) && v is >= 1.5 and <= 20.0)
            return Math.Clamp(v, 2.2, 8.5);
        return null;
    }

    private sealed record CompactCachedWay(
        string H, int? L, double? W, string? S, string? T, bool B, bool O, bool D, double[] E, double[] N);

    private static string SerializeWays(List<OsmRoadWay> ways)
    {
        var compact = ways.Select(w => new CompactCachedWay(
            w.Highway, w.Lanes, w.WidthM, w.Surface, w.TrackType, w.HasBikeLane, w.IsOneWay, w.BicycleDesignated,
            w.PointsLV95.Select(p => Math.Round(p.East, 1)).ToArray(),
            w.PointsLV95.Select(p => Math.Round(p.North, 1)).ToArray())).ToList();
        return JsonSerializer.Serialize(compact, AlpenJson.Options);
    }

    private static List<OsmRoadWay>? ParseCachedWays(string json)
    {
        try
        {
            var compact = JsonSerializer.Deserialize<List<CompactCachedWay>>(json, AlpenJson.Options);
            if (compact == null || compact.Count == 0) return null;
            var outList = new List<OsmRoadWay>(compact.Count);
            foreach (var c in compact)
            {
                if (c.E == null || c.N == null || c.E.Length < 2 || c.E.Length != c.N.Length) continue;
                var pts = new List<(double, double)>(c.E.Length);
                for (int i = 0; i < c.E.Length; i++) pts.Add((c.E[i], c.N[i]));
                outList.Add(new OsmRoadWay(c.H, c.L, c.W, c.S, c.T, c.B, c.O, c.D, pts));
            }
            return outList;
        }
        catch
        {
            return null;
        }
    }

    private readonly record struct OsmSeg(
        double Ax, double Ay,
        double Bx, double By,
        double Ux, double Uy,
        int WayIdx);

    private readonly record struct ClassifiedSpec(string RoadClass, int Lanes, double WidthM, string Surface);

    public static int ApplyOsmWaysToRoute(RoutePackage route, IReadOnlyList<OsmRoadWay> ways)
    {
        var stations = route.Stations;
        int n = stations.Count;
        if (n < 2 || ways.Count == 0) return 0;

        const double cellSizeM = 30.0;
        const double maxMatchDistM = 16.0;
        const double minParallelDot = 0.74;

        // 1. Pre-classify each OSM way into authentic Swiss road class, lanes, width, and surface
        var specs = new ClassifiedSpec[ways.Count];
        var penalties = new double[ways.Count];
        for (int wi = 0; wi < ways.Count; wi++)
        {
            var w = ways[wi];
            specs[wi] = DeriveSpec(w);
            // Slightly prefer real cycling/car roads over parallel pedestrian sidewalks right alongside a road
            penalties[wi] = w.Highway switch
            {
                "footway" when !w.BicycleDesignated => 3.5,
                "path" when !w.BicycleDesignated => 2.2,
                "service" => 0.45,
                _ => 0.0,
            };
        }

        // 2. Build 30m LV95 spatial hash of all OSM way segments
        var grid = new Dictionary<(int, int), List<OsmSeg>>(ways.Count * 2);
        for (int wi = 0; wi < ways.Count; wi++)
        {
            var pts = ways[wi].PointsLV95;
            for (int i = 0; i < pts.Count - 1; i++)
            {
                var a = pts[i];
                var b = pts[i + 1];
                double dx = b.East - a.East;
                double dy = b.North - a.North;
                double len = double.Hypot(dx, dy);
                if (len < 0.4) continue;
                var seg = new OsmSeg(a.East, a.North, b.East, b.North, dx / len, dy / len, wi);

                int minCx = (int)Math.Floor((Math.Min(a.East, b.East) - maxMatchDistM) / cellSizeM);
                int maxCx = (int)Math.Floor((Math.Max(a.East, b.East) + maxMatchDistM) / cellSizeM);
                int minCy = (int)Math.Floor((Math.Min(a.North, b.North) - maxMatchDistM) / cellSizeM);
                int maxCy = (int)Math.Floor((Math.Max(a.North, b.North) + maxMatchDistM) / cellSizeM);
                for (int cx = minCx; cx <= maxCx; cx++)
                {
                    for (int cy = minCy; cy <= maxCy; cy++)
                    {
                        var key = (cx, cy);
                        if (!grid.TryGetValue(key, out var list))
                        {
                            list = new List<OsmSeg>(4);
                            grid[key] = list;
                        }
                        list.Add(seg);
                    }
                }
            }
        }

        // 3. Match every route station to its closest parallel OSM way
        var matchedWay = new int[n];
        Array.Fill(matchedWay, -1);
        int matchedCount = 0;

        for (int i = 0; i < n; i++)
        {
            var s = stations[i];
            int prev = Math.Max(0, i - 1);
            int next = Math.Min(n - 1, i + 1);
            double rdx = stations[next].East - stations[prev].East;
            double rdy = stations[next].North - stations[prev].North;
            double rLen = double.Hypot(rdx, rdy);
            if (rLen < 1e-4) continue;
            double rux = rdx / rLen;
            double ruy = rdy / rLen;

            int cx = (int)Math.Floor(s.East / cellSizeM);
            int cy = (int)Math.Floor(s.North / cellSizeM);

            double bestScore = double.PositiveInfinity;
            int bestWay = -1;

            for (int ox = -1; ox <= 1; ox++)
            {
                for (int oy = -1; oy <= 1; oy++)
                {
                    if (!grid.TryGetValue((cx + ox, cy + oy), out var list)) continue;
                    for (int k = 0; k < list.Count; k++)
                    {
                        var seg = list[k];
                        double align = Math.Abs(rux * seg.Ux + ruy * seg.Uy);
                        if (align < minParallelDot) continue;

                        double sdx = seg.Bx - seg.Ax;
                        double sdy = seg.By - seg.Ay;
                        double l2 = sdx * sdx + sdy * sdy;
                        double t = l2 > 1e-6 ? Math.Clamp(((s.East - seg.Ax) * sdx + (s.North - seg.Ay) * sdy) / l2, 0.0, 1.0) : 0.0;
                        double px = seg.Ax + sdx * t;
                        double py = seg.Ay + sdy * t;
                        double dist = double.Hypot(px - s.East, py - s.North);
                        if (dist > maxMatchDistM) continue;

                        double score = dist + penalties[seg.WayIdx] + (1.0 - align) * 4.0;
                        if (score < bestScore)
                        {
                            bestScore = score;
                            bestWay = seg.WayIdx;
                        }
                    }
                }
            }

            if (bestWay >= 0)
            {
                matchedWay[i] = bestWay;
                matchedCount++;
            }
        }

        if (matchedCount == 0) return 0;

        // 4. Fill short unmatched gaps at intersections (<= 6 stations) & majority-smooth class over 5 stations
        for (int i = 0; i < n; i++)
        {
            if (matchedWay[i] >= 0) continue;
            for (int r = 1; r <= 6; r++)
            {
                if (i - r >= 0 && matchedWay[i - r] >= 0) { matchedWay[i] = matchedWay[i - r]; break; }
                if (i + r < n && matchedWay[i + r] >= 0) { matchedWay[i] = matchedWay[i + r]; break; }
            }
        }

        var smoothWay = new int[n];
        for (int i = 0; i < n; i++)
        {
            int cur = matchedWay[i];
            if (cur < 0) { smoothWay[i] = -1; continue; }
            int bestW = cur;
            int bestVotes = 0;
            for (int w = -2; w <= 2; w++)
            {
                int cand = matchedWay[Math.Clamp(i + w, 0, n - 1)];
                if (cand < 0) continue;
                var candCls = specs[cand].RoadClass;
                var candSurf = specs[cand].Surface;
                int votes = 0;
                for (int u = -2; u <= 2; u++)
                {
                    int other = matchedWay[Math.Clamp(i + u, 0, n - 1)];
                    if (other >= 0 && specs[other].RoadClass == candCls && specs[other].Surface == candSurf) votes++;
                }
                if (votes > bestVotes)
                {
                    bestVotes = votes;
                    bestW = cand;
                }
            }
            smoothWay[i] = bestW;
        }

        // 5. Apply authentic Swiss road class, lane count, width, and surface (preserving historic cobblestones!)
        for (int i = 0; i < n; i++)
        {
            int wi = smoothWay[i];
            if (wi < 0) continue;
            var spec = specs[wi];
            var st = stations[i];
            st.RoadClass = spec.RoadClass;
            st.Lanes = spec.Lanes;

            // Preserve bundled/historic cobblestone passes (e.g. Via Tremola) unless OSM explicitly says otherwise
            if (st.Surface == "cobblestone")
            {
                st.RoadWidthM = Math.Max(4.2, Math.Min(st.RoadWidthM, 6.2));
            }
            else
            {
                st.RoadWidthM = Math.Round(spec.WidthM, 2);
                st.Surface = spec.Surface;
            }
        }

        return matchedCount;
    }

    private static ClassifiedSpec DeriveSpec(OsmRoadWay w)
    {
        bool surfCobble = w.Surface is "cobblestone" or "sett" or "unhewn_cobblestone" or "paving_stones";
        bool surfGravel = w.Surface is "gravel" or "fine_gravel" or "compacted" or "unpaved" or "dirt" or "ground" or "earth" or "grass" or "pebblestone" or "sand" or "woodchips";
        bool surfPaved = w.Surface is "asphalt" or "paved" or "concrete" or "concrete:plates" or "concrete:lanes" or "chipseal";
        bool isTrackUnpaved = w.Highway == "track" && !surfPaved && !surfCobble && w.TrackType != "grade1";

        string surface = surfCobble ? "cobblestone" : ((surfGravel || isTrackUnpaved) ? "gravel" : "asphalt");

        string roadClass;
        int lanes;
        double defaultWidth;

        switch (w.Highway)
        {
            case "motorway":
                roadClass = "motorway";
                lanes = w.Lanes ?? 2;
                defaultWidth = 7.6;
                break;
            case "trunk":
                roadClass = "trunk";
                lanes = w.Lanes ?? 2;
                defaultWidth = 7.2;
                break;
            case "primary":
                roadClass = "primary";
                lanes = w.Lanes ?? (w.IsOneWay ? 1 : 2);
                defaultWidth = lanes <= 1 ? 4.8 : (w.HasBikeLane ? 7.2 : 6.8);
                break;
            case "secondary":
                roadClass = "secondary";
                lanes = w.Lanes ?? (w.IsOneWay ? 1 : 2);
                defaultWidth = lanes <= 1 ? 4.6 : (w.HasBikeLane ? 6.8 : 6.2);
                break;
            case "tertiary":
                lanes = w.Lanes ?? (w.IsOneWay ? 1 : 2);
                roadClass = lanes <= 1 ? "minor" : "tertiary";
                defaultWidth = lanes <= 1 ? 4.4 : (w.HasBikeLane ? 6.5 : 5.6);
                break;
            case "unclassified":
                lanes = w.Lanes ?? 1;
                roadClass = lanes >= 2 ? "tertiary" : "unclassified";
                defaultWidth = lanes >= 2 ? 5.4 : 4.2;
                break;
            case "residential":
                lanes = w.Lanes ?? 1;
                roadClass = "residential";
                defaultWidth = lanes >= 2 ? 5.2 : 4.4;
                break;
            case "living_street":
                lanes = 1;
                roadClass = "living_street";
                defaultWidth = 4.0;
                break;
            case "service":
                lanes = 1;
                roadClass = "service";
                defaultWidth = 3.4;
                break;
            case "cycleway":
                lanes = 1;
                roadClass = "cycleway";
                defaultWidth = 2.6;
                break;
            case "track":
                lanes = 1;
                roadClass = "track";
                defaultWidth = surface == "gravel" ? 2.9 : 3.1;
                break;
            default: // path / footway
                lanes = 1;
                roadClass = surface == "gravel" ? "path" : "cycleway";
                defaultWidth = 2.5;
                break;
        }

        double width = w.WidthM ?? defaultWidth;
        if (w.HasBikeLane && roadClass is "primary" or "secondary" or "tertiary" && lanes >= 2)
        {
            width = Math.Max(width, 6.5);
        }

        return new ClassifiedSpec(roadClass, lanes, width, surface);
    }
}
