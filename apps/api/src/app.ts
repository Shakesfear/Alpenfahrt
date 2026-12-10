import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import {
  buildRoutePackage,
  deduplicateSharedRoadStations,
  savitzkyGolaySmooth,
} from '@swiss-cycling/geo';
import { z } from 'zod';
import { AppDatabase } from './db/database.js';
import { seedBundledSwissRoutes } from './routes/bundledRoutes.js';
import { OsmBuildingService } from './services/osmBuildingService.js';
import { OverpassEnricher } from './services/overpassEnricher.js';
import { RoadSnapService } from './services/roadSnapService.js';
import { RouteConditioner } from './services/routeConditioner.js';
import {
  SwisstopoElevationService,
  type FetchLike,
} from './services/swisstopoElevation.js';
import { WeatherService } from './services/weatherService.js';

export interface CreateAppOptions {
  dbPath?: string;
  fetchFn?: FetchLike;
  logger?: boolean;
  seedBundledRoutes?: boolean;
  /** Hydrate bundled routes against live swissALTI3D once on first fetch (enabled in live server) */
  hydrateBundledElevations?: boolean;
}

const ImportRouteBodySchema = z.object({
  gpxXml: z.string().min(20).max(15_000_000),
  name: z.string().min(1).max(120).optional(),
  region: z.string().min(1).max(120).optional(),
  stationSpacingM: z.number().min(2).max(50).optional(),
  skipElevationFetch: z.boolean().optional(),
  skipOsmEnrichment: z.boolean().optional(),
});

const WeatherQuerySchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lon: z.coerce.number().min(-180).max(180),
  elevation: z.coerce.number().min(-500).max(6000).optional(),
});

export interface AppInstance {
  app: FastifyInstance;
  db: AppDatabase;
  close: () => Promise<void>;
}

export async function createApp(options: CreateAppOptions = {}): Promise<AppInstance> {
  const db = new AppDatabase(options.dbPath ?? ':memory:');
  if (options.seedBundledRoutes !== false) {
    seedBundledSwissRoutes(db);
  }

  const elevationOpts = options.fetchFn ? { fetchFn: options.fetchFn } : {};
  const elevationService = new SwisstopoElevationService(db, elevationOpts);
  const overpassEnricher = new OverpassEnricher(db, elevationOpts);
  const roadSnapService = new RoadSnapService(elevationOpts);
  const osmBuildingService = new OsmBuildingService(db, elevationService, elevationOpts);
  const routeConditioner = new RouteConditioner(
    db,
    elevationService,
    overpassEnricher,
    roadSnapService,
  );
  const weatherService = new WeatherService(db, elevationOpts);

  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: 16 * 1024 * 1024, // 16 MB for large GPX files
  });

  await app.register(cors, {
    origin: true,
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    service: '@swiss-cycling/api',
    cache: db.getCacheStats(),
  }));

  app.get('/api/routes', async () => ({
    routes: db.listRoutes(),
  }));

  const hydratedRouteIds = new Set<string>();

  app.get<{ Params: { id: string } }>('/api/routes/:id', async (req, reply) => {
    let route = db.getRoute(req.params.id);
    if (!route) {
      return reply.code(404).send({ error: 'Route not found' });
    }

    // Align Swiss routes to real OSM road centerlines + exact swissALTI3D elevations + single-road deduplication once and cache in SQLite
    const needsRoadSnap = route.roadSnapped !== true;
    if (
      options.hydrateBundledElevations &&
      route.isSwiss &&
      (!hydratedRouteIds.has(route.id) || needsRoadSnap)
    ) {
      hydratedRouteIds.add(route.id);

      if (needsRoadSnap) {
        const isBundled = route.id.startsWith('swiss-');
        let snappedPts = null;
        if (isBundled) {
          // Route start -> midpoint -> summit cleanly along real paved Swiss pass roads
          const firstSt = route.stations[0]!;
          const midSt = route.stations[Math.floor(route.stations.length * 0.5)]!;
          const lastSt = route.stations[route.stations.length - 1]!;
          const wps = [
            { lat: firstSt.lat, lon: firstSt.lon, elevationM: firstSt.elevationM },
            ...(route.id === 'swiss-gotthard-tremola' || route.id === 'swiss-albula-bergun'
              ? [{ lat: midSt.lat, lon: midSt.lon, elevationM: midSt.elevationM }]
              : []),
            { lat: lastSt.lat, lon: lastSt.lon, elevationM: lastSt.elevationM },
          ];
          const prefer = route.id === 'swiss-gotthard-tremola' ? 'cycling' : 'driving';
          snappedPts = await roadSnapService.routeWaypointsOnRoads(wps, prefer);
        } else {
          const snapRes = await roadSnapService.snapGpxPointsToRoads(
            route.stations.map((s) => ({ lat: s.lat, lon: s.lon, elevationM: s.elevationM })),
          );
          if (snapRes.snappedChunks > 0) snappedPts = snapRes.points;
        }

        if (snappedPts && snappedPts.length >= 2) {
          const oldStations = route.stations;
          const rebuilt = buildRoutePackage(
            {
              name: route.name,
              ...(route.description ? { description: route.description } : {}),
              points: snappedPts,
            },
            {
              id: route.id,
              name: route.name,
              ...(route.region ? { region: route.region } : {}),
              stationSpacingM: route.stationSpacingM,
            },
          );
          // Preserve road surface, tunnel/gallery/bridge & placeName tags by route progress fraction
          const newTotal = Math.max(1, rebuilt.totalDistanceM);
          for (const st of rebuilt.stations) {
            const frac = st.distanceM / newTotal;
            const oldIdx = Math.min(
              oldStations.length - 1,
              Math.max(0, Math.round(frac * (oldStations.length - 1))),
            );
            const src = oldStations[oldIdx]!;
            st.surface = src.surface;
            st.structure = src.structure;
            st.roadWidthM = src.roadWidthM;
            if (src.placeName) st.placeName = src.placeName;
          }
          rebuilt.roadSnapped = true;
          route = rebuilt;
        } else {
          route.roadSnapped = true;
        }
      }

      const eleRes = await elevationService.sampleElevations(
        route.stations.map((s) => ({
          east: s.east,
          north: s.north,
          fallbackElevationM: s.elevationM,
        })),
      );
      if (eleRes.fetchedFromApi > 0 || eleRes.cacheHits > 0) {
        const smoothed = savitzkyGolaySmooth(eleRes.elevations, 11);
        let minEle = Infinity;
        let maxEle = -Infinity;
        let ascent = 0;
        let descent = 0;
        for (let i = 0; i < route.stations.length; i++) {
          const e = smoothed[i]!;
          route.stations[i]!.elevationM = e;
          if (e < minEle) minEle = e;
          if (e > maxEle) maxEle = e;
          if (i > 0) {
            const diff = e - smoothed[i - 1]!;
            if (diff > 0) ascent += diff;
            else descent += -diff;
          }
          const prevIdx = Math.max(0, i - 1);
          const nextIdx = Math.min(route.stations.length - 1, i + 1);
          const dd = route.stations[nextIdx]!.distanceM - route.stations[prevIdx]!.distanceM;
          const de = smoothed[nextIdx]! - smoothed[prevIdx]!;
          route.stations[i]!.grade = dd > 1e-4 ? Math.max(-0.28, Math.min(0.28, de / dd)) : 0;
        }
        route.minElevationM = minEle;
        route.maxElevationM = maxEle;
        route.totalAscentM = ascent;
        route.totalDescentM = descent;
        route.originLV95.elevation = route.stations[0]!.elevationM;
      }
      deduplicateSharedRoadStations(route.stations);
      db.saveRoute(route, route.id.startsWith('swiss-'));
    }

    return { route };
  });

  app.get<{ Params: { id: string } }>('/api/routes/:id/buildings', async (req, reply) => {
    const route = db.getRoute(req.params.id);
    if (!route) {
      return reply.code(404).send({ error: 'Route not found' });
    }
    const result = await osmBuildingService.getBuildingsForRoute(route);
    return result;
  });

  app.delete<{ Params: { id: string } }>('/api/routes/:id', async (req, reply) => {
    const existing = db.getRoute(req.params.id);
    if (!existing) {
      return reply.code(404).send({ error: 'Route not found' });
    }
    const deleted = db.deleteRoute(req.params.id);
    if (!deleted) {
      return reply.code(400).send({ error: 'Bundled Swiss routes cannot be deleted' });
    }
    return { deleted: true, id: req.params.id };
  });

  app.post('/api/routes/import', async (req, reply) => {
    const parsedBody = ImportRouteBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      return reply.code(400).send({
        error: 'Invalid GPX import payload',
        details: parsedBody.error.flatten(),
      });
    }

    try {
      const condOpts: Parameters<RouteConditioner['conditionGpx']>[1] = {};
      if (parsedBody.data.name !== undefined) condOpts.name = parsedBody.data.name;
      if (parsedBody.data.region !== undefined) condOpts.region = parsedBody.data.region;
      if (parsedBody.data.stationSpacingM !== undefined) {
        condOpts.stationSpacingM = parsedBody.data.stationSpacingM;
      }
      if (parsedBody.data.skipElevationFetch !== undefined) {
        condOpts.skipElevationFetch = parsedBody.data.skipElevationFetch;
      }
      if (parsedBody.data.skipOsmEnrichment !== undefined) {
        condOpts.skipOsmEnrichment = parsedBody.data.skipOsmEnrichment;
      }

      const result = await routeConditioner.conditionGpx(parsedBody.data.gpxXml, condOpts);
      return reply.code(201).send(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to parse GPX route';
      return reply.code(422).send({ error: message });
    }
  });

  app.get('/api/weather/presets', async () => ({
    presets: weatherService.getPresets(),
  }));

  app.get('/api/weather', async (req, reply) => {
    const parsedQuery = WeatherQuerySchema.safeParse(req.query);
    if (!parsedQuery.success) {
      return reply.code(400).send({
        error: 'Invalid weather query parameters (lat, lon required)',
        details: parsedQuery.error.flatten(),
      });
    }

    const result = await weatherService.getLiveWeather(
      parsedQuery.data.lat,
      parsedQuery.data.lon,
      parsedQuery.data.elevation,
    );
    return result;
  });

  // Cached 2D mini-map tile proxy (OpenStreetMap + swisstopo Landeskarte) with compliant User-Agent
  const tileFetch = options.fetchFn ?? fetch;
  const TILE_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

  app.get<{ Params: { layer: string; z: string; x: string; y: string } }>(
    '/api/tiles/:layer/:z/:x/:y',
    async (req, reply) => {
      const { layer } = req.params;
      const z = Number.parseInt(req.params.z, 10);
      const x = Number.parseInt(req.params.x, 10);
      const y = Number.parseInt(req.params.y, 10);

      if (
        (layer !== 'osm' && layer !== 'swisstopo') ||
        !Number.isInteger(z) ||
        !Number.isInteger(x) ||
        !Number.isInteger(y) ||
        z < 0 ||
        z > 18 ||
        x < 0 ||
        y < 0
      ) {
        return reply.code(400).send({ error: 'Invalid tile parameters' });
      }

      const tileKey = `${layer}/${z}/${x}/${y}`;
      const cached = db.getMapTile(tileKey);
      if (cached) {
        return reply
          .header('Content-Type', cached.contentType)
          .header('Cache-Control', 'public, max-age=604800')
          .send(Buffer.from(cached.data));
      }

      const upstreamUrls =
        layer === 'swisstopo'
          ? [
              `https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-farbe/default/current/3857/${z}/${x}/${y}.jpeg`,
            ]
          : [
              `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
              `https://a.basemaps.cartocdn.com/rastertiles/voyager/${z}/${x}/${y}.png`,
            ];

      for (const upstream of upstreamUrls) {
        try {
          const res = await tileFetch(upstream, {
            headers: {
              'User-Agent': 'AlpenRideSwissCyclingSim/1.0 (https://github.com/alpenride-local)',
              Accept: 'image/png,image/jpeg,image/*;q=0.9',
            },
            signal: AbortSignal.timeout(7000),
          });
          if (!res.ok) continue;

          const contentType = res.headers.get('content-type') ?? (layer === 'swisstopo' ? 'image/jpeg' : 'image/png');
          const bytes = new Uint8Array(await res.arrayBuffer());
          if (bytes.byteLength < 64) continue;

          db.putMapTile(tileKey, contentType, bytes, TILE_CACHE_TTL_MS);
          return reply
            .header('Content-Type', contentType)
            .header('Cache-Control', 'public, max-age=604800')
            .send(Buffer.from(bytes));
        } catch {
          // Try next mirror
        }
      }

      return reply.code(502).send({ error: 'Failed to fetch map tile' });
    },
  );

  return {
    app,
    db,
    close: async () => {
      await app.close();
      db.close();
    },
  };
}
