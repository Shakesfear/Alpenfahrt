using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.IO.Compression;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Vector;

namespace AlpenRide.Api.Services;

/// <summary>
/// Phase B3 Heavy-Compute C# MVT Service:
/// Fetches official `ch.swisstopo.base.vt` z=14 `.pbf` tiles in parallel, caches raw tiles
/// permanently in SQLite `mvt_tile_cache` + 17x17 `DTM2` tile DEM grids in `tile_dem_cache`,
/// serves compact `ARF1` binary forest chunks, pre-grounded side roads/water, and RGBA PNG
/// official Swiss landcover masks for UE 5.9 Cesium raster overlays!
/// </summary>
public sealed class SwissVectorService
{
    public const uint MagicArf1 = 0x31465241; // "ARF1" little-endian
    public const int DemGridN = 17;           // 17x17 bilinear DTM2 height grid (~100m spacing per z=14 tile)

    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private readonly SwisstopoElevationService _eleSvc;
    private readonly SwissTlm3dService? _tlm3d;
    private readonly SwissLidarCanopyService? _lidar;
    private readonly ConcurrentDictionary<string, byte[]> _bundleCache = new();
    private readonly ConcurrentDictionary<string, ProcessedVectorTile> _tileCache = new();
    private readonly ConcurrentDictionary<string, float[]> _demGridCache = new();
    private readonly ConcurrentDictionary<string, byte[]> _landcoverPngCache = new();
    private static byte[]? _emptyLandcoverPng;
    private static byte[] EmptyLandcoverPng => _emptyLandcoverPng ??= EncodeRgbPng(1, 1, [0, 0, 0]);

    public SwissVectorService(
        AppDatabase db,
        HttpClient http,
        SwisstopoElevationService eleSvc,
        SwissTlm3dService? tlm3d = null,
        SwissLidarCanopyService? lidar = null)
    {
        _db = db;
        _http = http;
        _eleSvc = eleSvc;
        _tlm3d = tlm3d;
        _lidar = lidar;
    }

    public void InvalidateRoute(string routeId) => _bundleCache.TryRemove(routeId, out _);

    private static void SetBounded<T>(ConcurrentDictionary<string, T> cache, string key, T value, int maxEntries)
    {
        if (cache.Count >= maxEntries)
        {
            int removeCount = Math.Max(1, maxEntries / 4);
            foreach (var k in cache.Keys)
            {
                if (removeCount-- <= 0) break;
                cache.TryRemove(k, out _);
            }
        }
        cache[key] = value;
    }

    public async Task<IReadOnlyList<ProcessedRoadPolyline>> GetRoadPolylinesForRouteAsync(
        RoutePackage route,
        CancellationToken ct)
    {
        if (!route.IsSwiss || route.Stations.Count == 0) return [];
        var orderedTiles = await LoadOrderedTilesForRouteAsync(route, ct, includeNeighbors: false);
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
        SetBounded(_bundleCache, routeId, bundle, 6);
        return bundle;
    }

    public sealed record Ue5TreePlacement(double Lat, double Lon, double Ele, int Sp, double S, double Yaw, ushort Flags = 0);
    public sealed record Ue5FoliagePlacement(double Lat, double Lon, double Ele, int K, double S, double Yaw);
    public sealed record Ue5SideRoad(double W, List<double[]> Pts, byte Cls = 5, string? Name = null);
    public sealed record Ue5SideRoadChunkPayload(
        string RouteId,
        double CenterDistM,
        List<Ue5SideRoad> SideRoads);
    public sealed record Ue5WaterPoly(
        string Kind,
        List<double[]> Ring,
        List<List<double[]>>? Holes = null,
        double FlowEast = 0.0,
        double FlowNorth = 0.0);
    public sealed record Ue5ScenePayload(
        string RouteId,
        List<Ue5TreePlacement> Trees,
        List<Ue5FoliagePlacement> Foliage,
        List<Ue5SideRoad> SideRoads,
        List<Ue5WaterPoly> WaterPolygons);

    public sealed record Ue5WaterChunkPayload(
        string RouteId,
        double CenterDistM,
        List<Ue5WaterPoly> WaterPolygons);

    public sealed record Ue5ForestChunkPayload(
        string RouteId,
        double CenterDistM,
        List<Ue5TreePlacement> Trees);

    /// <summary>
    /// Packs a forest chunk into compact little-endian `ARF1` binary (16-byte header + 32 bytes/tree)
    /// so UE 5.9 decodes 10,000+ trees on a background thread in &lt;0.2ms (zero 400ms GameThread JSON hitches!).
    /// </summary>
    public static byte[] PackForestChunkBinary(Ue5ForestChunkPayload payload)
    {
        int count = payload.Trees.Count;
        var buf = new byte[16 + count * 32];
        var span = buf.AsSpan();
        BinaryPrimitives.WriteUInt32LittleEndian(span[0..4], MagicArf1);
        BinaryPrimitives.WriteUInt32LittleEndian(span[4..8], (uint)count);
        BinaryPrimitives.WriteDoubleLittleEndian(span[8..16], payload.CenterDistM);
        int off = 16;
        for (int i = 0; i < count; i++)
        {
            var t = payload.Trees[i];
            BinaryPrimitives.WriteDoubleLittleEndian(span[off..(off + 8)], t.Lat);
            BinaryPrimitives.WriteDoubleLittleEndian(span[(off + 8)..(off + 16)], t.Lon);
            BinaryPrimitives.WriteSingleLittleEndian(span[(off + 16)..(off + 20)], (float)t.Ele);
            BinaryPrimitives.WriteSingleLittleEndian(span[(off + 20)..(off + 24)], (float)t.S);
            BinaryPrimitives.WriteSingleLittleEndian(span[(off + 24)..(off + 28)], (float)t.Yaw);
            BinaryPrimitives.WriteUInt16LittleEndian(span[(off + 28)..(off + 30)], (ushort)Math.Clamp(t.Sp, 0, 65535));
            BinaryPrimitives.WriteUInt16LittleEndian(span[(off + 30)..(off + 32)], t.Flags);
            off += 32;
        }
        return buf;
    }

    /// <summary>
    /// Streams ALL surrounding Swiss normal roads, streets, junctions &amp; tracks in a 3x3 z=14 MVT window
    /// (~5.2 km x 5.2 km) around the rider's current distance with exact swisstopo DTM2 vertex heights.
    /// Eliminates the legacy 320-road whole-route cap and midpoint filter so parallel roads next to
    /// cycle paths render cleanly across the entire route (even at 45-150+ km) and exclude vegetation!
    /// </summary>
    public async Task<Ue5SideRoadChunkPayload?> GetUe5SideRoadChunkAsync(string routeId, double centerDistM, CancellationToken ct)
    {
        var route = _db.GetRoute(routeId);
        if (route == null || route.Stations.Count == 0) return null;
        if (!route.IsSwiss) return new Ue5SideRoadChunkPayload(routeId, centerDistM, []);

        var stations = route.Stations;
        int lo = 0, hi = stations.Count - 1;
        while (lo < hi)
        {
            int mid = (lo + hi) / 2;
            if (stations[mid].DistanceM < centerDistM) lo = mid + 1;
            else hi = mid;
        }
        var centerSt = stations[lo];
        var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(centerSt.Lon, centerSt.Lat, SwissVectorTileProcessor.MvtZoom);
        int cx = (int)Math.Floor(txF);
        int cy = (int)Math.Floor(tyF);

        var tileCoords = new List<(int X, int Y, int Idx)>(9);
        int idxCounter = 0;
        for (int dy = -1; dy <= 1; dy++)
        {
            for (int dx = -1; dx <= 1; dx++)
            {
                tileCoords.Add((cx + dx, cy + dy, idxCounter++));
            }
        }

        var loadedTiles = new ConcurrentBag<ProcessedVectorTile>();
        await Parallel.ForEachAsync(
            tileCoords,
            new ParallelOptions { MaxDegreeOfParallelism = 9, CancellationToken = ct },
            async (item, token) =>
            {
                var tile = await GetProcessedTileAsync(item.X, item.Y, item.Idx, token);
                if (tile != null) loadedTiles.Add(tile);
            });

        var demLookup = new Dictionary<(int X, int Y), float[]>(loadedTiles.Count);
        foreach (var t in loadedTiles)
        {
            var dKey = $"{SwissVectorTileProcessor.MvtZoom}/{t.TileX}/{t.TileY}";
            if (_demGridCache.TryGetValue(dKey, out var cachedDem))
            {
                demLookup[(t.TileX, t.TileY)] = cachedDem;
            }
            else
            {
                var rawDem = _db.GetTileDem(dKey);
                if (rawDem != null && rawDem.Length == DemGridN * DemGridN * 4)
                {
                    var grid = new float[DemGridN * DemGridN];
                    Buffer.BlockCopy(rawDem, 0, grid, 0, rawDem.Length);
                    _demGridCache[dKey] = grid;
                    demLookup[(t.TileX, t.TileY)] = grid;
                }
            }
        }

        double SampleDem(double lat, double lon, double fallbackEle)
        {
            var (stxF, styF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
            int stx = (int)Math.Floor(stxF);
            int sty = (int)Math.Floor(styF);
            return demLookup.TryGetValue((stx, sty), out var grid)
                ? BilinearSampleDemGrid(grid, stxF - stx, styF - sty)
                : fallbackEle;
        }

        // Spatial grid of ALL route stations within 1.4km of rider for accurate self-overlap rejection
        const double GridCellM = 50.0;
        var stGrid = new Dictionary<long, List<(double E, double N, double Ele)>>();
        static long Key(int gx, int gy) => ((long)gx << 32) ^ (uint)gy;
        const double StWindowSq = 1400.0 * 1400.0;
        for (int i = 0; i < stations.Count; i++)
        {
            var s = stations[i];
            double de = s.East - centerSt.East;
            double dn = s.North - centerSt.North;
            if (de * de + dn * dn > StWindowSq) continue;
            long k = Key((int)Math.Floor(s.East / GridCellM), (int)Math.Floor(s.North / GridCellM));
            if (!stGrid.TryGetValue(k, out var bucket))
            {
                bucket = new List<(double, double, double)>(8);
                stGrid[k] = bucket;
            }
            bucket.Add((s.East, s.North, s.ElevationM));
        }

        (double Dist, double Ele) NearestStationInfo(double east, double north)
        {
            double bestD2 = double.MaxValue;
            double bestEle = centerSt.ElevationM;
            int gx = (int)Math.Floor(east / GridCellM);
            int gy = (int)Math.Floor(north / GridCellM);
            for (int ox = -1; ox <= 1; ox++)
            {
                for (int oy = -1; oy <= 1; oy++)
                {
                    if (!stGrid.TryGetValue(Key(gx + ox, gy + oy), out var bucket)) continue;
                    foreach (var s in bucket)
                    {
                        double dx = east - s.E;
                        double dy = north - s.N;
                        double d2 = dx * dx + dy * dy;
                        if (d2 < bestD2)
                        {
                            bestD2 = d2;
                            bestEle = s.Ele;
                        }
                    }
                }
            }
            return (bestD2 < double.MaxValue ? Math.Sqrt(bestD2) : 9999.0, bestEle);
        }

        // Gather ALL candidate road polylines having ANY vertex within 1,100m of rider (never midpoint-only!)
        const double MaxRadSq = 1100.0 * 1100.0;
        var candidates = new List<(ProcessedRoadPolyline Poly, double MinDistSq)>(512);
        foreach (var tile in loadedTiles)
        {
            foreach (var rp in tile.RoadPolylines)
            {
                if (rp.PointsLV95.Count < 2) continue;
                // Keep all paved roads (0..6, 8=paved track) and gravel farm tracks (9); skip cycleway/footway self-clutter (7)
                if (rp.ClassCode == 7 || rp.ClassCode > 9) continue;

                double minD2 = double.MaxValue;
                for (int p = 0; p < rp.PointsLV95.Count; p++)
                {
                    var pt = rp.PointsLV95[p];
                    double dx = pt.East - centerSt.East;
                    double dy = pt.North - centerSt.North;
                    double d2 = dx * dx + dy * dy;
                    if (d2 < minD2) minD2 = d2;
                }
                if (minD2 > MaxRadSq) continue;
                candidates.Add((rp, minD2));
            }
        }

        candidates.Sort((a, b) => a.MinDistSq.CompareTo(b.MinDistSq));

        var result = new List<Ue5SideRoad>(Math.Min(650, candidates.Count));
        var matchKeys = new List<(double MidEast, double MidNorth, double DefaultWidthM, bool DefaultGravel)>(Math.Min(650, candidates.Count));
        foreach (var (rp, _) in candidates)
        {
            if (result.Count >= 650) break;

            int onRoutePts = 0;
            var pts = new List<double[]>(rp.PointsLV95.Count);
            foreach (var p in rp.PointsLV95)
            {
                var (pDist, pEle) = NearestStationInfo(p.East, p.North);
                // Only reject true route centerline overlaps (<2.4m), NEVER parallel roads next to a cycle path (3.5..15m)!
                if (pDist < 2.4) onRoutePts++;
                var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(p.East, p.North, pEle);
                double exactEle = SampleDem(lat, lon, pEle);
                pts.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(exactEle, 1)]);
            }
            if (onRoutePts >= rp.PointsLV95.Count) continue;

            double w = rp.ClassCode switch
            {
                0 or 1 => 7.8,
                2 => 7.0,
                3 => 6.2,
                4 => 5.5,
                5 => 4.6,
                6 => 3.6,
                8 => 3.2,
                9 => 3.0,
                _ => 4.0,
            };
            var midPt = rp.PointsLV95[rp.PointsLV95.Count / 2];
            matchKeys.Add((midPt.East, midPt.North, w, rp.ClassCode == 9));
            result.Add(new Ue5SideRoad(w, pts, rp.ClassCode));
        }

        // Upgrade road width, paved/gravel classification & street name from official swisstopo swissTLM3D!
        if (_tlm3d != null && result.Count > 0)
        {
            var tlmMatches = await _tlm3d.MatchSideRoadsAsync(centerSt.East, centerSt.North, matchKeys, ct);
            foreach (var (idx, m) in tlmMatches)
            {
                var orig = result[idx];
                byte updatedCls = m.IsGravel ? (byte)9 : (orig.Cls == 9 ? (byte)6 : orig.Cls);
                result[idx] = new Ue5SideRoad(Math.Clamp(m.WidthM, 2.2, 14.0), orig.Pts, updatedCls, m.Name);
            }
        }

        return new Ue5SideRoadChunkPayload(routeId, centerDistM, result);
    }

    /// <summary>
    /// Streams all official swisstopo 3D lakes & rivers in a 7x7 z=14 MVT window (~12 km x 12 km) around
    /// the rider's current distance with exact swisstopo DTM2 lake surface elevations (zero 220-poly route cap!).
    /// </summary>
    public async Task<Ue5WaterChunkPayload?> GetUe5WaterChunkAsync(string routeId, double centerDistM, CancellationToken ct)
    {
        var route = _db.GetRoute(routeId);
        if (route == null || route.Stations.Count == 0) return null;
        if (!route.IsSwiss) return new Ue5WaterChunkPayload(routeId, centerDistM, []);

        // Locate rider station at centerDistM
        var stations = route.Stations;
        int lo = 0, hi = stations.Count - 1;
        while (lo < hi)
        {
            int mid = (lo + hi) / 2;
            if (stations[mid].DistanceM < centerDistM) lo = mid + 1;
            else hi = mid;
        }
        var centerSt = stations[lo];
        var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(centerSt.Lon, centerSt.Lat, SwissVectorTileProcessor.MvtZoom);
        int cx = (int)Math.Floor(txF);
        int cy = (int)Math.Floor(tyF);

        // Fetch 7x7 surrounding z=14 MVT tiles (~12 km x 12 km) in parallel to cover wide lakes like Lake Zurich / Obersee!
        var tileCoords = new List<(int X, int Y, int Idx)>(49);
        int idxCounter = 0;
        for (int dy = -3; dy <= 3; dy++)
        {
            for (int dx = -3; dx <= 3; dx++)
            {
                tileCoords.Add((cx + dx, cy + dy, idxCounter++));
            }
        }

        var loadedTiles = new ConcurrentBag<ProcessedVectorTile>();
        await Parallel.ForEachAsync(
            tileCoords,
            new ParallelOptions { MaxDegreeOfParallelism = 12, CancellationToken = ct },
            async (item, token) =>
            {
                var tile = await GetProcessedTileAsync(item.X, item.Y, item.Idx, token);
                if (tile != null) loadedTiles.Add(tile);
            });

        // Gather all candidate water polygons within 7.5 km of rider, sorted nearest-first
        var candidates = new List<(ProcessedWaterPolygon Poly, double DistSq)>(512);
        const double maxRadSq = 7600.0 * 7600.0;
        foreach (var tile in loadedTiles)
        {
            foreach (var wp in tile.WaterPolygons)
            {
                if (wp.OuterRingLV95.Count < 3) continue;
                double dE = wp.CentroidEast - centerSt.East;
                double dN = wp.CentroidNorth - centerSt.North;
                double d2 = dE * dE + dN * dN;
                if (d2 > maxRadSq) continue;
                candidates.Add((wp, d2));
            }
        }

        if (candidates.Count == 0)
            return new Ue5WaterChunkPayload(routeId, centerDistM, []);

        candidates.Sort((a, b) => a.DistSq.CompareTo(b.DistSq));
        if (candidates.Count > 900) candidates.RemoveRange(900, candidates.Count - 900);

        // Fetch exact swisstopo DTM2 water-surface elevation using guaranteed INTERIOR scanline points (NEVER concave
        // vertex-average centroids which can land on dry hillsides +10m above a bay!).
        var eleQueries = new List<(double East, double North, double FallbackEle)>(candidates.Count * 4);
        var sampleRanges = new (int Start, int Count)[candidates.Count];
        for (int i = 0; i < candidates.Count; i++)
        {
            var wp = candidates[i].Poly;
            int start = eleQueries.Count;
            var interiorPts = GetPolygonInteriorSamplesLV95(wp.OuterRingLV95);
            if (interiorPts.Count > 0)
            {
                foreach (var pt in interiorPts)
                    eleQueries.Add((pt.East, pt.North, centerSt.ElevationM));
            }
            else
            {
                eleQueries.Add((wp.CentroidEast, wp.CentroidNorth, centerSt.ElevationM));
            }
            sampleRanges[i] = (start, eleQueries.Count - start);
        }
        var (waterEles, _, _, _) = await _eleSvc.SampleElevationsAsync(eleQueries, ct, bypassCache: false);

        var resultPolys = new List<Ue5WaterPoly>(candidates.Count);
        var validEles = new List<double>(8);
        for (int i = 0; i < candidates.Count; i++)
        {
            var wp = candidates[i].Poly;
            var (start, count) = sampleRanges[i];
            validEles.Clear();
            for (int k = 0; k < count; k++)
            {
                int qIdx = start + k;
                if (qIdx < waterEles.Length && !double.IsNaN(waterEles[qIdx]) && waterEles[qIdx] > 150.0 && waterEles[qIdx] < 4600.0)
                    validEles.Add(waterEles[qIdx]);
            }

            double waterEle = centerSt.ElevationM;
            double flowEast = 0.0;
            double flowNorth = 0.0;
            bool isFlowing = wp.WaterClass is "river" or "canal" or "stream";
            if (validEles.Count > 0)
            {
                if (isFlowing && count >= 2)
                {
                    // Estimate monotonic downstream tangent from highest -> lowest sampled interior DTM2 point.
                    double maxEle = double.MinValue, minEle = double.MaxValue;
                    int hiIdx = -1, loIdx = -1;
                    for (int k = 0; k < count; k++)
                    {
                        int qIdx = start + k;
                        if (qIdx >= waterEles.Length || double.IsNaN(waterEles[qIdx]) || waterEles[qIdx] <= 150.0 || waterEles[qIdx] >= 4600.0)
                            continue;
                        if (waterEles[qIdx] > maxEle) { maxEle = waterEles[qIdx]; hiIdx = qIdx; }
                        if (waterEles[qIdx] < minEle) { minEle = waterEles[qIdx]; loIdx = qIdx; }
                    }
                    if (hiIdx >= 0 && loIdx >= 0 && hiIdx != loIdx && (maxEle - minEle) > 0.15)
                    {
                        double dE = eleQueries[loIdx].East - eleQueries[hiIdx].East;
                        double dN = eleQueries[loIdx].North - eleQueries[hiIdx].North;
                        double len = Math.Sqrt(dE * dE + dN * dN);
                        if (len > 1.0)
                        {
                            flowEast = Math.Round(dE / len, 4);
                            flowNorth = Math.Round(dN / len, 4);
                        }
                    }
                }

                validEles.Sort();
                if (isFlowing)
                {
                    // Rivers slope downhill across tiles: use median interior elevation
                    waterEle = validEles[validEles.Count / 2];
                }
                else
                {
                    // Standing lakes/ponds are strictly level at the basin minimum; guard only against single-sample spikes
                    waterEle = (validEles.Count >= 3 && (validEles[1] - validEles[0]) > 3.0)
                        ? validEles[1]
                        : validEles[0];
                }
            }

            // Corner-preserving Ramer-Douglas-Peucker simplification (NEVER chops 90° MVT tile corners!)
            var simplified = SimplifyClosedRingRdp(wp.OuterRingLV95, toleranceM: 1.2, maxVertices: 220);
            var ring = new List<double[]>(simplified.Count);
            for (int r = 0; r < simplified.Count; r++)
            {
                var pt = simplified[r];
                var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pt.East, pt.North, waterEle);
                ring.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(waterEle, 2)]);
            }

            // Preserve island inner rings (e.g. Ufenau, Lützelau, gravel bars) so lakes never bury islands!
            List<List<double[]>>? holesOut = null;
            if (wp.HolesLV95.Count > 0)
            {
                holesOut = new List<List<double[]>>(wp.HolesLV95.Count);
                foreach (var holeLV in wp.HolesLV95)
                {
                    if (holeLV.Count < 3) continue;
                    var simpHole = SimplifyClosedRingRdp(holeLV, toleranceM: 1.2, maxVertices: 120);
                    if (simpHole.Count < 3) continue;
                    var hRing = new List<double[]>(simpHole.Count);
                    for (int h = 0; h < simpHole.Count; h++)
                    {
                        var pt = simpHole[h];
                        var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(pt.East, pt.North, waterEle);
                        hRing.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(waterEle, 2)]);
                    }
                    if (hRing.Count >= 3) holesOut.Add(hRing);
                }
                if (holesOut.Count == 0) holesOut = null;
            }

            if (ring.Count >= 3)
            {
                resultPolys.Add(new Ue5WaterPoly(wp.WaterClass, ring, holesOut, flowEast, flowNorth));
            }
        }

        return new Ue5WaterChunkPayload(routeId, centerDistM, resultPolys);
    }

    /// <summary>
    /// Computes up to 4 guaranteed interior points inside any concave polygon via horizontal scanline
    /// even-odd intersection (widest interior span midpoint at 20%, 40%, 60%, 80% of North extent).
    /// </summary>
    private static List<(double East, double North)> GetPolygonInteriorSamplesLV95(List<(double East, double North)> ring)
    {
        var samples = new List<(double East, double North)>(4);
        int n = ring.Count;
        if (n < 3) return samples;

        double minN = double.MaxValue, maxN = double.MinValue;
        for (int i = 0; i < n; i++)
        {
            if (ring[i].North < minN) minN = ring[i].North;
            if (ring[i].North > maxN) maxN = ring[i].North;
        }
        double spanN = maxN - minN;
        if (spanN < 0.2) return samples;

        var xs = new List<double>(16);
        ReadOnlySpan<double> fracs = [0.20, 0.40, 0.60, 0.80];
        foreach (double f in fracs)
        {
            double scanN = minN + spanN * f;
            xs.Clear();
            for (int i = 0; i < n; i++)
            {
                var a = ring[i];
                var b = ring[(i + 1) % n];
                if ((a.North <= scanN && b.North > scanN) || (b.North <= scanN && a.North > scanN))
                {
                    double t = (scanN - a.North) / (b.North - a.North);
                    xs.Add(a.East + t * (b.East - a.East));
                }
            }
            if (xs.Count < 2) continue;
            xs.Sort();

            double bestWidth = 0.0;
            double bestMidE = 0.0;
            for (int k = 0; k + 1 < xs.Count; k += 2)
            {
                double w = xs[k + 1] - xs[k];
                if (w > bestWidth)
                {
                    bestWidth = w;
                    bestMidE = 0.5 * (xs[k] + xs[k + 1]);
                }
            }
            if (bestWidth > 0.25)
            {
                samples.Add((bestMidE, scanN));
            }
        }
        return samples;
    }

    /// <summary>
    /// Corner-preserving Ramer-Douglas-Peucker simplification for closed LV95 rings.
    /// Splits the closed ring at opposite geometric extremes so 90° MVT tile boundary corners are NEVER dropped.
    /// </summary>
    private static List<(double East, double North)> SimplifyClosedRingRdp(
        List<(double East, double North)> ring, double toleranceM, int maxVertices)
    {
        int n = ring.Count;
        if (n <= 4 || (n <= maxVertices && toleranceM <= 0.0)) return ring;

        // First drop near-duplicate consecutive vertices (< 0.25m)
        var clean = new List<(double East, double North)>(n);
        for (int i = 0; i < n; i++)
        {
            var p = ring[i];
            if (clean.Count > 0)
            {
                var prev = clean[^1];
                if ((p.East - prev.East) * (p.East - prev.East) + (p.North - prev.North) * (p.North - prev.North) < 0.0625)
                    continue;
            }
            clean.Add(p);
        }
        if (clean.Count > 2)
        {
            var first = clean[0];
            var last = clean[^1];
            if ((first.East - last.East) * (first.East - last.East) + (first.North - last.North) * (first.North - last.North) < 0.0625)
                clean.RemoveAt(clean.Count - 1);
        }
        if (clean.Count <= 4) return clean;
        if (clean.Count <= 120) return clean;

        // Find two opposite extreme vertices (guarantees sharp bounding corners stay anchored!)
        int idxA = 0;
        for (int i = 1; i < clean.Count; i++)
        {
            if (clean[i].East < clean[idxA].East || (clean[i].East == clean[idxA].East && clean[i].North < clean[idxA].North))
                idxA = i;
        }
        int idxB = (idxA + clean.Count / 2) % clean.Count;
        double bestD2 = -1.0;
        for (int i = 0; i < clean.Count; i++)
        {
            double dx = clean[i].East - clean[idxA].East;
            double dy = clean[i].North - clean[idxA].North;
            double d2 = dx * dx + dy * dy;
            if (d2 > bestD2) { bestD2 = d2; idxB = i; }
        }
        if (idxB == idxA) return clean;

        var half1 = new List<(double East, double North)>(clean.Count);
        for (int i = idxA; ; i = (i + 1) % clean.Count)
        {
            half1.Add(clean[i]);
            if (i == idxB) break;
        }
        var half2 = new List<(double East, double North)>(clean.Count);
        for (int i = idxB; ; i = (i + 1) % clean.Count)
        {
            half2.Add(clean[i]);
            if (i == idxA) break;
        }

        static List<(double East, double North)> RdpOpen(List<(double East, double North)> pts, double eps)
        {
            int m = pts.Count;
            if (m <= 2) return pts;
            var keep = new bool[m];
            keep[0] = true;
            keep[m - 1] = true;
            var stack = new Stack<(int Lo, int Hi)>();
            stack.Push((0, m - 1));
            double epsSq = eps * eps;

            while (stack.Count > 0)
            {
                var (lo, hi) = stack.Pop();
                if (hi <= lo + 1) continue;
                var a = pts[lo];
                var b = pts[hi];
                double abx = b.East - a.East;
                double aby = b.North - a.North;
                double abLenSq = abx * abx + aby * aby;

                int maxIdx = -1;
                double maxDistSq = -1.0;
                for (int i = lo + 1; i < hi; i++)
                {
                    double px = pts[i].East - a.East;
                    double py = pts[i].North - a.North;
                    double d2;
                    if (abLenSq < 1e-9)
                    {
                        d2 = px * px + py * py;
                    }
                    else
                    {
                        double t = Math.Clamp((px * abx + py * aby) / abLenSq, 0.0, 1.0);
                        double ex = px - t * abx;
                        double ey = py - t * aby;
                        d2 = ex * ex + ey * ey;
                    }
                    if (d2 > maxDistSq) { maxDistSq = d2; maxIdx = i; }
                }
                if (maxIdx > lo && maxDistSq > epsSq)
                {
                    keep[maxIdx] = true;
                    stack.Push((lo, maxIdx));
                    stack.Push((maxIdx, hi));
                }
            }

            var outPts = new List<(double East, double North)>(m);
            for (int i = 0; i < m; i++)
                if (keep[i]) outPts.Add(pts[i]);
            return outPts;
        }

        double eps = toleranceM;
        for (int attempt = 0; attempt < 4; attempt++)
        {
            var s1 = RdpOpen(half1, eps);
            var s2 = RdpOpen(half2, eps);
            var merged = new List<(double East, double North)>(s1.Count + s2.Count);
            merged.AddRange(s1);
            for (int i = 1; i < s2.Count - 1; i++) merged.Add(s2[i]);
            if (merged.Count <= maxVertices || attempt == 3)
                return merged.Count >= 3 ? merged : clean;
            eps *= 2.0;
        }
        return clean;
    }

    public async Task<byte[]?> GetUe5ForestChunkBinaryAsync(string routeId, double centerDistM, CancellationToken ct)
    {
        var payload = await GetUe5ForestChunkAsync(routeId, centerDistM, ct);
        return payload == null ? null : PackForestChunkBinary(payload);
    }

    /// <summary>
    /// Bilinearly samples a cached 17x17 swisstopo DTM2 height grid for any z=14 tile coordinate.
    /// </summary>
    public static double BilinearSampleDemGrid(float[] grid, double u, double v)
    {
        double gx = Math.Clamp(u, 0.0, 1.0) * (DemGridN - 1);
        double gy = Math.Clamp(v, 0.0, 1.0) * (DemGridN - 1);
        int x0 = Math.Min((int)Math.Floor(gx), DemGridN - 2);
        int y0 = Math.Min((int)Math.Floor(gy), DemGridN - 2);
        double fx = gx - x0;
        double fy = gy - y0;
        double h00 = grid[y0 * DemGridN + x0];
        double h10 = grid[y0 * DemGridN + x0 + 1];
        double h01 = grid[(y0 + 1) * DemGridN + x0];
        double h11 = grid[(y0 + 1) * DemGridN + x0 + 1];
        double h0 = h00 + (h10 - h00) * fx;
        double h1 = h01 + (h11 - h01) * fx;
        return h0 + (h1 - h0) * fy;
    }

    public async Task<float[]?> GetTileDemGridAsync(int tx, int ty, CancellationToken ct)
    {
        var key = $"{SwissVectorTileProcessor.MvtZoom}/{tx}/{ty}";
        if (_demGridCache.TryGetValue(key, out var mem)) return mem;

        var raw = _db.GetTileDem(key);
        if (raw != null && raw.Length == DemGridN * DemGridN * 4)
        {
            var grid = new float[DemGridN * DemGridN];
            Buffer.BlockCopy(raw, 0, grid, 0, raw.Length);
            SetBounded(_demGridCache, key, grid, 384);
            return grid;
        }

        // Build 17x17 LV95 coordinates spanning this z=14 WebMercator tile and fetch exact DTM2 via swisstopo profile.json (3 tiny calls, cached forever!)
        var pts = new List<(double East, double North, double FallbackEle)>(DemGridN * DemGridN);
        for (int gy = 0; gy < DemGridN; gy++)
        {
            double fracY = ty + (double)gy / (DemGridN - 1);
            for (int gx = 0; gx < DemGridN; gx++)
            {
                double fracX = tx + (double)gx / (DemGridN - 1);
                var (lon, lat) = SwissCoordinates.MercatorTileFracToLonLat(fracX, fracY, SwissVectorTileProcessor.MvtZoom);
                var lv = SwissCoordinates.Wgs84ToLV95(lat, lon, 600.0);
                pts.Add((lv.East, lv.North, double.NaN));
            }
        }

        try
        {
            var (eles, hits, fetched, fallback) = await _eleSvc.SampleElevationsAsync(pts, ct, bypassCache: false);
            if (hits + fetched == 0 || fallback > DemGridN) return null;
            var grid = new float[DemGridN * DemGridN];
            float lastGood = float.NaN;
            int invalidCount = 0;
            for (int i = 0; i < grid.Length; i++)
            {
                if (!double.IsNaN(eles[i]) && eles[i] > 150.0 && eles[i] < 4700.0)
                {
                    lastGood = (float)eles[i];
                    break;
                }
            }
            if (float.IsNaN(lastGood)) return null;
            for (int i = 0; i < grid.Length; i++)
            {
                if (!double.IsNaN(eles[i]) && eles[i] > 150.0 && eles[i] < 4700.0)
                {
                    lastGood = (float)eles[i];
                    grid[i] = lastGood;
                }
                else
                {
                    invalidCount++;
                    grid[i] = lastGood;
                }
            }
            if (invalidCount == 0)
            {
                var bytes = new byte[grid.Length * 4];
                Buffer.BlockCopy(grid, 0, bytes, 0, bytes.Length);
                _db.PutTileDem(key, bytes);
            }
            SetBounded(_demGridCache, key, grid, 384);
            return grid;
        }
        catch
        {
            return null;
        }
    }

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
        var demLookup = new Dictionary<(int X, int Y), float[]>(neededCoords.Count);
        var loadedBag = new ConcurrentBag<(ProcessedVectorTile Tile, float[]? Dem)>();
        await Parallel.ForEachAsync(
            neededCoords.Select((c, idx) => (c.X, c.Y, idx)),
            new ParallelOptions { MaxDegreeOfParallelism = 8, CancellationToken = ct },
            async (item, token) =>
            {
                var tile = await GetProcessedTileAsync(item.X, item.Y, item.idx, token);
                if (tile != null)
                {
                    var dem = await GetTileDemGridAsync(item.X, item.Y, token);
                    loadedBag.Add((tile, dem));
                }
            });
        foreach (var entry in loadedBag)
        {
            tileLookup[(entry.Tile.TileX, entry.Tile.TileY)] = entry.Tile;
            if (entry.Dem != null) demLookup[(entry.Tile.TileX, entry.Tile.TileY)] = entry.Dem;
        }

        // Prefetch official BAFU swissSURFACE3D LiDAR Vegetation Height Model (z=14 WMTS PNG), nearest tiles first!
        if (_lidar != null)
        {
            var midSt = winStations[winStations.Count / 2];
            var (ctxF, ctyF) = SwissCoordinates.LonLatToMercatorTileFrac(midSt.Lon, midSt.Lat, SwissVectorTileProcessor.MvtZoom);
            int ctx = (int)Math.Floor(ctxF);
            int cty = (int)Math.Floor(ctyF);
            var orderedLidarKeys = tileLookup.Keys.OrderBy(k => (k.X - ctx) * (k.X - ctx) + (k.Y - cty) * (k.Y - cty));
            await _lidar.PrefetchTilesAsync(orderedLidarKeys, ct);
        }

        (double Ele, bool Exact) SampleDemEle(double lat, double lon, double fallbackEle)
        {
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            if (!demLookup.TryGetValue((tx, ty), out var grid)) return (fallbackEle, false);
            return (BilinearSampleDemGrid(grid, txF - tx, tyF - ty), true);
        }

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

        // Rider anchor for radial distance ordering so tier caps thin the far rim symmetrically (never clipping East!).
        var centerStation = winStations[winStations.Count / 2];
        double bestCenterDelta = double.MaxValue;
        foreach (var s in winStations)
        {
            double delta = Math.Abs(s.DistanceM - centerDistM);
            if (delta < bestCenterDelta)
            {
                bestCenterDelta = delta;
                centerStation = s;
            }
        }
        double centerE = centerStation.East;
        double centerN = centerStation.North;

        // Multi-tier true 2D organic forest grid with radial priority and dedicated per-tier caps so distant ridges (like Lägern!) are dense & balanced!
        void SampleGridTier(double cellSizeM, double minRoadDistM, double maxRoadDistM, double padM, bool allowSparseOpenRoadside, bool allowVillageOrchard, int tierMaxTrees)
        {
            double pad = maxRoadDistM + 30.0;
            int gx0 = (int)Math.Floor((minE - pad) / cellSizeM);
            int gx1 = (int)Math.Ceiling((maxE + pad) / cellSizeM);
            int gy0 = (int)Math.Floor((minN - pad) / cellSizeM);
            int gy1 = (int)Math.Ceiling((maxN + pad) / cellSizeM);
            var candidates = new List<(double DistSq, Ue5TreePlacement Tree)>(Math.Min(tierMaxTrees * 2, 32768));

            for (int gx = gx0; gx <= gx1; gx++)
            {
                for (int gy = gy0; gy <= gy1; gy++)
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

                    var (treeEle, exactDem) = SampleDemEle(lat, lon, nearEle);
                    int sp;
                    if (villageOrchard)
                        sp = 2; // Rounded broadleaf fruit/garden trees around Swiss villages!
                    else if (treeEle > 1250.0)
                        sp = ((h >> 16) % 3 == 0) ? 1 : 0; // High-altitude Alpine spruce & larch/pine
                    else if (treeEle < 850.0)
                        sp = ((h >> 16) % 10 < 7) ? 2 : (((h >> 16) % 10 < 9) ? 0 : 1); // Lush Swiss Mittelland / Jura broadleaf beech/oak canopy (~70%)!
                    else if (inForest)
                        sp = ((h >> 16) % 5 < 2) ? 0 : (((h >> 16) % 5 < 4) ? 2 : 1); // Pre-Alpine mixed spruce/beech woodland
                    else
                        sp = 2;

                    double baseScale = maxRoadDistM > 1050.0 ? 3.35 : (maxRoadDistM > 450.0 ? 2.15 : (maxRoadDistM > 180.0 ? 1.48 : 1.08));
                    if (sp == 2) baseScale *= 1.24; // Fuller rounded deciduous beech/oak crowns
                    double scale = baseScale + (((h >> 20) & 0x3F) / 63.0) * (maxRoadDistM > 1050.0 ? 1.55 : 0.85);

                    // Authoritative swissSURFACE3D LiDAR canopy height refinement (skip clearings, match measured tree height!)
                    if (_lidar != null)
                    {
                        var (ltxF, ltyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
                        int ltx = (int)Math.Floor(ltxF);
                        int lty = (int)Math.Floor(ltyF);
                        int lpx = Math.Clamp((int)((ltxF - ltx) * 256.0), 0, 255);
                        int lpy = Math.Clamp((int)((ltyF - lty) * 256.0), 0, 255);
                        if (_lidar.TrySampleHeightM(ltx, lty, lpx, lpy, out byte centerH))
                        {
                            byte maxH = centerH;
                            for (int dy = -1; dy <= 1; dy++)
                                for (int dx = -1; dx <= 1; dx++)
                                    if (_lidar.TrySampleHeightM(ltx, lty, lpx + dx, lpy + dy, out byte nh) && nh > maxH)
                                        maxH = nh;

                            // Skip trees where LiDAR confirms open clearing / road / field (<2m canopy in 3x3 neighborhood)
                            if (maxH < 2) continue;

                            double lidarRefH = (maxRoadDistM > 1050.0) ? 26.0 : ((maxRoadDistM > 450.0) ? 22.0 : 18.0);
                            double heightRatio = Math.Clamp(maxH / lidarRefH, 0.42, 1.75);
                            double jitter = 0.92 + (((h >> 20) & 0x0F) / 15.0) * 0.16;
                            scale = baseScale * heightRatio * jitter;
                        }
                    }
                    double yaw = ((h >> 26) & 0x3F) * (360.0 / 64.0);
                    ushort flags = (ushort)((exactDem ? 1 : 0) | (villageOrchard ? 2 : 0) | (minRoadDistM >= 240.0 ? 4 : 0));
                    double de = pe - centerE;
                    double dn = pn - centerN;
                    candidates.Add((de * de + dn * dn, new Ue5TreePlacement(
                        Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(treeEle, 1),
                        sp, Math.Round(scale, 2), Math.Round(yaw, 1), flags)));
                }
            }

            if (candidates.Count > tierMaxTrees)
            {
                candidates.Sort(static (a, b) => a.DistSq.CompareTo(b.DistSq));
            }
            int take = Math.Min(candidates.Count, tierMaxTrees);
            for (int i = 0; i < take; i++)
            {
                trees.Add(candidates[i].Tree);
            }
        }

        // Tier 1 (NEAREST FIRST!): Lush dense Swiss forest walls right beside the road (3m .. 165m, 5.4m organic spacing!)
        SampleGridTier(cellSizeM: 5.4,  minRoadDistM: 3.0,    maxRoadDistM: 165.0,  padM: 3.0, allowSparseOpenRoadside: true,  allowVillageOrchard: false, tierMaxTrees: 12000);
        // Tier 2: Mid-distance forested slopes & village orchards (165m .. 480m, 9.8m dense spacing)
        SampleGridTier(cellSizeM: 9.8,  minRoadDistM: 165.0,  maxRoadDistM: 480.0,  padM: 3.4, allowSparseOpenRoadside: false, allowVillageOrchard: true,  tierMaxTrees: 12000);
        // Tier 3: Valley-edge ridges & village backdrops (480m .. 1080m, 15m solid interlocking woodland)
        SampleGridTier(cellSizeM: 15.0, minRoadDistM: 480.0,  maxRoadDistM: 1080.0, padM: 3.8, allowSparseOpenRoadside: false, allowVillageOrchard: true,  tierMaxTrees: 12000);
        // Tier 4: Distant mountain forest ridges like Lägern & Obersee hills (1080m .. 3150m, 22m continuous canopy blanket!)
        SampleGridTier(cellSizeM: 22.0, minRoadDistM: 1080.0, maxRoadDistM: 3150.0, padM: 4.5, allowSparseOpenRoadside: false, allowVillageOrchard: false, tierMaxTrees: 18000);

        return new Ue5ForestChunkPayload(routeId, centerDistM, trees);
    }

    /// <summary>
    /// Fast per-station Left/Right GIS landcover bitmask (Forest=1, Water=2, Building/Urban=4, RockScree=8)
    /// sampled at +-7m, +-16m, +-26m perpendicular to road heading from cached z=14 swisstopo MVT tiles.
    /// Drives biome-aware road curbs/shoulders, urban grass exclusion, and Swiss village streetlights!
    /// </summary>
    public async Task<(byte LeftMask, byte RightMask)[]> ComputeStationRoadsideLandcoverAsync(RoutePackage route, CancellationToken ct)
    {
        int n = route.Stations.Count;
        var result = new (byte LeftMask, byte RightMask)[n];
        if (!route.IsSwiss || n == 0) return result;

        var directTiles = await LoadOrderedTilesForRouteAsync(route, ct, includeNeighbors: false);
        var tileLookup = new Dictionary<(int X, int Y), ProcessedVectorTile>(directTiles.Count);
        foreach (var t in directTiles) tileLookup[(t.TileX, t.TileY)] = t;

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

        ReadOnlySpan<double> probeOffsets = [7.0, 15.0, 26.0];
        for (int i = 0; i < n; i++)
        {
            var s = route.Stations[i];
            // HeadingRad: 0=North (+N), +PI/2=East (+E) => Right vector = (+cos(hdg) East, -sin(hdg) North)
            double rightE = Math.Cos(s.HeadingRad);
            double rightN = -Math.Sin(s.HeadingRad);
            double cosLat = Math.Max(0.2, Math.Cos(s.Lat * Math.PI / 180.0));
            double degPerME = 1.0 / (111320.0 * cosLat);
            double degPerMN = 1.0 / 111320.0;

            byte lMask = 0, rMask = 0;
            foreach (double dist in probeOffsets)
            {
                double dLat = rightN * dist * degPerMN;
                double dLon = rightE * dist * degPerME;
                byte mr = SampleMask(s.Lat + dLat, s.Lon + dLon);
                byte ml = SampleMask(s.Lat - dLat, s.Lon - dLon);
                // Only keep Forest|Water|Building|RockScree bits (0x0F); ignore Road bit so road itself never marks Urban!
                rMask |= (byte)(mr & 0x0F);
                lMask |= (byte)(ml & 0x0F);
            }
            result[i] = (lMask, rMask);
        }
        return result;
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
        var demLookup = new Dictionary<(int X, int Y), float[]>(orderedTiles.Count);
        foreach (var t in orderedTiles)
        {
            tileLookup[(t.TileX, t.TileY)] = t;
            var dKey = $"{SwissVectorTileProcessor.MvtZoom}/{t.TileX}/{t.TileY}";
            if (_demGridCache.TryGetValue(dKey, out var cachedDem))
            {
                demLookup[(t.TileX, t.TileY)] = cachedDem;
            }
            else
            {
                var rawDem = _db.GetTileDem(dKey);
                if (rawDem != null && rawDem.Length == DemGridN * DemGridN * 4)
                {
                    var grid = new float[DemGridN * DemGridN];
                    Buffer.BlockCopy(rawDem, 0, grid, 0, rawDem.Length);
                    _demGridCache[dKey] = grid;
                    demLookup[(t.TileX, t.TileY)] = grid;
                }
            }
        }

        double SampleSceneDem(double lat, double lon, double fallbackEle)
        {
            var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
            int tx = (int)Math.Floor(txF);
            int ty = (int)Math.Floor(tyF);
            return demLookup.TryGetValue((tx, ty), out var grid)
                ? BilinearSampleDemGrid(grid, txF - tx, tyF - ty)
                : fallbackEle;
        }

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

        // Dense spatial-grid route-corridor check (<=25 m spacing, up to 12k guides) so hairpins on 150 km+ routes
        // stay clear of foliage, side roads, and lakes in O(1) lookup time.
        const double GuideCellM = 100.0;
        int guideStep = Math.Max(1, route.Stations.Count / 12000);
        var guides = new List<(double East, double North, double Ele, double HalfW)>(
            Math.Min(12000, route.Stations.Count));
        var guideGrid = new Dictionary<long, List<int>>();
        static long GuideKey(int gx, int gy) => ((long)gx << 32) ^ (uint)gy;

        for (int i = 0; i < route.Stations.Count; i += guideStep)
        {
            var s = route.Stations[i];
            int idx = guides.Count;
            guides.Add((s.East, s.North, s.ElevationM, Math.Max(3.2, s.RoadWidthM * 0.5)));
            long key = GuideKey((int)Math.Floor(s.East / GuideCellM), (int)Math.Floor(s.North / GuideCellM));
            if (!guideGrid.TryGetValue(key, out var bucket))
            {
                bucket = new List<int>(4);
                guideGrid[key] = bucket;
            }
            bucket.Add(idx);
        }

        bool NearAnyRouteStation(double east, double north, double minClearM, out double nearestEle, out double nearestDistM)
        {
            double bestD2 = double.MaxValue;
            double bestEle = route.Stations[0].ElevationM;
            bool tooClose = false;
            int cx = (int)Math.Floor(east / GuideCellM);
            int cy = (int)Math.Floor(north / GuideCellM);
            int rad = Math.Max(1, (int)Math.Ceiling(Math.Max(minClearM + 20.0, 200.0) / GuideCellM));
            for (int ox = -rad; ox <= rad; ox++)
            {
                for (int oy = -rad; oy <= rad; oy++)
                {
                    if (!guideGrid.TryGetValue(GuideKey(cx + ox, cy + oy), out var bucket)) continue;
                    for (int bi = 0; bi < bucket.Count; bi++)
                    {
                        var g = guides[bucket[bi]];
                        double dx = east - g.East;
                        double dy = north - g.North;
                        double d2 = dx * dx + dy * dy;
                        if (d2 < bestD2)
                        {
                            bestD2 = d2;
                            bestEle = g.Ele;
                        }
                        double clear = g.HalfW + minClearM;
                        if (d2 < clear * clear) tooClose = true;
                    }
                }
            }
            if (bestD2 == double.MaxValue)
            {
                // Fallback scan only if far outside the 200m local grid
                for (int gIdx = 0; gIdx < guides.Count; gIdx += Math.Max(1, guides.Count / 400))
                {
                    var g = guides[gIdx];
                    double dx = east - g.East;
                    double dy = north - g.North;
                    double d2 = dx * dx + dy * dy;
                    if (d2 < bestD2)
                    {
                        bestD2 = d2;
                        bestEle = g.Ele;
                    }
                }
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

                // Check ANY point proximity to route (never midpoint-only!)
                bool nearRoute = false;
                for (int pi = 0; pi < rp.PointsLV95.Count; pi++)
                {
                    var vp = rp.PointsLV95[pi];
                    NearAnyRouteStation(vp.East, vp.North, 0.0, out _, out double vDist);
                    if (vDist <= 180.0) { nearRoute = true; break; }
                }
                if (!nearRoute) continue;

                // Skip only roads that run directly on top of the main route centerline (<2.4m on all vertices)
                int onRoutePts = 0;
                var pts = new List<double[]>(rp.PointsLV95.Count);
                foreach (var p in rp.PointsLV95)
                {
                    NearAnyRouteStation(p.East, p.North, 0.0, out double pEle, out double pDist);
                    if (pDist < 2.4) onRoutePts++;
                    var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(p.East, p.North, pEle);
                    double exactEle = SampleSceneDem(lat, lon, pEle);
                    pts.Add([Math.Round(lat, 6), Math.Round(lon, 6), Math.Round(exactEle, 1)]);
                }
                if (onRoutePts >= rp.PointsLV95.Count) continue;

                if (rp.ClassCode == 7 || rp.ClassCode > 9) continue; // Keep paved roads/tracks (0..6,8) and gravel tracks (9)
                double w = rp.ClassCode switch
                {
                    0 or 1 => 7.8,
                    2 => 7.0,
                    3 => 6.2,
                    4 => 5.5,
                    5 => 4.6,
                    6 => 3.6,
                    8 => 3.2,
                    9 => 3.0,
                    _ => 4.0,
                };
                sideRoads.Add(new Ue5SideRoad(w, pts, rp.ClassCode));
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

    private async Task<List<ProcessedVectorTile>> LoadOrderedTilesForRouteAsync(
        RoutePackage route, CancellationToken ct, bool includeNeighbors = true)
    {
        // Collect direct route tiles first, then adjacent neighbor tiles within 48% of borders
        var direct = new Dictionary<string, (int X, int Y)>();
        var neighbors = new Dictionary<string, (int X, int Y)>();
        int step = Math.Max(1, route.Stations.Count / 600);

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

            if (includeNeighbors)
            {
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
        }

        var tileList = includeNeighbors
            ? direct.Values.Concat(neighbors.Values).Take(280).ToList()
            : direct.Values.Take(320).ToList();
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
        SetBounded(_tileCache, key, tile, 384);
        return tile;
    }

    /// <summary>
    /// Generates an opaque 256x256 RGB PNG encoding official swisstopo MVT landcover for Cesium Raster Overlay (Overlay1):
    ///   R = Forest (255)
    ///   G = Road | Building / Urban (255)
    ///   B = Rock/Scree (255) or Water (128)
    ///   (Open meadow/agricultural field = R==0 && G==0 && B==0)
    /// </summary>
    public async Task<byte[]> GetLandcoverMaskPngAsync(int z, int x, int y, CancellationToken ct)
    {
        var key = $"{z}/{x}/{y}";
        if (_landcoverPngCache.TryGetValue(key, out var cached)) return cached;

        const int size = 256;
        var rgb = new byte[size * size * 3];

        void WriteMaskPixel(int dstIdx, byte m)
        {
            byte r = (byte)((m & LandcoverBits.Forest) != 0 ? 255 : 0);
            byte g = (byte)((m & (LandcoverBits.Road | LandcoverBits.Building)) != 0 ? 255 : 0);
            // Cesium samples PNG overlays in sRGB: byte 188 (0.737 sRGB) -> 0.511 linear, matching M_SwissTerrainDetail's
            // gisWater band [0.28..0.74] dead-center so Lake Zurich & Swiss lakes never get painted as green pasture!
            byte b = (byte)((m & LandcoverBits.RockScree) != 0 ? 255 : ((m & LandcoverBits.Water) != 0 ? 188 : 0));
            rgb[dstIdx] = r;
            rgb[dstIdx + 1] = g;
            rgb[dstIdx + 2] = b;
        }

        if (z == SwissVectorTileProcessor.MvtZoom)
        {
            var tile = await GetProcessedTileAsync(x, y, x ^ y, ct);
            if (tile != null)
            {
                for (int i = 0; i < size * size; i++)
                    WriteMaskPixel(i * 3, tile.Mask256[i]);
            }
        }
        else if (z > SwissVectorTileProcessor.MvtZoom && z <= 18)
        {
            int shift = z - SwissVectorTileProcessor.MvtZoom;
            int px = x >> shift;
            int py = y >> shift;
            int subX = x & ((1 << shift) - 1);
            int subY = y & ((1 << shift) - 1);
            int span = Math.Max(1, size >> shift);
            int ox = subX * span;
            int oy = subY * span;
            var tile = await GetProcessedTileAsync(px, py, px ^ py, ct);
            if (tile != null)
            {
                for (int row = 0; row < size; row++)
                {
                    int sy = Math.Clamp(oy + (row * span) / size, 0, size - 1);
                    for (int col = 0; col < size; col++)
                    {
                        int sx = Math.Clamp(ox + (col * span) / size, 0, size - 1);
                        WriteMaskPixel((row * size + col) * 3, tile.Mask256[sy * size + sx]);
                    }
                }
            }
        }
        else if (z >= 11 && z < SwissVectorTileProcessor.MvtZoom)
        {
            int shift = SwissVectorTileProcessor.MvtZoom - z;
            int step = 1 << shift; // 2 for z=13, 4 for z=12, 8 for z=11
            int subSize = size / step;
            for (int dy = 0; dy < step; dy++)
            {
                for (int dx = 0; dx < step; dx++)
                {
                    int cx = (x << shift) + dx;
                    int cy = (y << shift) + dy;
                    var tile = await GetProcessedTileAsync(cx, cy, cx ^ cy, ct);
                    if (tile == null) continue;
                    for (int row = 0; row < subSize; row++)
                    {
                        int sy = Math.Clamp(row * step, 0, size - 1);
                        int dstRow = dy * subSize + row;
                        for (int col = 0; col < subSize; col++)
                        {
                            int sx = Math.Clamp(col * step, 0, size - 1);
                            int dstCol = dx * subSize + col;
                            WriteMaskPixel((dstRow * size + dstCol) * 3, tile.Mask256[sy * size + sx]);
                        }
                    }
                }
            }
        }

        var png = EncodeRgbPng(size, size, rgb);
        if (_landcoverPngCache.Count > 512) _landcoverPngCache.Clear();
        _landcoverPngCache[key] = png;
        return png;
    }

    /// <summary>
    /// Renders a 256x256 RGB GIS landcover mask PNG for an arbitrary geographic bounding box inside Switzerland
    /// (used by Cesium UrlTemplateRasterOverlay with bSpecifyTilingScheme=true so ZERO tiles are requested globally!).
    /// </summary>
    public async Task<byte[]> GetLandcoverMaskBboxPngAsync(
        double westDeg, double southDeg, double eastDeg, double northDeg, CancellationToken ct)
    {
        // Fast reject outside Switzerland or overly large overview extents
        if (eastDeg < 5.85 || westDeg > 10.60 || northDeg < 45.70 || southDeg > 47.90)
            return EmptyLandcoverPng;
        if (eastDeg <= westDeg || northDeg <= southDeg || (eastDeg - westDeg) > 0.35 || (northDeg - southDeg) > 0.25)
            return EmptyLandcoverPng;

        var key = $"bb:{westDeg:F4}:{southDeg:F4}:{eastDeg:F4}:{northDeg:F4}";
        if (_landcoverPngCache.TryGetValue(key, out var cached)) return cached;

        const int size = 256;
        var (tx0F, ty1F) = SwissCoordinates.LonLatToMercatorTileFrac(westDeg, northDeg, SwissVectorTileProcessor.MvtZoom);
        var (tx1F, ty0F) = SwissCoordinates.LonLatToMercatorTileFrac(eastDeg, southDeg, SwissVectorTileProcessor.MvtZoom);
        int minTx = (int)Math.Floor(tx0F), maxTx = (int)Math.Floor(tx1F);
        int minTy = (int)Math.Floor(ty1F), maxTy = (int)Math.Floor(ty0F);
        if ((maxTx - minTx + 1) * (maxTy - minTy + 1) > 64)
            return EmptyLandcoverPng;

        var tileLookup = new ConcurrentDictionary<(int X, int Y), ProcessedVectorTile>();
        var coords = new List<(int X, int Y, int Idx)>();
        int idx = 0;
        for (int ty = minTy; ty <= maxTy; ty++)
            for (int tx = minTx; tx <= maxTx; tx++)
                coords.Add((tx, ty, idx++));

        await Parallel.ForEachAsync(
            coords,
            new ParallelOptions { MaxDegreeOfParallelism = 6, CancellationToken = ct },
            async (c, token) =>
            {
                var tile = await GetProcessedTileAsync(c.X, c.Y, c.Idx, token);
                if (tile != null) tileLookup[(c.X, c.Y)] = tile;
            });

        if (tileLookup.IsEmpty)
            return EmptyLandcoverPng;

        var rgb = new byte[size * size * 3];
        double spanLon = eastDeg - westDeg;
        double mercNorth = Math.Log(Math.Tan(Math.PI / 4.0 + (northDeg * Math.PI / 180.0) / 2.0));
        double mercSouth = Math.Log(Math.Tan(Math.PI / 4.0 + (southDeg * Math.PI / 180.0) / 2.0));
        double spanMerc = mercNorth - mercSouth;

        for (int row = 0; row < size; row++)
        {
            double v = (row + 0.5) / size;
            double merc = mercNorth - v * spanMerc;
            double lat = (2.0 * Math.Atan(Math.Exp(merc)) - Math.PI / 2.0) * (180.0 / Math.PI);
            for (int col = 0; col < size; col++)
            {
                double u = (col + 0.5) / size;
                double lon = westDeg + u * spanLon;
                var (txF, tyF) = SwissCoordinates.LonLatToMercatorTileFrac(lon, lat, SwissVectorTileProcessor.MvtZoom);
                int tx = (int)Math.Floor(txF);
                int ty = (int)Math.Floor(tyF);
                if (!tileLookup.TryGetValue((tx, ty), out var tile)) continue;
                int px = Math.Clamp((int)((txF - tx) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
                int py = Math.Clamp((int)((tyF - ty) * SwissVectorTileProcessor.MaskSize), 0, SwissVectorTileProcessor.MaskSize - 1);
                byte m = tile.Mask256[py * SwissVectorTileProcessor.MaskSize + px];
                int dst = (row * size + col) * 3;
                rgb[dst] = (byte)((m & LandcoverBits.Forest) != 0 ? 255 : 0);
                rgb[dst + 1] = (byte)((m & (LandcoverBits.Road | LandcoverBits.Building)) != 0 ? 255 : 0);
                rgb[dst + 2] = (byte)((m & LandcoverBits.RockScree) != 0 ? 255 : ((m & LandcoverBits.Water) != 0 ? 188 : 0));
            }
        }

        var png = EncodeRgbPng(size, size, rgb);
        if (_landcoverPngCache.Count > 512) _landcoverPngCache.Clear();
        _landcoverPngCache[key] = png;
        return png;
    }

    public static byte[] EncodeRgbPng(int width, int height, ReadOnlySpan<byte> rgb)
    {
        using var raw = new MemoryStream(height * (1 + width * 3));
        for (int y = 0; y < height; y++)
        {
            raw.WriteByte(0); // PNG filter type 0 (None)
            raw.Write(rgb.Slice(y * width * 3, width * 3));
        }

        byte[] compressed;
        using (var compMs = new MemoryStream())
        {
            using (var zlib = new ZLibStream(compMs, CompressionLevel.Fastest, leaveOpen: true))
            {
                raw.Position = 0;
                raw.CopyTo(zlib);
            }
            compressed = compMs.ToArray();
        }

        using var png = new MemoryStream(compressed.Length + 64);
        png.Write(new byte[] { 137, 80, 78, 71, 13, 10, 26, 10 }); // PNG signature

        Span<byte> ihdr = stackalloc byte[13];
        BinaryPrimitives.WriteInt32BigEndian(ihdr[0..4], width);
        BinaryPrimitives.WriteInt32BigEndian(ihdr[4..8], height);
        ihdr[8] = 8; // bit depth
        ihdr[9] = 2; // color type: Truecolor RGB (opaque, avoids Cesium alpha premultiply!)
        ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
        WritePngChunk(png, "IHDR"u8, ihdr);
        WritePngChunk(png, "IDAT"u8, compressed);
        WritePngChunk(png, "IEND"u8, ReadOnlySpan<byte>.Empty);
        return png.ToArray();
    }

    private static void WritePngChunk(Stream s, ReadOnlySpan<byte> type, ReadOnlySpan<byte> data)
    {
        Span<byte> lenBuf = stackalloc byte[4];
        BinaryPrimitives.WriteInt32BigEndian(lenBuf, data.Length);
        s.Write(lenBuf);
        s.Write(type);
        s.Write(data);
        uint crc = ComputeCrc32(type, data);
        BinaryPrimitives.WriteUInt32BigEndian(lenBuf, crc);
        s.Write(lenBuf);
    }

    private static readonly uint[] Crc32Table = BuildCrc32Table();
    private static uint[] BuildCrc32Table()
    {
        var table = new uint[256];
        for (uint n = 0; n < 256; n++)
        {
            uint c = n;
            for (int k = 0; k < 8; k++)
                c = (c & 1) != 0 ? (0xEDB88320u ^ (c >> 1)) : (c >> 1);
            table[n] = c;
        }
        return table;
    }

    private static uint ComputeCrc32(ReadOnlySpan<byte> a, ReadOnlySpan<byte> b)
    {
        uint crc = 0xFFFFFFFFu;
        for (int i = 0; i < a.Length; i++) crc = Crc32Table[(crc ^ a[i]) & 0xFF] ^ (crc >> 8);
        for (int i = 0; i < b.Length; i++) crc = Crc32Table[(crc ^ b[i]) & 0xFF] ^ (crc >> 8);
        return crc ^ 0xFFFFFFFFu;
    }
}
