using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AlpenRide.Api.Services;
using AlpenRide.Core;
using AlpenRide.Geo;
using AlpenRide.Vector;
using Microsoft.AspNetCore.Http.Json;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(kestrel =>
{
    // Allow large 1 Hz multi-hour GPX uploads (140-300 km routes with HR/power extensions can exceed default 30 MB)
    kestrel.Limits.MaxRequestBodySize = 100 * 1024 * 1024;
});

var dbPath = Environment.GetEnvironmentVariable("CYCLING_DB_PATH")
    ?? Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "apps", "api", "data", "cycling-cache.sqlite"));
if (Environment.GetEnvironmentVariable("CYCLING_DB_PATH") == null && !File.Exists(dbPath))
{
    var cwdCandidate = Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), "apps", "api", "data", "cycling-cache.sqlite"));
    if (File.Exists(cwdCandidate)) dbPath = cwdCandidate;
}

var dataDir = Path.GetDirectoryName(dbPath) ?? Directory.GetCurrentDirectory();
var lanMode = string.Equals(Environment.GetEnvironmentVariable("LAN_HOST"), "1", StringComparison.OrdinalIgnoreCase)
    || string.Equals(Environment.GetEnvironmentVariable("LAN_HOST"), "true", StringComparison.OrdinalIgnoreCase);
var httpPort = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var parsedHttpPort) ? parsedHttpPort : 3001;
var httpsPort = int.TryParse(Environment.GetEnvironmentVariable("HTTPS_PORT"), out var parsedHttpsPort) ? parsedHttpsPort : 3443;
var bindHost = Environment.GetEnvironmentVariable("HOST") ?? (lanMode ? "0.0.0.0" : "127.0.0.1");

LanCertificateBundle? lanCert = null;
if (lanMode)
{
    lanCert = LanCertificateService.EnsureLanCertificate(Path.Combine(dataDir, "certs"));
    builder.WebHost.ConfigureKestrel(kestrel =>
    {
        kestrel.Listen(IPAddress.Any, httpPort);
        kestrel.Listen(IPAddress.Any, httpsPort, listenOpts =>
        {
            listenOpts.UseHttps(lanCert.Certificate);
        });
    });
}

// Resolve production-built static web frontend (apps/web/dist) so one single workstation server hosts UI + API
string? webDistDir = Environment.GetEnvironmentVariable("WEB_DIST_DIR");
if (string.IsNullOrWhiteSpace(webDistDir) || !Directory.Exists(webDistDir))
{
    var candidates = new[]
    {
        Path.GetFullPath(Path.Combine(Directory.GetCurrentDirectory(), "apps", "web", "dist")),
        Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "..", "apps", "web", "dist")),
    };
    webDistDir = candidates.FirstOrDefault(d => Directory.Exists(d) && File.Exists(Path.Combine(d, "index.html")));
}

builder.Services.Configure<JsonOptions>(o =>
{
    o.SerializerOptions.PropertyNamingPolicy = JsonNamingPolicy.CamelCase;
    o.SerializerOptions.DefaultIgnoreCondition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull;
});

builder.Services.AddCors(o => o.AddDefaultPolicy(p => p.AllowAnyOrigin().AllowAnyMethod().AllowAnyHeader()));

builder.Services.AddSingleton(_ => new AppDatabase(dbPath));
builder.Services.AddSingleton(_ =>
{
    var handler = new SocketsHttpHandler
    {
        PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        MaxConnectionsPerServer = 24,
        AutomaticDecompression = System.Net.DecompressionMethods.All,
    };
    var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(45) };
    client.DefaultRequestHeaders.TryAddWithoutValidation("User-Agent", "AlpenRide/1.0 (.NET 9 Swiss Cycling Simulator)");
    return client;
});
builder.Services.AddSingleton<SwisstopoElevationService>();
builder.Services.AddSingleton<RoadSnapService>();
builder.Services.AddSingleton<WeatherService>();
builder.Services.AddSingleton<TileProxyService>();
builder.Services.AddSingleton<TerrainTileService>();
builder.Services.AddSingleton<SwissVectorService>();
builder.Services.AddSingleton<OsmRoadClassifierService>();
builder.Services.AddSingleton<Ue5BridgeHub>();

var app = builder.Build();
app.UseCors();
app.UseWebSockets(new WebSocketOptions
{
    KeepAliveInterval = TimeSpan.FromSeconds(20),
});

if (!string.IsNullOrWhiteSpace(webDistDir) && Directory.Exists(webDistDir))
{
    var fileProvider = new PhysicalFileProvider(webDistDir);
    var mimeTypes = new FileExtensionContentTypeProvider();
    mimeTypes.Mappings[".wasm"] = "application/wasm";
    mimeTypes.Mappings[".glb"] = "model/gltf-binary";
    mimeTypes.Mappings[".gltf"] = "model/gltf+json";
    mimeTypes.Mappings[".ktx2"] = "image/ktx2";
    mimeTypes.Mappings[".terrain"] = "application/octet-stream";

    app.UseDefaultFiles(new DefaultFilesOptions { FileProvider = fileProvider });
    app.UseStaticFiles(new StaticFileOptions
    {
        FileProvider = fileProvider,
        ContentTypeProvider = mimeTypes,
        OnPrepareResponse = ctx =>
        {
            if (ctx.File.Name.EndsWith(".html", StringComparison.OrdinalIgnoreCase))
            {
                ctx.Context.Response.Headers.CacheControl = "no-cache";
            }
            else if (ctx.Context.Request.Path.StartsWithSegments("/assets"))
            {
                ctx.Context.Response.Headers.CacheControl = "public, max-age=86400";
            }
        },
    });
}

var db = app.Services.GetRequiredService<AppDatabase>();
BundledRoutesSeeder.SeedIfMissing(db);

// Repair any stored routes that contain bare-earth DTM bridge dropouts or cliff-edge elevation spikes,
// and clear false-positive short (<95m) village bridge tags on imported GPX routes.
foreach (var summary in db.ListRoutes())
{
    var stored = db.GetRoute(summary.Id);
    if (stored == null || !stored.IsSwiss) continue;
    bool updated = GpxAndRouteBuilder.SanitizeRouteElevations(stored);
    bool isBundled = stored.Id.StartsWith("swiss-", StringComparison.Ordinal);
    if (!isBundled)
    {
        int i = 0;
        while (i < stored.Stations.Count)
        {
            if (stored.Stations[i].Structure != "bridge") { i++; continue; }
            int j = i;
            while (j < stored.Stations.Count && stored.Stations[j].Structure == "bridge") j++;
            double runLen = stored.Stations[j - 1].DistanceM - stored.Stations[i].DistanceM;
            if (runLen < 95.0)
            {
                for (int k = i; k < j; k++) stored.Stations[k].Structure = "normal";
                updated = true;
            }
            i = j;
        }
    }
    if (updated)
    {
        db.SaveRoute(stored, isBundled: isBundled);
    }
}

var osmClassifyInFlight = new ConcurrentDictionary<string, byte>();

app.MapGet("/api/health", (AppDatabase database) => Results.Json(new
{
    status = "ok",
    service = "AlpenRide.Api (.NET 9 C#)",
    runtime = Environment.Version.ToString(),
    lanHost = lanMode,
    servingFrontend = !string.IsNullOrWhiteSpace(webDistDir),
    cache = database.GetCacheStats(),
}, AlpenJson.Options));

app.MapGet("/api/host-info", () =>
{
    var hostname = lanCert?.Hostname ?? Dns.GetHostName();
    var ips = lanCert?.LanIpv4Addresses ?? LanCertificateService.GetLocalLanIpv4Addresses();
    var httpsUrls = ips.Select(ip => $"https://{ip}:{httpsPort}").ToList();
    if (!string.IsNullOrWhiteSpace(hostname))
    {
        httpsUrls.Add($"https://{hostname}:{httpsPort}");
    }
    return Results.Json(new
    {
        hostname,
        lanMode,
        httpPort,
        httpsPort,
        lanIps = ips,
        httpsUrls,
        certDownloadPath = "/api/cert",
        servingFrontend = !string.IsNullOrWhiteSpace(webDistDir),
    }, AlpenJson.Options);
});

app.MapGet("/api/ue5/status", (Ue5BridgeHub hub) => Results.Json(hub.GetStatus(), AlpenJson.Options));

app.Map("/ws/sim", async (HttpContext ctx, Ue5BridgeHub hub) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest)
    {
        ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
        return;
    }
    var role = ctx.Request.Query["role"].FirstOrDefault() ?? "laptop";
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
    await hub.HandleSimSocketAsync(ws, role, ctx.RequestAborted);
});

app.Map("/ws/ps", async (HttpContext ctx, Ue5BridgeHub hub) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest)
    {
        ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
        return;
    }
    var role = ctx.Request.Query["role"].FirstOrDefault() ?? "player";
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
    await hub.HandlePixelStreamingSocketAsync(ws, role, ctx.RequestAborted);
});

// Dedicated path aliases matching UE5 PixelStreaming2 CLI flags (-PixelStreamingURL=ws://127.0.0.1:3001/ws/ps/streamer)
app.Map("/ws/ps/streamer", async (HttpContext ctx, Ue5BridgeHub hub) =>
{
    if (!ctx.WebSockets.IsWebSocketRequest)
    {
        ctx.Response.StatusCode = StatusCodes.Status400BadRequest;
        return;
    }
    using var ws = await ctx.WebSockets.AcceptWebSocketAsync();
    await hub.HandlePixelStreamingSocketAsync(ws, "streamer", ctx.RequestAborted);
});

app.MapGet("/api/cert", () =>
{
    var certFile = lanCert?.CerPath ?? Path.Combine(dataDir, "certs", "alpenride-lan.cer");
    if (!File.Exists(certFile))
    {
        var generated = LanCertificateService.EnsureLanCertificate(Path.Combine(dataDir, "certs"));
        certFile = generated.CerPath;
        generated.Certificate.Dispose();
    }
    var bytes = File.ReadAllBytes(certFile);
    return Results.File(bytes, "application/x-x509-ca-cert", "AlpenRide-LAN.cer");
});

app.MapGet("/api/routes", (AppDatabase database) => Results.Json(new
{
    routes = database.ListRoutes(),
}, AlpenJson.Options));

app.MapGet("/api/routes/{id}", async (
    string id,
    AppDatabase database,
    RoadSnapService roadSnap,
    SwisstopoElevationService eleService,
    SwissVectorService vectorSvc,
    OsmRoadClassifierService osmClassifier,
    TerrainTileService terrainSvc,
    CancellationToken ct) =>
{
    var route = database.GetRoute(id);
    if (route == null) return Results.NotFound(new { error = "Route not found" });

    bool needsRoadSnap = route.RoadSnapped != true;
    bool needsRoadClass = route.Stations.Any(s => string.IsNullOrEmpty(s.RoadClass));
    bool needsOsmClass = route.OsmRoadClassified != true;
    bool needsDtm2 = route.Dtm2Verified != true;
    bool hasGradeSpike = false;
    for (int i = 1; i < route.Stations.Count; i++)
    {
        double dd = route.Stations[i].DistanceM - route.Stations[i - 1].DistanceM;
        if (dd >= 1.0 && Math.Abs(route.Stations[i].ElevationM - route.Stations[i - 1].ElevationM) / dd > 0.25)
        {
            hasGradeSpike = true;
            break;
        }
    }
    if (hasGradeSpike && GpxAndRouteBuilder.SanitizeRouteElevations(route))
    {
        database.SaveRoute(route, route.Id.StartsWith("swiss-", StringComparison.Ordinal));
        terrainSvc.InvalidateRoute(route.Id);
    }
    if (route.IsSwiss && (needsRoadSnap || needsRoadClass || needsDtm2))
    {
        if (needsRoadSnap)
        {
            bool isBundled = route.Id.StartsWith("swiss-", StringComparison.Ordinal);
            List<RawGpxPoint>? snapped = null;
            if (isBundled)
            {
                var first = route.Stations[0];
                var mid = route.Stations[route.Stations.Count / 2];
                var last = route.Stations[^1];
                var wps = new List<RawGpxPoint> { new(first.Lat, first.Lon, first.ElevationM) };
                if (route.Id is "swiss-gotthard-tremola" or "swiss-albula-bergun")
                    wps.Add(new(mid.Lat, mid.Lon, mid.ElevationM));
                wps.Add(new(last.Lat, last.Lon, last.ElevationM));
                snapped = await roadSnap.RouteWaypointsAsync(wps, route.Id == "swiss-gotthard-tremola" ? "cycling" : "driving", ct);
            }
            else
            {
                var (pts, count) = await roadSnap.SnapGpxPointsAsync(
                    route.Stations.Select(s => new RawGpxPoint(s.Lat, s.Lon, s.ElevationM)).ToList(), ct);
                if (count > 0) snapped = pts;
            }

            if (snapped != null && snapped.Count >= 2)
            {
                var oldStations = route.Stations;
                var rebuilt = GpxAndRouteBuilder.BuildRoutePackage(
                    new ParsedGpx(route.Name, route.Description, snapped),
                    id: route.Id, nameOverride: route.Name, region: route.Region, stationSpacingM: route.StationSpacingM);
                double newTotal = Math.Max(1.0, rebuilt.TotalDistanceM);
                foreach (var st in rebuilt.Stations)
                {
                    int oldIdx = Math.Clamp((int)Math.Round(st.DistanceM / newTotal * (oldStations.Count - 1)), 0, oldStations.Count - 1);
                    var src = oldStations[oldIdx];
                    st.Surface = src.Surface;
                    st.Structure = src.Structure;
                    st.RoadWidthM = src.RoadWidthM;
                    st.RoadClass = src.RoadClass;
                    st.Lanes = src.Lanes;
                    st.PlaceName = src.PlaceName;
                }
                rebuilt.RoadSnapped = true;
                route = rebuilt;
            }
            else
            {
                route.RoadSnapped = true;
            }

            // Align snapped coordinates cleanly onto official swisstopo MVT road centerlines
            var mvtRoadsNew = await vectorSvc.GetRoadPolylinesForRouteAsync(route, ct);
            SwissRoadAligner.AlignRouteToMvtRoads(route, mvtRoadsNew);

            var (eles, hits, fetched, _) = await eleService.SampleElevationsAsync(
                route.Stations.Select(s => (s.East, s.North, s.ElevationM)).ToList(), ct, bypassCache: true);
            if (hits > 0 || fetched > 0)
            {
                var smooth = GpxAndRouteBuilder.SavitzkyGolaySmooth(eles, 5);
                double minE = double.PositiveInfinity, maxE = double.NegativeInfinity, asc = 0, desc = 0;
                for (int i = 0; i < route.Stations.Count; i++)
                {
                    double e = smooth[i];
                    route.Stations[i].ElevationM = e;
                    if (route.Stations[i].Structure == "bridge") route.Stations[i].Structure = "normal";
                    if (e < minE) minE = e;
                    if (e > maxE) maxE = e;
                    if (i > 0) { var d = e - smooth[i - 1]; if (d > 0) asc += d; else desc += -d; }
                    int p = Math.Max(0, i - 1), nx = Math.Min(route.Stations.Count - 1, i + 1);
                    double dd = route.Stations[nx].DistanceM - route.Stations[p].DistanceM;
                    route.Stations[i].Grade = dd > 1e-4 ? Math.Clamp((smooth[nx] - smooth[p]) / dd, -0.28, 0.28) : 0;
                }
                route.MinElevationM = minE;
                route.MaxElevationM = maxE;
                route.TotalAscentM = asc;
                route.TotalDescentM = desc;
                route.OriginLV95.Elevation = route.Stations[0].ElevationM;
                route.Dtm2Verified = true;
            }

            GpxAndRouteBuilder.SanitizeRouteElevations(route);
            GpxAndRouteBuilder.DeduplicateSharedRoadStations(route.Stations);
            database.SaveRoute(route, route.Id.StartsWith("swiss-", StringComparison.Ordinal));
            terrainSvc.InvalidateRoute(route.Id);
        }
        else
        {
            // Align already-stored Swiss routes cleanly onto official swisstopo MVT road centerlines
            // (eliminates 3-9m GPS/OSM offset that caused parallel double roads & corner house clipping!)
            var mvtRoads = await vectorSvc.GetRoadPolylinesForRouteAsync(route, ct);
            int aligned = SwissRoadAligner.AlignRouteToMvtRoads(route, mvtRoads);
            bool routeChanged = aligned > 0;

            // One-time exact distinct_points=true DTM2 bare-ground elevation verification so ZERO stations ever carry shifted/fake-bridge sky heights!
            if (route.Dtm2Verified != true || aligned > 0)
            {
                var (eles, hits, fetched, fallbackCount) = await eleService.SampleElevationsAsync(
                    route.Stations.Select(s => (s.East, s.North, s.ElevationM)).ToList(), ct, bypassCache: route.Dtm2Verified != true);
                if (fetched > 0 && fallbackCount == 0)
                {
                    var smooth = GpxAndRouteBuilder.SavitzkyGolaySmooth(eles, 5);
                    double minE = double.PositiveInfinity, maxE = double.NegativeInfinity, asc = 0, desc = 0;
                    for (int i = 0; i < route.Stations.Count; i++)
                    {
                        double e = smooth[i];
                        route.Stations[i].ElevationM = e;
                        if (route.Stations[i].Structure == "bridge") route.Stations[i].Structure = "normal";
                        if (e < minE) minE = e;
                        if (e > maxE) maxE = e;
                        if (i > 0) { var d = e - smooth[i - 1]; if (d > 0) asc += d; else desc += -d; }
                        int p = Math.Max(0, i - 1), nx = Math.Min(route.Stations.Count - 1, i + 1);
                        double dd = route.Stations[nx].DistanceM - route.Stations[p].DistanceM;
                        route.Stations[i].Grade = dd > 1e-4 ? Math.Clamp((smooth[nx] - smooth[p]) / dd, -0.28, 0.28) : 0;
                    }
                    route.MinElevationM = minE;
                    route.MaxElevationM = maxE;
                    route.TotalAscentM = asc;
                    route.TotalDescentM = desc;
                    route.OriginLV95.Elevation = route.Stations[0].ElevationM;
                    GpxAndRouteBuilder.SanitizeRouteElevations(route);
                    route.Dtm2Verified = true;
                    routeChanged = true;
                }
            }

            if (routeChanged)
            {
                GpxAndRouteBuilder.DeduplicateSharedRoadStations(route.Stations);
                database.SaveRoute(route, route.Id.StartsWith("swiss-", StringComparison.Ordinal));
                terrainSvc.InvalidateRoute(route.Id);
            }
        }
    }

    // Never block GET /api/routes/{id} on slow Overpass calls: enrich in background & persist to SQLite!
    if (needsOsmClass && osmClassifyInFlight.TryAdd(route.Id, 1))
    {
        var routeIdCopy = route.Id;
        _ = Task.Run(async () =>
        {
            try
            {
                var bgRoute = database.GetRoute(routeIdCopy);
                if (bgRoute != null && bgRoute.OsmRoadClassified != true)
                {
                    int matched = await osmClassifier.ClassifyRouteAsync(bgRoute, CancellationToken.None);
                    if (matched > 0 && database.GetRoute(routeIdCopy) != null)
                    {
                        database.SaveRoute(bgRoute, routeIdCopy.StartsWith("swiss-", StringComparison.Ordinal));
                    }
                }
            }
            catch (Exception ex)
            {
                Console.WriteLine($"[OsmRoadClassifier] Background classification error for {routeIdCopy}: {ex.Message}");
            }
            finally
            {
                osmClassifyInFlight.TryRemove(routeIdCopy, out _);
            }
        });
    }

    return Results.Json(new { route }, AlpenJson.Options);
});

app.MapPost("/api/routes/{id}/classify-roads", async (
    string id,
    AppDatabase database,
    OsmRoadClassifierService osmClassifier,
    CancellationToken ct) =>
{
    var route = database.GetRoute(id);
    if (route == null) return Results.NotFound(new { error = "Route not found" });
    int matched = await osmClassifier.ClassifyRouteAsync(route, ct);
    if (matched > 0)
    {
        database.SaveRoute(route, route.Id.StartsWith("swiss-", StringComparison.Ordinal));
    }
    return Results.Json(new { routeId = route.Id, osmRoadClassified = route.OsmRoadClassified ?? false, matched }, AlpenJson.Options);
});

app.MapGet("/api/routes/{id}/buildings", (string id, AppDatabase database) =>
{
    var route = database.GetRoute(id);
    if (route == null) return Results.NotFound(new { error = "Route not found" });
    // Swiss routes stream official swisstopo swissBUILDINGS3D 3D Tiles directly
    return Results.Json(new { buildings = Array.Empty<BuildingFootprint>(), source = "swiss3d" }, AlpenJson.Options);
});

// Phase B2 Heavy-Compute Binary Terrain Endpoint: decodes Quantized Mesh + 4-pass conforming corridor carving + normals in C#!
app.MapGet("/api/routes/{id}/terrain/{z:int}/{x:int}/{y:int}.mesh", async (
    string id,
    int z,
    int x,
    int y,
    string? tier,
    TerrainTileService terrainSvc,
    CancellationToken ct) =>
{
    var normalizedTier = tier is "core" or "near" or "far" ? tier : "core";
    var bytes = await terrainSvc.GetCarvedTerrainMeshAsync(id, z, x, y, normalizedTier, ct);
    if (bytes == null) return Results.NotFound();
    return Results.File(bytes, "application/octet-stream");
});

// Phase B3 Heavy-Compute Binary MVT Bundle Endpoint: decodes & rasterizes swisstopo base.vt z=14 tiles in C#!
app.MapGet("/api/routes/{id}/vector-pack.bin", async (
    string id,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var bytes = await vectorSvc.GetRouteVectorBundleAsync(id, ct);
    if (bytes == null) return Results.NotFound();
    return Results.File(bytes, "application/octet-stream");
});

// Option 2 UE 5.9 Real Swiss World Data: forest tree placements, roadside foliage & surrounding junctions
app.MapGet("/api/routes/{id}/ue5-scene", async (
    string id,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var payload = await vectorSvc.GetUe5SceneAsync(id, ct);
    if (payload == null) return Results.NotFound();
    return Results.Json(payload, AlpenJson.Options);
});

// High-density streaming 2D Swiss forest grid centered around the rider's current distanceM (0 dilution on 65-150km routes!)
app.MapGet("/api/routes/{id}/ue5-forest", async (
    string id,
    double? distM,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var payload = await vectorSvc.GetUe5ForestChunkAsync(id, distM ?? 0.0, ct);
    if (payload == null) return Results.NotFound();
    return Results.Json(payload, AlpenJson.Options);
});

// Compact UE5 route endpoint served over localhost HTTP (eliminates WebSocket frame size limits for 140-500km routes!)
app.MapGet("/api/routes/{id}/ue5-route", async (string id, AppDatabase database, SwissVectorService vectorSvc, CancellationToken ct) =>
{
    var route = database.GetRoute(id);
    if (route == null || route.Stations.Count == 0)
        return Results.NotFound(new { error = "Route not found" });

    // Start CesiumGeoreference right at Station[0] (0,0,0); UE5's 4km dynamic floating origin rebases automatically along 140km+ tours!
    double originLat = route.Stations[0].Lat;
    double originLon = route.Stations[0].Lon;
    double originEle = Math.Round(route.Stations[0].ElevationM, 2);

    var landcover = await vectorSvc.ComputeStationRoadsideLandcoverAsync(route, ct);

    return Results.Json(new
    {
        type = "route_loaded",
        routeId = route.Id,
        name = route.Name,
        isSwiss = route.IsSwiss,
        totalDistanceM = route.TotalDistanceM,
        totalAscentM = route.TotalAscentM,
        stationSpacingM = route.StationSpacingM,
        originLat,
        originLon,
        originElevationM = originEle,
        stations = route.Stations.Select((s, idx) => new
        {
            d = Math.Round(s.DistanceM, 1),
            lat = Math.Round(s.Lat, 7),
            lon = Math.Round(s.Lon, 7),
            ele = Math.Round(s.ElevationM, 2),
            hdg = Math.Round(s.HeadingRad, 4),
            w = Math.Round(s.RoadWidthM, 2),
            surf = s.Surface,
            str = s.Structure,
            cls = string.IsNullOrEmpty(s.RoadClass) ? (s.RoadWidthM >= 5.3 ? "secondary" : "minor") : s.RoadClass,
            lanes = s.Lanes ?? (s.RoadWidthM >= 5.3 ? 2 : 1),
            lcL = idx < landcover.Length ? landcover[idx].LeftMask : (byte)0,
            lcR = idx < landcover.Length ? landcover[idx].RightMask : (byte)0,
        }),
    }, AlpenJson.Options);
});

// Zero-hitch ARF1 binary forest chunk (16B header + 32B/tree with pre-computed DTM2 heights!)
app.MapGet("/api/routes/{id}/ue5-forest-bin", async (
    string id,
    double? distM,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var bytes = await vectorSvc.GetUe5ForestChunkBinaryAsync(id, distM ?? 0.0, ct);
    if (bytes == null) return Results.NotFound();
    return Results.File(bytes, "application/octet-stream");
});

// Rolling 7x7 MVT (~12km x 12km) 3D lake & river water chunk with exact swisstopo DTM2 lake levels!
app.MapGet("/api/routes/{id}/ue5-water", async (
    string id,
    double? distM,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var payload = await vectorSvc.GetUe5WaterChunkAsync(id, distM ?? 0.0, ct);
    if (payload == null) return Results.NotFound();
    return Results.Json(payload, AlpenJson.Options);
});

// Official swisstopo MVT GIS landcover RGB PNG overlay for UE 5.9 Cesium M_SwissTerrainDetail (Overlay1)
app.MapGet("/api/landcover/{z:int}/{x:int}/{y:int}.png", async (
    HttpContext ctx,
    int z,
    int x,
    int y,
    SwissVectorService vectorSvc,
    CancellationToken ct) =>
{
    var png = await vectorSvc.GetLandcoverMaskPngAsync(z, x, y, ct);
    ctx.Response.Headers.CacheControl = "public, max-age=86400";
    return Results.File(png, "image/png");
});

// Automated route-integrity validation endpoint (DTM2 verification, OSM classes, grade sanity, duplicate check)
app.MapGet("/api/routes/{id}/validate", (string id, AppDatabase database) =>
{
    var route = database.GetRoute(id);
    if (route == null) return Results.NotFound(new { error = "Route not found" });
    var st = route.Stations;
    int duplicateConsecutive = 0;
    int invalidWidths = 0;
    int missingClasses = 0;
    double maxGrade = 0.0;
    double maxStepM = 0.0;
    for (int i = 0; i < st.Count; i++)
    {
        if (st[i].RoadWidthM < 1.5 || st[i].RoadWidthM > 18.0) invalidWidths++;
        if (string.IsNullOrEmpty(st[i].RoadClass)) missingClasses++;
        if (i > 0)
        {
            double dd = st[i].DistanceM - st[i - 1].DistanceM;
            double dz = Math.Abs(st[i].ElevationM - st[i - 1].ElevationM);
            if (dd < 0.05) duplicateConsecutive++;
            if (dz > maxStepM) maxStepM = dz;
            if (dd >= 1.0) maxGrade = Math.Max(maxGrade, dz / dd);
        }
    }
    bool passed = st.Count >= 2 && duplicateConsecutive == 0 && invalidWidths == 0 && (!route.IsSwiss || route.Dtm2Verified == true) && maxGrade <= 0.30;
    return Results.Json(new
    {
        routeId = route.Id,
        name = route.Name,
        stationCount = st.Count,
        isSwiss = route.IsSwiss,
        dtm2Verified = route.Dtm2Verified ?? false,
        osmRoadClassified = route.OsmRoadClassified ?? false,
        duplicateConsecutive,
        invalidWidths,
        missingClasses,
        maxStepM = Math.Round(maxStepM, 2),
        maxGradePct = Math.Round(maxGrade * 100.0, 1),
        passed,
    }, AlpenJson.Options);
});

// Phase B4 Ride Recording & Official Garmin .FIT / .GPX Export Endpoints
app.MapGet("/api/rides", (AppDatabase database) => Results.Json(new
{
    rides = database.ListRides(),
}, AlpenJson.Options));

app.MapPost("/api/rides", async (HttpRequest req, AppDatabase database, CancellationToken ct) =>
{
    var ride = await JsonSerializer.DeserializeAsync<RideSession>(req.Body, AlpenJson.Options, ct);
    if (ride == null || ride.Samples.Count == 0)
        return Results.BadRequest(new { error = "Ride session must contain at least one sample." });

    if (string.IsNullOrWhiteSpace(ride.Id))
        ride.Id = $"ride-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}-{Random.Shared.Next(1000, 9999)}";
    if (ride.StartedAtUnixMs <= 0)
        ride.StartedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

    // Recompute authoritative summary stats from samples on the server
    double sumPower = 0, maxPower = 0, sumCad = 0, sumHr = 0, ascent = 0;
    int hrCount = 0;
    for (int i = 0; i < ride.Samples.Count; i++)
    {
        var s = ride.Samples[i];
        sumPower += s.PowerW;
        if (s.PowerW > maxPower) maxPower = s.PowerW;
        sumCad += s.CadenceRpm;
        if (s.HeartRateBpm.HasValue && s.HeartRateBpm.Value > 20)
        {
            sumHr += s.HeartRateBpm.Value;
            hrCount++;
        }
        if (i > 0)
        {
            double dEle = s.ElevationM - ride.Samples[i - 1].ElevationM;
            if (dEle > 0) ascent += dEle;
        }
    }
    ride.DurationSec = Math.Max(ride.DurationSec, ride.Samples[^1].ElapsedSec);
    ride.TotalDistanceM = Math.Max(ride.TotalDistanceM, ride.Samples[^1].DistanceM);
    ride.TotalAscentM = ascent;
    ride.AvgPowerW = sumPower / ride.Samples.Count;
    ride.MaxPowerW = maxPower;
    ride.AvgCadenceRpm = sumCad / ride.Samples.Count;
    ride.AvgSpeedKmh = ride.DurationSec > 0.5 ? (ride.TotalDistanceM / ride.DurationSec) * 3.6 : 0;
    ride.AvgHeartRateBpm = hrCount > 0 ? sumHr / hrCount : null;

    database.SaveRide(ride);
    return Results.Created($"/api/rides/{ride.Id}", new { ride });
});

app.MapGet("/api/rides/{id}/export.fit", (string id, AppDatabase database) =>
{
    var ride = database.GetRide(id);
    if (ride == null) return Results.NotFound(new { error = "Ride not found" });
    var fitBytes = ActivityExporter.ExportFit(ride);
    var safeName = string.Concat(ride.RouteName.Where(c => char.IsLetterOrDigit(c) || c is '-' or '_'));
    if (string.IsNullOrEmpty(safeName)) safeName = ride.Id;
    return Results.File(fitBytes, "application/octet-stream", $"AlpenRide_{safeName}.fit");
});

app.MapGet("/api/rides/{id}/export.gpx", (string id, AppDatabase database) =>
{
    var ride = database.GetRide(id);
    if (ride == null) return Results.NotFound(new { error = "Ride not found" });
    var gpxXml = ActivityExporter.ExportGpx(ride);
    var safeName = string.Concat(ride.RouteName.Where(c => char.IsLetterOrDigit(c) || c is '-' or '_'));
    if (string.IsNullOrEmpty(safeName)) safeName = ride.Id;
    return Results.File(Encoding.UTF8.GetBytes(gpxXml), "application/gpx+xml", $"AlpenRide_{safeName}.gpx");
});

app.MapDelete("/api/rides/{id}", (string id, AppDatabase database) =>
{
    return database.DeleteRide(id)
        ? Results.Json(new { deleted = true, id }, AlpenJson.Options)
        : Results.NotFound(new { error = "Ride not found" });
});

app.MapPost("/api/routes/import", async (
    HttpRequest req,
    AppDatabase database,
    RoadSnapService roadSnap,
    SwisstopoElevationService eleService,
    SwissVectorService vectorSvc,
    OsmRoadClassifierService osmClassifier,
    TerrainTileService terrainSvc,
    CancellationToken ct) =>
{
    var body = await JsonSerializer.DeserializeAsync<ImportRouteRequest>(req.Body, AlpenJson.Options, ct);
    if (body == null || string.IsNullOrWhiteSpace(body.GpxXml) || body.GpxXml.Length < 20)
        return Results.BadRequest(new { error = "Invalid GPX import payload" });

    var sw = System.Diagnostics.Stopwatch.StartNew();
    var parsed = GpxAndRouteBuilder.ParseGpxXml(body.GpxXml);
    var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(body.GpxXml)))[..12].ToLowerInvariant();
    var id = $"route-{hash}";

    if (body.SkipOsmEnrichment != true)
    {
        var (snappedPts, snappedCount) = await roadSnap.SnapGpxPointsAsync(parsed.Points, ct);
        if (snappedCount > 0)
        {
            parsed = parsed with { Points = snappedPts };
        }
    }

    var route = GpxAndRouteBuilder.BuildRoutePackage(
        parsed,
        id: id,
        nameOverride: body.Name,
        region: body.Region,
        stationSpacingM: body.StationSpacingM ?? 10.0);
    // Mark RoadSnapped=true once snapping was attempted so GET /api/routes/{id} returns immediately from SQLite
    if (body.SkipOsmEnrichment != true) route.RoadSnapped = true;

    int osmMatchedStations = 0;
    if (body.SkipOsmEnrichment != true && route.IsSwiss)
    {
        var mvtRoads = await vectorSvc.GetRoadPolylinesForRouteAsync(route, ct);
        SwissRoadAligner.AlignRouteToMvtRoads(route, mvtRoads);
    }

    int cacheHits = 0, fetched = 0, fallback = 0;
    if (route.IsSwiss && body.SkipElevationFetch != true)
    {
        var eleRes = await eleService.SampleElevationsAsync(
            route.Stations.Select(s => (s.East, s.North, s.ElevationM)).ToList(), ct);
        cacheHits = eleRes.CacheHits;
        fetched = eleRes.Fetched;
        fallback = eleRes.Fallback;

        var smooth = GpxAndRouteBuilder.SavitzkyGolaySmooth(eleRes.Elevations, 5);
        double minE = double.PositiveInfinity, maxE = double.NegativeInfinity, asc = 0, desc = 0;
        for (int i = 0; i < route.Stations.Count; i++)
        {
            double e = smooth[i];
            route.Stations[i].ElevationM = e;
            if (e < minE) minE = e;
            if (e > maxE) maxE = e;
            if (i > 0) { var d = e - smooth[i - 1]; if (d > 0) asc += d; else desc += -d; }
            int p = Math.Max(0, i - 1), nx = Math.Min(route.Stations.Count - 1, i + 1);
            double dd = route.Stations[nx].DistanceM - route.Stations[p].DistanceM;
            route.Stations[i].Grade = dd > 1e-4 ? Math.Clamp((smooth[nx] - smooth[p]) / dd, -0.30, 0.30) : 0;
        }
        route.MinElevationM = minE;
        route.MaxElevationM = maxE;
        route.TotalAscentM = asc;
        route.TotalDescentM = desc;
        route.OriginLV95.Elevation = route.Stations[0].ElevationM;
        GpxAndRouteBuilder.SanitizeRouteElevations(route);
        GpxAndRouteBuilder.DeduplicateSharedRoadStations(route.Stations);
        if (fallback == 0) route.Dtm2Verified = true;
    }

    database.SaveRoute(route, isBundled: false);
    terrainSvc.InvalidateRoute(route.Id);
    sw.Stop();
    Console.WriteLine($"[RouteImport] Imported '{route.Name}' ({route.TotalDistanceM / 1000.0:F1} km, {route.Stations.Count} st) in {sw.ElapsedMilliseconds}ms (eleHits={cacheHits}, eleFetched={fetched}, fallback={fallback})");

    // Never block GPX import on slow/rate-limited public Overpass API: enrich OSM lane/surface tags asynchronously in background!
    if (body.SkipOsmEnrichment != true && osmClassifyInFlight.TryAdd(route.Id, 1))
    {
        var routeIdCopy = route.Id;
        _ = Task.Run(async () =>
        {
            try
            {
                var bgRoute = database.GetRoute(routeIdCopy);
                if (bgRoute != null && bgRoute.OsmRoadClassified != true)
                {
                    int matched = await osmClassifier.ClassifyRouteAsync(bgRoute, CancellationToken.None);
                    if (matched > 0 && database.GetRoute(routeIdCopy) != null)
                    {
                        database.SaveRoute(bgRoute, isBundled: false);
                    }
                }
            }
            catch { }
            finally
            {
                osmClassifyInFlight.TryRemove(routeIdCopy, out _);
            }
        });
    }

    return Results.Created($"/api/routes/{route.Id}", new
    {
        route,
        diagnostics = new
        {
            durationMs = Math.Round(sw.Elapsed.TotalMilliseconds, 1),
            elevationCacheHits = cacheHits,
            elevationFetchedFromApi = fetched,
            elevationFallbackUsed = fallback,
            osmCacheHit = false,
            osmMatchedStations,
            warnings = Array.Empty<string>(),
        },
    });
});

app.MapDelete("/api/routes/{id}", (string id, AppDatabase database) =>
{
    var existing = database.GetRoute(id);
    if (existing == null) return Results.NotFound(new { error = "Route not found" });
    if (!database.DeleteRoute(id)) return Results.BadRequest(new { error = "Bundled Swiss routes cannot be deleted" });
    return Results.Json(new { deleted = true, id }, AlpenJson.Options);
});

app.MapGet("/api/weather/presets", () => Results.Json(new
{
    presets = WeatherService.Presets,
}, AlpenJson.Options));

app.MapGet("/api/weather", async (
    double lat,
    double lon,
    double? elevation,
    WeatherService weatherSvc,
    CancellationToken ct) =>
{
    var (weather, cacheHit, source) = await weatherSvc.GetLiveWeatherAsync(lat, lon, elevation ?? 1000.0, ct);
    return Results.Json(new { weather, cacheHit, source }, AlpenJson.Options);
});

app.MapGet("/api/tiles/{layer}/{z:int}/{x:int}/{y:int}", async (
    string layer,
    int z,
    int x,
    int y,
    TileProxyService tileSvc,
    HttpResponse response,
    CancellationToken ct) =>
{
    var tile = await tileSvc.GetTileAsync(layer, z, x, y, ct);
    if (!tile.HasValue) return Results.NotFound();
    response.Headers.CacheControl = "public, max-age=604800";
    return Results.File(tile.Value.Data, tile.Value.ContentType);
});

if (!string.IsNullOrWhiteSpace(webDistDir) && File.Exists(Path.Combine(webDistDir, "index.html")))
{
    var indexHtmlPath = Path.Combine(webDistDir, "index.html");
    app.MapFallback(async context =>
    {
        if (context.Request.Path.StartsWithSegments("/api"))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            await context.Response.WriteAsJsonAsync(new { error = "API endpoint not found" });
            return;
        }
        context.Response.ContentType = "text/html; charset=utf-8";
        await context.Response.SendFileAsync(indexHtmlPath);
    });
}

if (!lanMode)
{
    app.Urls.Add($"http://{bindHost}:{httpPort}");
}
else if (lanCert != null)
{
    Console.WriteLine("======================================================================");
    Console.WriteLine("  AlpenRide LAN Workstation Host (WebGPU + Web Bluetooth HTTPS Ready)");
    Console.WriteLine("======================================================================");
    foreach (var ip in lanCert.LanIpv4Addresses)
    {
        Console.WriteLine($"  Laptop URL (HTTPS): https://{ip}:{httpsPort}/");
    }
    Console.WriteLine($"  Hostname URL:       https://{lanCert.Hostname}:{httpsPort}/");
    Console.WriteLine($"  Localhost URL:      https://127.0.0.1:{httpsPort}/");
    if (lanCert.LanIpv4Addresses.Count > 0)
    {
        Console.WriteLine($"  Cert Download:      http://{lanCert.LanIpv4Addresses[0]}:{httpPort}/api/cert");
    }
    Console.WriteLine($"  Frontend Static:    {webDistDir ?? "(not built — run npm run build --workspace=@swiss-cycling/web)"}");
    Console.WriteLine("======================================================================");
}

app.Run();

public sealed class ImportRouteRequest
{
    public string GpxXml { get; set; } = string.Empty;
    public string? Name { get; set; }
    public string? Region { get; set; }
    public double? StationSpacingM { get; set; }
    public bool? SkipElevationFetch { get; set; }
    public bool? SkipOsmEnrichment { get; set; }
}

// Expose Program for WebApplicationFactory integration tests
public partial class Program { }
