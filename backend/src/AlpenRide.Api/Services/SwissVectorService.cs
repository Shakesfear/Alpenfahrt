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

        var tileList = direct.Values.Concat(neighbors.Values).Take(44).ToList();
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
