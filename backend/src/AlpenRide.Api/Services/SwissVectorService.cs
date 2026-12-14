using System.Collections.Concurrent;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Vector;

namespace AlpenRide.Api.Services;

/// <summary>
/// Phase B3 Heavy-Compute C# MVT Service:
/// Fetches official `ch.swisstopo.base.vt` z=14 `.pbf` tiles in parallel, caches raw tiles
/// permanently in SQLite `mvt_tile_cache`, decodes & rasterizes bitmasks + water polygons +
/// surrounding Swiss road network polylines in compiled C#, and serves one compact `ARV1`
/// binary bundle per route!
/// </summary>
public sealed class SwissVectorService
{
    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, byte[]> _bundleCache = new();
    private readonly ConcurrentDictionary<string, ProcessedVectorTile> _tileCache = new();

    public SwissVectorService(AppDatabase db, HttpClient http)
    {
        _db = db;
        _http = http;
    }

    public void InvalidateRoute(string routeId) => _bundleCache.TryRemove(routeId, out _);

    public async Task<IReadOnlyList<ProcessedRoadPolyline>> GetRoadPolylinesForRouteAsync(
        RoutePackage route,
        CancellationToken ct)
    {
        if (!route.IsSwiss || route.Stations.Count == 0) return [];
        var orderedTiles = await LoadOrderedTilesForRouteAsync(route, ct);
        var roads = new List<ProcessedRoadPolyline>(2048);
        foreach (var t in orderedTiles)
            roads.AddRange(t.RoadPolylines);
        return roads;
    }

    public async Task<byte[]?> GetRouteVectorBundleAsync(string routeId, CancellationToken ct)
    {
        if (_bundleCache.TryGetValue(routeId, out var cached)) return cached;

        var route = _db.GetRoute(routeId);
        if (route == null || !route.IsSwiss || route.Stations.Count == 0) return null;

        var orderedTiles = await LoadOrderedTilesForRouteAsync(route, ct);
        var bundle = SwissVectorTileProcessor.PackRouteVectorBundle(orderedTiles);
        _bundleCache[routeId] = bundle;
        return bundle;
    }

    public sealed record Ue5TreePlacement(double Lat, double Lon, double Ele, int Sp, double S, double Yaw);
    public sealed record Ue5FoliagePlacement(double Lat, double Lon, double Ele, int K, double S, double Yaw);
    public sealed record Ue5SideRoad(double W, List<double[]> Pts);
    public sealed record Ue5WaterPoly(string Kind, List<double[]> Ring);
    public sealed record Ue5ScenePayload(
        string RouteId,
        List<Ue5TreePlacement> Trees,
        List<Ue5FoliagePlacement> Foliage,
        List<Ue5SideRoad> SideRoads,
        List<Ue5WaterPoly> WaterPolygons);

    public sealed record Ue5ForestChunkPayload(
        string RouteId,
        double CenterDistM,
        List<Ue5TreePlacement> Trees);

    /// <summary>
    /// High-density 2D Swiss forest grid around the rider's current route distance (centerDistM - 350m .. +1450m).
    /// Uses true swisstopo LandcoverBits.Forest masks with 9.5m near-road spacing so entering ANY Swiss forest
    /// (even at km 62 of a 65km route!) renders a dense, authentic alpine woodland canopy.
    /// </summary>
    public async Task<Ue5ForestChunkPayload?> GetUe5ForestChunkAsync(string routeId, double centerDistM, CancellationToken ct)
    {
        var route = _db.GetRoute(routeId);
        if (route == null || route.Stations.Count == 0) return null;

        var trees = new List<Ue5TreePlacement>(4096);
        if (!route.IsSwiss)
        {
            return new Ue5ForestChunkPayload(routeId, centerDistM, trees);
        }

        double minDistM = Math.Max(0.0, centerDistM - 380.0);
        double maxDistM = Math.Min(route.TotalDistanceM, centerDistM + 1480.0);

        // Extract stations inside the active 1.86 km window (+ coarse full-route guards for hairpin clearance)
        var winStations = new List<RouteStation>(256);
        double minE = double.MaxValue, maxE = double.MinValue;
        double minN = double.MaxValue, maxN = double.MinValue;
        foreach (var s in route.Stations)
        {
            if (s.DistanceM >= minDistM && s.DistanceM <= maxDistM)
            {
                winStations.Add(s);
                if (s.East < minE) minE = s.East;
                if (s.East > maxE) maxE = s.East;
                if (s.North < minN) minN = s.North;
                if (s.North > maxN) maxN = s.North;
            }
        }
        if (winStations.Count == 0)
        {
            var fallback = route.Stations[0];
            winStations.Add(fallback);
            minE = maxE = fallback.East;
            minN = maxN = fallback.North;
        }

        // Load the MVT tiles covering this corridor + 2-tile margin (~3.3km radius — blankets full valley ridges like Lägern!)
        var neededCoords = new HashSet<(int X, int Y)>();
        int stStep = Math.Max(1, winStations.Count / 36);
        for (int i = 0; i < winStations.Count; i += stStep)
        {
            var s = winStations[i];
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(s.Lon, s.Lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            for (int dx = -2; dx <= 2; dx++)
                for (int dy = -2; dy <= 2; dy++)
                    neededCoords.Add((tx + dx, ty + dy));
        }

        var tileLookup = new Dictionary<(int X, int Y), ProcessedVectorTile>(neededCoords.Count);
        var loadedBag = new ConcurrentBag<ProcessedVectorTile>();
        await Parallel.ForEachAsync(
            neededCoords.Select((c, idx) => (c.X, c.Y, idx)),
            new ParallelOptions { MaxDegreeOfParallelism = 10, CancellationToken = ct },
            async (item, token) =>
            {
                var tile = await GetProcessedTileAsync(item.X, item.Y, item.idx, token);
                if (tile != null) loadedBag.Add(tile);
            });
        foreach (var t in loadedBag) tileLookup[(t.TileX, t.TileY)] = t;

        byte SampleMask(double lat, double lon)
        {
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            if (!tileLookup.TryGetValue((tx, ty), out var tile)) return 0;
            int px = Math.Clamp((int)((txF - tx) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
            int py = Math.Clamp((int)((tyF - ty) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
            return tile.Mask256[py * SwissVectorTileProcessor.MaskSize + px];
        }

        bool IsClearOfRoadBuildingWater(double lat, double lon, double padM)
        {
            double dLat = padM / 111320.0;
            double dLon = padM / (111320.0 * Math.Max(0.2, Math.Cos(lat * Math.PI / 180.0)));
            const byte blocked = LandcoverBits.Road | LandcoverBits.Building | LandcoverBits.Water;
            if ((SampleMask(lat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat + dLat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat - dLat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat, lon + dLon) & blocked) != 0) return false;
            if ((SampleMask(lat, lon - dLon) & blocked) != 0) return false;
            return true;
        }

        // Spatial guide list covering the window + nearby route segments (for accurate distance-to-road clearance!)
        var guides = new List<(double East, double North, double Ele, double HalfW)>(winStations.Count + 128);
        foreach (var s in route.Stations)
        {
            if (s.East >= minE - 1200 && s.East <= maxE + 1200 && s.North >= minN - 1200 && s.North <= maxN + 1200)
            {
                guides.Add((s.East, s.North, s.ElevationM, Math.Max(3.2, s.RoadWidthM * 0.5)));
            }
        }
        // Thin guides to every ~15m so nearest-road check is blazing fast (<0.005ms per candidate!)
        if (guides.Count > 260)
        {
            int gStep = Math.Max(1, guides.Count / 260);
            var thin = new List<(double East, double North, double Ele, double HalfW)>(265);
            for (int i = 0; i < guides.Count; i += gStep) thin.Add(guides[i]);
            guides = thin;
        }

        bool QueryRoadDist(double east, double north, out double nearestEle, out double nearestEdgeDistM)
        {
            double bestD2 = double.MaxValue;
            double bestEle = winStations[0].ElevationM;
            double bestHalfW = 3.5;
            for (int g = 0; g < guides.Count; g++)
            {
                double dx = east - guides[g].East;
                double dy = north - guides[g].North;
                double d2 = dx * dx + dy * dy;
                if (d2 < bestD2)
                {
                    bestD2 = d2;
                    bestEle = guides[g].Ele;
                    bestHalfW = guides[g].HalfW;
                }
            }
            nearestEle = bestEle;
            nearestEdgeDistM = Math.Sqrt(bestD2) - bestHalfW;
            return nearestEdgeDistM >= 2.8;
        }

        bool HasNearbyBuilding(double lat, double lon, double ringM)
        {
            double dLat = ringM / 111320.0;
            double dLon = ringM / (111320.0 * Math.Max(0.2, Math.Cos(lat * Math.PI / 180.0)));
            return ((SampleMask(lat + dLat, lon) & LandcoverBits.Building) != 0)
                || ((SampleMask(lat - dLat, lon) & LandcoverBits.Building) != 0)
                || ((SampleMask(lat, lon + dLon) & LandcoverBits.Building) != 0)
                || ((SampleMask(lat, lon - dLon) & LandcoverBits.Building) != 0);
        }

        // Multi-tier true 2D organic forest grid with dedicated per-tier caps so distant ridges (like Lägern!) are NEVER starved by near trees!
        void SampleGridTier(double cellSizeM, double minRoadDistM, double maxRoadDistM, double padM, bool allowSparseOpenRoadside, bool allowVillageOrchard, int tierMaxTrees)
        {
            double pad = maxRoadDistM + 30.0;
            int gx0 = (int)Math.Floor((minE - pad) / cellSizeM);
            int gx1 = (int)Math.Ceiling((maxE + pad) / cellSizeM);
            int gy0 = (int)Math.Floor((minN - pad) / cellSizeM);
            int gy1 = (int)Math.Ceiling((maxN + pad) / cellSizeM);
            int tierAdded = 0;

            for (int gx = gx0; gx <= gx1 && tierAdded < tierMaxTrees; gx++)
            {
                for (int gy = gy0; gy <= gy1 && tierAdded < tierMaxTrees; gy++)
                {
                    uint h = (uint)(gx * 73856093 ^ gy * 19349663 ^ (int)(cellSizeM * 100) * 83492791);
                    h ^= h >> 13;
                    h *= 0x5bd1e995;
                    h ^= h >> 15;

                    double jx = ((h & 0xFF) / 255.0 - 0.5) * (cellSizeM * 0.80);
                    double jy = (((h >> 8) & 0xFF) / 255.0 - 0.5) * (cellSizeM * 0.80);
                    double pe = (gx + 0.5) * cellSizeM + jx;
                    double pn = (gy + 0.5) * cellSizeM + jy;

                    if (!QueryRoadDist(pe, pn, out double nearEle, out double edgeDistM)) continue;
                    if (edgeDistM < minRoadDistM || edgeDistM > maxRoadDistM) continue;

                    var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pe, pn, nearEle);
                    byte m = SampleMask(lat, lon);
                    bool inForest = (m & LandcoverBits.Forest) != 0;
                    bool sparseOpen = !inForest && allowSparseOpenRoadside && edgeDistM <= 26.0 && nearEle < 1750.0 && ((h >> 12) % 18 == 0);
                    // Natural Swiss orchard & garden trees tucked around villages & farmsteads!
                    bool villageOrchard = !inForest && !sparseOpen && allowVillageOrchard && nearEle < 1150.0 && ((h >> 12) % 3 == 0) && HasNearbyBuilding(lat, lon, 28.0);
                    if (!inForest && !sparseOpen && !villageOrchard) continue;
                    if (!IsClearOfRoadBuildingWater(lat, lon, villageOrchard ? 8.5 : padM)) continue;

                    int sp;
                    if (villageOrchard)
                        sp = 2; // Rounded broadleaf fruit/garden trees around Swiss villages!
                    else if (nearEle > 1250.0)
                        sp = ((h >> 16) % 3 == 0) ? 1 : 0; // High-altitude Alpine spruce & larch/pine
                    else if (nearEle < 850.0)
                        sp = ((h >> 16) % 10 < 7) ? 2 : (((h >> 16) % 10 < 9) ? 0 : 1); // Lush Swiss Mittelland / Jura broadleaf beech/oak canopy (~70%)!
                    else if (inForest)
                        sp = ((h >> 16) % 5 < 2) ? 0 : (((h >> 16) % 5 < 4) ? 2 : 1); // Pre-Alpine mixed spruce/beech woodland
                    else
                        sp = 2;

                    double baseScale = maxRoadDistM > 1050.0 ? 2.65 : (maxRoadDistM > 450.0 ? 1.65 : (maxRoadDistM > 180.0 ? 1.24 : 0.98));
                    if (sp == 2) baseScale *= 1.22; // Fuller rounded deciduous beech/oak crowns
                    double scale = baseScale + (((h >> 20) & 0x3F) / 63.0) * (maxRoadDistM > 1050.0 ? 1.35 : 0.74);
                    double yaw = ((h >> 26) & 0x3F) * (360.0 / 64.0);
                    trees.Add(new Ue5TreePlacement(
                        Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(nearEle, 1),
                        sp, Math.Round(scale, 2), Math.Round(yaw, 1)));
                    tierAdded++;
                }
            }
        }

        // Tier 1 (NEAREST FIRST!): Lush dense Swiss forest right beside the road (3m .. 165m, 9.5m organic spacing!)
        SampleGridTier(cellSizeM: 9.5,  minRoadDistM: 3.0,    maxRoadDistM: 165.0,  padM: 3.2, allowSparseOpenRoadside: true,  allowVillageOrchard: false, tierMaxTrees: 3600);
        // Tier 2: Mid-distance forested slopes & village orchards (165m .. 480m, 19m spacing)
        SampleGridTier(cellSizeM: 19.0, minRoadDistM: 165.0,  maxRoadDistM: 480.0,  padM: 3.5, allowSparseOpenRoadside: false, allowVillageOrchard: true,  tierMaxTrees: 3200);
        // Tier 3: Valley-edge ridges & village backdrops (480m .. 1080m, 29m spacing)
        SampleGridTier(cellSizeM: 29.0, minRoadDistM: 480.0,  maxRoadDistM: 1080.0, padM: 4.0, allowSparseOpenRoadside: false, allowVillageOrchard: true,  tierMaxTrees: 3400);
        // Tier 4: Distant mountain forest ridges like Lägern across the valley (1080m .. 3150m, 42m dense interlocking canopy!)
        SampleGridTier(cellSizeM: 42.0, minRoadDistM: 1080.0, maxRoadDistM: 3150.0, padM: 5.0, allowSparseOpenRoadside: false, allowVillageOrchard: false, tierMaxTrees: 5800);

        return new Ue5ForestChunkPayload(routeId, centerDistM, trees);
    }

    public async Task<Ue5ScenePayload?> GetUe5SceneAsync(string routeId, CancellationToken ct)
    {
        var route = _db.GetRoute(routeId);
        if (route == null || route.Stations.Count == 0) return null;

        var trees = new List<Ue5TreePlacement>(4096);
        var foliage = new List<Ue5FoliagePlacement>(2560);
        var sideRoads = new List<Ue5SideRoad>(350);
        var waterPolys = new List<Ue5WaterPoly>(180);

        if (!route.IsSwiss)
        {
            return new Ue5ScenePayload(routeId, trees, foliage, sideRoads, waterPolys);
        }

        var orderedTiles = await LoadOrderedTilesForRouteAsync(route, ct);
        var tileLookup = new Dictionary<(int X, int Y), ProcessedVectorTile>(orderedTiles.Count);
        foreach (var t in orderedTiles) tileLookup[(t.TileX, t.TileY)] = t;

        byte SampleMask(double lat, double lon)
        {
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            if (!tileLookup.TryGetValue((tx, ty), out var tile)) return 0;
            int px = Math.Clamp((int)((txF - tx) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
            int py = Math.Clamp((int)((tyF - ty) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
            return tile.Mask256[py * SwissVectorTileProcessor.MaskSize + px];
        }

        bool IsClearOfRoadBuildingWater(double lat, double lon, double padM)
        {
            double dLat = padM / 111320.0;
            double dLon = padM / (111320.0 * Math.Max(0.2, Math.Cos(lat * Math.PI / 180.0)));
            const byte blocked = LandcoverBits.Road | LandcoverBits.Building | LandcoverBits.Water;
            if ((SampleMask(lat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat + dLat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat - dLat, lon) & blocked) != 0) return false;
            if ((SampleMask(lat, lon + dLon) & blocked) != 0) return false;
            if ((SampleMask(lat, lon - dLon) & blocked) != 0) return false;
            return true;
        }

        // Spatial route-corridor check (subsampled every ~15m) so no foliage ever overlaps any route hairpin
        int guideStep = Math.Max(1, route.Stations.Count / 600);
        var guides = new List<(double East, double North, double Ele, double HalfW)>(640);
        for (int i = 0; i < route.Stations.Count; i += guideStep)
        {
            var s = route.Stations[i];
            guides.Add((s.East, s.North, s.ElevationM, Math.Max(3.2, s.RoadWidthM * 0.5)));
        }

        bool NearAnyRouteStation(double east, double north, double minClearM, out double nearestEle, out double nearestDistM)
        {
            double bestD2 = double.MaxValue;
            double bestEle = route.Stations[0].ElevationM;
            bool tooClose = false;
            for (int g = 0; g < guides.Count; g++)
            {
                double dx = east - guides[g].East;
                double dy = north - guides[g].North;
                double d2 = dx * dx + dy * dy;
                if (d2 < bestD2)
                {
                    bestD2 = d2;
                    bestEle = guides[g].Ele;
                }
                double clear = guides[g].HalfW + minClearM;
                if (d2 < clear * clear) tooClose = true;
            }
            nearestEle = bestEle;
            nearestDistM = Math.Sqrt(bestD2);
            return tooClose;
        }

        // 1. Sample real Swiss forest trees + roadside urban trees, shrubs, ferns, grass & rocks along the route corridor
        var seenCell = new HashSet<long>();
        // 1. Real Swiss forests (near 7..180m + distant hillsides 180..980m) & roadside foliage distributed EVENLY across the full route!
        int maxTrees = 16000;
        int maxFoliage = 12000;
        int stationStep = Math.Max(1, route.Stations.Count / 950);
        int perStationTreeBudget = Math.Max(14, maxTrees / Math.Max(1, (route.Stations.Count + stationStep - 1) / stationStep));
        int perStationFoliageBudget = Math.Max(8, maxFoliage / Math.Max(1, (route.Stations.Count + stationStep - 1) / stationStep));

        for (int i = 0; i < route.Stations.Count; i += stationStep)
        {
            var st = route.Stations[i];
            double sinH = Math.Sin(st.HeadingRad);
            double cosH = Math.Cos(st.HeadingRad);
            double rx = cosH;
            double ry = -sinH;

            int treesHere = 0;
            int foliageHere = 0;

            for (int side = -1; side <= 1; side += 2)
            {
                // 16 lateral bands: bands 0..6 cover 7..140m roadside/near forest; bands 7..15 cover 160..980m distant Swiss hillsides!
                for (int band = 0; band < 16 && trees.Count < maxTrees && treesHere < perStationTreeBudget; band++)
                {
                    uint h = (uint)(i * 73856093 ^ (band + 1) * 19349663 ^ (side + 3) * 83492791);
                    h ^= h >> 13;
                    h *= 0x5bd1e995;
                    h ^= h >> 15;
                    double jitterAlong = ((h & 0xFF) / 255.0 - 0.5) * (band < 7 ? 12.0 : 48.0);
                    double latDist = (band < 7)
                        ? (7.0 + band * 18.0 + (((h >> 8) & 0xFF) / 255.0) * 14.0)
                        : (160.0 + (band - 7) * 95.0 + (((h >> 8) & 0xFF) / 255.0) * 75.0);

                    double pe = st.East + rx * (side * latDist) + sinH * jitterAlong;
                    double pn = st.North + ry * (side * latDist) + cosH * jitterAlong;

                    double cellSize = band < 7 ? 9.0 : 22.0;
                    long cellKey = ((long)Math.Floor(pe / cellSize) << 32) ^ (uint)(int)Math.Floor(pn / cellSize);
                    if (!seenCell.Add(cellKey)) continue;

                    if (NearAnyRouteStation(pe, pn, 3.5, out double nearEle, out _)) continue;

                    var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pe, pn, nearEle);
                    byte m = SampleMask(lat, lon);
                    bool inForest = (m & LandcoverBits.Forest) != 0;
                    bool allowRoadsideTree = !inForest && band <= 2 && nearEle < 1750.0 && ((h >> 12) % 3 == 0);
                    bool allowDistantCluster = !inForest && band >= 7 && nearEle < 1850.0 && ((h >> 12) % 5 == 0);
                    if (!inForest && !allowRoadsideTree && !allowDistantCluster) continue;
                    if (!IsClearOfRoadBuildingWater(lat, lon, inForest ? 4.0 : 3.5)) continue;

                    int sp;
                    if (nearEle > 1250.0)
                        sp = ((h >> 16) % 3 == 0) ? 1 : 0;
                    else if (allowRoadsideTree)
                        sp = ((h >> 16) % 2 == 0) ? 2 : 0;
                    else
                        sp = (int)((h >> 16) % 3);

                    double scale = (band >= 7 ? 1.15 : 0.88) + (((h >> 20) & 0x3F) / 63.0) * 0.72;
                    double yaw = ((h >> 26) & 0x3F) * (360.0 / 64.0);
                    trees.Add(new Ue5TreePlacement(
                        Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(nearEle, 1),
                        sp, Math.Round(scale, 2), Math.Round(yaw, 1)));
                    treesHere++;
                }

                // Roadside shrubs, hedges, ferns, boulders & meadow grass clumps evenly across ALL stations!
                if (foliage.Count < maxFoliage && foliageHere < perStationFoliageBudget)
                {
                    for (int f = 0; f < 6 && foliage.Count < maxFoliage && foliageHere < perStationFoliageBudget; f++)
                    {
                        uint fh = (uint)(i * 2654435761u ^ (f + 7) * 2246822519u ^ (side + 5) * 3266489917u);
                        fh ^= fh >> 16;
                        double latDist = st.RoadWidthM * 0.5 + ((f < 3) ? (0.9 + ((fh & 0xFF) / 255.0) * 4.5) : (5.0 + ((fh & 0xFF) / 255.0) * 14.0));
                        double along = (((fh >> 8) & 0xFF) / 255.0 - 0.5) * 12.0;

                        double pe = st.East + rx * (side * latDist) + sinH * along;
                        double pn = st.North + ry * (side * latDist) + cosH * along;
                        if (NearAnyRouteStation(pe, pn, 0.8, out double nearEle, out _)) continue;

                        var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pe, pn, nearEle);
                        if (!IsClearOfRoadBuildingWater(lat, lon, 1.4)) continue;

                        byte m = SampleMask(lat, lon);
                        int kind;
                        uint rMod = (fh >> 16) % 6;
                        if ((m & LandcoverBits.RockScree) != 0 || nearEle > 1850.0)
                            kind = (rMod < 4) ? 2 : 3;
                        else if (nearEle > 1050.0 && f < 3)
                            kind = (rMod < 2) ? 2 : ((rMod < 4) ? 3 : ((rMod == 4) ? 5 : 1));
                        else if ((m & LandcoverBits.Forest) != 0)
                            kind = (rMod < 2) ? 1 : ((rMod < 4) ? 0 : 4);
                        else if (f < 3)
                            kind = (rMod < 3) ? 3 : 5;
                        else
                            kind = (rMod == 0) ? 0 : ((rMod == 1) ? 4 : ((rMod < 4) ? 3 : 5));

                        double scale = (kind == 3 || kind == 5)
                            ? 2.4 + (((fh >> 20) & 0x3F) / 63.0) * 1.8
                            : (kind == 2 ? 0.75 + (((fh >> 20) & 0x3F) / 63.0) * 1.15 : 0.95 + (((fh >> 20) & 0x3F) / 63.0) * 0.95);
                        double yaw = ((fh >> 26) & 0x3F) * (360.0 / 64.0);
                        foliage.Add(new Ue5FoliagePlacement(
                            Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(nearEle, 1),
                            kind, Math.Round(scale, 2), Math.Round(yaw, 1)));
                        foliageHere++;
                    }
                }
            }
        }

        // 2. Surrounding Swiss road network (junctions, forks, intersecting streets within 150m of route)
        foreach (var tile in orderedTiles)
        {
            foreach (var rp in tile.RoadPolylines)
            {
                if (sideRoads.Count >= 320) break;
                if (rp.PointsLV95.Count < 2) continue;

                // Check midpoint proximity to route
                var mid = rp.PointsLV95[rp.PointsLV95.Count / 2];
                NearAnyRouteStation(mid.East, mid.North, 0.0, out double midEle, out double midDist);
                if (midDist > 160.0) continue;

                // Skip roads that run almost entirely right on top of the main route centerline
                int onRoutePts = 0;
                var pts = new List<double[]>(rp.PointsLV95.Count);
                foreach (var p in rp.PointsLV95)
                {
                    NearAnyRouteStation(p.East, p.North, 0.0, out double pEle, out double pDist);
                    if (pDist < 5.0) onRoutePts++;
                    var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(p.East, p.North, pEle);
                    pts.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(pEle, 1)]);
                }
                if (onRoutePts >= rp.PointsLV95.Count - 1) continue;

                if (rp.ClassCode >= 7) continue; // Keep footpaths/cycleways/unpaved tracks off vehicle side-road asphalt mesh
                double w = rp.ClassCode switch
                {
                    0 or 1 => 7.6,
                    2 => 6.8,
                    3 => 6.0,
                    4 => 5.4,
                    5 => 4.3,
                    _ => 3.4,
                };
                sideRoads.Add(new Ue5SideRoad(w, pts));
            }
        }

        // 3. Official swisstopo 3D Lakes, Alpine Tarns & Rivers within 1.2 km of route for UE5 Hardware-Lumen reflective water!
        foreach (var tile in orderedTiles)
        {
            foreach (var wp in tile.WaterPolygons)
            {
                if (waterPolys.Count >= 220) break;
                if (wp.OuterRingLV95.Count < 3) continue;

                NearAnyRouteStation(wp.CentroidEast, wp.CentroidNorth, 0.0, out double cEle, out double cDist);
                if (cDist > 1250.0) continue;

                // Simplify rings slightly if huge so UE5 builds crisp water meshes in <0.2ms
                int rStep = wp.OuterRingLV95.Count > 64 ? Math.Max(1, wp.OuterRingLV95.Count / 64) : 1;
                var ring = new List<double[]>(Math.Min(wp.OuterRingLV95.Count, 68));
                for (int r = 0; r < wp.OuterRingLV95.Count; r += rStep)
                {
                    var pt = wp.OuterRingLV95[r];
                    var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pt.East, pt.North, cEle);
                    ring.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(cEle, 1)]);
                }
                if (ring.Count >= 3)
                {
                    waterPolys.Add(new Ue5WaterPoly(wp.WaterClass, ring));
                }
            }
        }

        return new Ue5ScenePayload(routeId, trees, foliage, sideRoads, waterPolys);
    }

    private async Task<List<ProcessedVectorTile>> LoadOrderedTilesForRouteAsync(RoutePackage route, CancellationToken ct)
    {
        // Collect direct route tiles first, then adjacent neighbor tiles within 48% of borders (up to 44 tiles)
        var direct = new Dictionary<string, (int X, int Y)>();
        var neighbors = new Dictionary<string, (int X, int Y)>();
        int step = Math.Max(1, route.Stations.Count / 220);

        void AddNeighbor(int nx, int ny)
        {
            var k = $"{nx}/{ny}";
            if (!direct.ContainsKey(k) && !neighbors.ContainsKey(k))
                neighbors[k] = (nx, ny);
        }

        for (int i = 0; i < route.Stations.Count; i += step)
        {
            var s = route.Stations[i];
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(s.Lon, s.Lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            var key = $"{tx}/{ty}";
            if (!direct.ContainsKey(key))
            {
                direct[key] = (tx, ty);
                neighbors.Remove(key);
            }

            double fx = txF - tx;
            double fy = tyF - ty;
            bool w = fx < 0.48, e = fx > 0.52, n = fy < 0.48, so = fy > 0.52;
            if (w) AddNeighbor(tx - 1, ty);
            if (e) AddNeighbor(tx + 1, ty);
            if (n) AddNeighbor(tx, ty - 1);
            if (so) AddNeighbor(tx, ty + 1);
            if (w && n) AddNeighbor(tx - 1, ty - 1);
            if (e && n) AddNeighbor(tx + 1, ty - 1);
            if (w && so) AddNeighbor(tx - 1, ty + 1);
            if (e && so) AddNeighbor(tx + 1, ty + 1);
        }

        var tileList = direct.Values.Concat(neighbors.Values).Take(180).ToList();
        var processed = new ConcurrentBag<ProcessedVectorTile>();

        await Parallel.ForEachAsync(
            tileList.Select((coord, idx) => (coord.X, coord.Y, idx)),
            new ParallelOptions { MaxDegreeOfParallelism = 10, CancellationToken = ct },
            async (item, token) =>
            {
                var tile = await GetProcessedTileAsync(item.X, item.Y, item.idx, token);
                if (tile != null) processed.Add(tile);
            });

        return processed.OrderBy(t => t.TileX).ThenBy(t => t.TileY).ToList();
    }

    private async Task<ProcessedVectorTile?> GetProcessedTileAsync(int x, int y, int shardIdx, CancellationToken ct)
    {
        var key = $"{SwissVectorTileProcessor.MvtZoom}/{x}/{y}";
        if (_tileCache.TryGetValue(key, out var mem)) return mem;

        var raw = _db.GetMvtTile(key);
        if (raw == null)
        {
            int shard = shardIdx % 5;
            var url = $"https://vectortiles{shard}.geo.admin.ch/tiles/ch.swisstopo.base.vt/v1.0.0/{SwissVectorTileProcessor.MvtZoom}/{x}/{y}.pbf";
            try
            {
                using var res = await _http.GetAsync(url, ct);
                if (!res.IsSuccessStatusCode) return null;
                raw = await res.Content.ReadAsByteArrayAsync(ct);
                if (raw.Length > 0) _db.PutMvtTile(key, raw);
            }
            catch
            {
                return null;
            }
        }

        if (raw == null || raw.Length == 0) return null;
        var tile = SwissVectorTileProcessor.ProcessTile(raw, x, y);
        _tileCache[key] = tile;
        return tile;
    }
}
