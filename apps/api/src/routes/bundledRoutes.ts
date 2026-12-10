import { buildRoutePackage, type RawGpxPoint } from '@swiss-cycling/geo';
import type {
  RoutePackage,
  StructureType,
  SurfaceType,
} from '@swiss-cycling/shared';
import type { AppDatabase } from '../db/database.js';

interface SegmentOverride {
  startFrac: number;
  endFrac: number;
  surface?: SurfaceType;
  structure?: StructureType;
  roadWidthM?: number;
  placeName?: string;
}

interface BundledRouteSpec {
  id: string;
  name: string;
  region: string;
  description: string;
  defaultSurface: SurfaceType;
  defaultRoadWidthM: number;
  waypoints: RawGpxPoint[];
  overrides: SegmentOverride[];
}

/**
 * 4 curated iconic Swiss alpine climbs along authentic WGS84 pass corridors,
 * pre-enriched with cobblestone, tunnel, gallery, and bridge segments so riders can
 * immediately test physics, swisstopo 3D terrain, and Tacx NEO Road Feel offline.
 */
const BUNDLED_SPECS: BundledRouteSpec[] = [
  {
    id: 'swiss-gotthard-tremola',
    name: 'St. Gotthard Pass — Via Tremola',
    region: 'Ticino (Airolo → Passo del San Gottardo)',
    description:
      'Historic 19th-century alpine monument road featuring 24 iconic granite cobblestone hairpins (triggers Tacx NEO Road Feel) and stone galleries climbing to 2,091 m.',
    defaultSurface: 'asphalt',
    defaultRoadWidthM: 4.8,
    waypoints: [
      { lat: 46.5286, lon: 8.6095, elevationM: 1175 }, // Airolo
      { lat: 46.5322, lon: 8.6012, elevationM: 1245 },
      { lat: 46.5356, lon: 8.5948, elevationM: 1320 },
      { lat: 46.5382, lon: 8.5872, elevationM: 1410 },
      { lat: 46.5408, lon: 8.5815, elevationM: 1485 }, // Motto Bartola
      { lat: 46.5435, lon: 8.5778, elevationM: 1560 }, // Tremola cobbles begin
      { lat: 46.5458, lon: 8.5752, elevationM: 1625 }, // Switchback 1
      { lat: 46.5451, lon: 8.5784, elevationM: 1665 }, // Switchback 2
      { lat: 46.5476, lon: 8.5762, elevationM: 1715 }, // Switchback 3
      { lat: 46.5469, lon: 8.5792, elevationM: 1755 }, // Switchback 4
      { lat: 46.5494, lon: 8.5765, elevationM: 1805 }, // Switchback 5
      { lat: 46.5488, lon: 8.5795, elevationM: 1845 }, // Switchback 6
      { lat: 46.5514, lon: 8.5758, elevationM: 1905 }, // Val Tremola upper hairpins
      { lat: 46.5528, lon: 8.5724, elevationM: 1965 },
      { lat: 46.5546, lon: 8.5698, elevationM: 2030 },
      { lat: 46.5564, lon: 8.5665, elevationM: 2091 }, // Passo del San Gottardo Hospice
    ],
    overrides: [
      { startFrac: 0.0, endFrac: 0.28, surface: 'asphalt', roadWidthM: 6.0, placeName: 'Airolo — Strada del Gottardo' },
      { startFrac: 0.28, endFrac: 0.34, surface: 'asphalt', structure: 'gallery', roadWidthM: 5.5, placeName: 'Galleria Motto Bartola' },
      { startFrac: 0.34, endFrac: 0.96, surface: 'cobblestone', roadWidthM: 4.4, placeName: 'Via Tremola (Granite Cobbles)' },
      { startFrac: 0.96, endFrac: 1.0, surface: 'cobblestone', roadWidthM: 6.0, placeName: 'Passo del San Gottardo (2091 m)' },
    ],
  },
  {
    id: 'swiss-furka-east',
    name: 'Furka Pass — East Ascent (Realp)',
    region: 'Uri / Valais (Realp → Furkapass)',
    description:
      'High-altitude Swiss classic rising from the Ursern valley at Realp past Tiefenbach to 2,429 m, showcasing dramatic thin-air physics and sweeping hairpin vistas.',
    defaultSurface: 'asphalt',
    defaultRoadWidthM: 6.0,
    waypoints: [
      { lat: 46.5992, lon: 8.5028, elevationM: 1538 }, // Realp
      { lat: 46.5968, lon: 8.4915, elevationM: 1610 },
      { lat: 46.5934, lon: 8.4812, elevationM: 1695 },
      { lat: 46.5902, lon: 8.4718, elevationM: 1785 },
      { lat: 46.5886, lon: 8.4622, elevationM: 1875 }, // Galenstock view
      { lat: 46.5864, lon: 8.4545, elevationM: 1965 },
      { lat: 46.5842, lon: 8.4488, elevationM: 2045 },
      { lat: 46.5818, lon: 8.4435, elevationM: 2106 }, // Tiefenbach
      { lat: 46.5784, lon: 8.4368, elevationM: 2185 },
      { lat: 46.5758, lon: 8.4312, elevationM: 2255 },
      { lat: 46.5764, lon: 8.4264, elevationM: 2310 }, // Upper switchback
      { lat: 46.5742, lon: 8.4212, elevationM: 2375 },
      { lat: 46.5725, lon: 8.415, elevationM: 2429 }, // Furkapass Summit
    ],
    overrides: [
      { startFrac: 0.0, endFrac: 0.12, placeName: 'Realp — Furkastrasse' },
      { startFrac: 0.42, endFrac: 0.46, structure: 'bridge', roadWidthM: 5.8, placeName: 'Sidelenbach Bridge' },
      { startFrac: 0.55, endFrac: 0.65, placeName: 'Tiefenbach (2106 m)' },
      { startFrac: 0.94, endFrac: 1.0, placeName: 'Furkapass (2429 m)' },
    ],
  },
  {
    id: 'swiss-albula-bergun',
    name: 'Albulapass — Bergün to Summit',
    region: 'Graubünden (Bergün → Preda → Albulapass)',
    description:
      'Scenic Graubünden climb winding alongside the UNESCO Rhaetian Railway viaducts through pine forests and alpine meadows to Lake Palpuogna and 2,315 m.',
    defaultSurface: 'asphalt',
    defaultRoadWidthM: 5.4,
    waypoints: [
      { lat: 46.6298, lon: 9.7462, elevationM: 1376 }, // Bergün
      { lat: 46.6195, lon: 9.7545, elevationM: 1475 },
      { lat: 46.6102, lon: 9.7618, elevationM: 1580 },
      { lat: 46.6014, lon: 9.7695, elevationM: 1685 },
      { lat: 46.5928, lon: 9.7768, elevationM: 1789 }, // Preda
      { lat: 46.5846, lon: 9.7865, elevationM: 1895 },
      { lat: 46.5782, lon: 9.7962, elevationM: 1960 }, // Lai da Palpuogna
      { lat: 46.5768, lon: 9.8085, elevationM: 2055 },
      { lat: 46.5792, lon: 9.8194, elevationM: 2150 },
      { lat: 46.5812, lon: 9.8292, elevationM: 2235 },
      { lat: 46.5825, lon: 9.838, elevationM: 2315 }, // Albulapass Hospiz
    ],
    overrides: [
      { startFrac: 0.0, endFrac: 0.18, placeName: 'Bergün / Bravuogn' },
      { startFrac: 0.22, endFrac: 0.27, structure: 'gallery', roadWidthM: 5.0, placeName: 'Bergünerstein Gallery' },
      { startFrac: 0.42, endFrac: 0.52, placeName: 'Preda (1789 m)' },
      { startFrac: 0.58, endFrac: 0.66, placeName: 'Lai da Palpuogna' },
      { startFrac: 0.94, endFrac: 1.0, placeName: 'Albulapass (2315 m)' },
    ],
  },
  {
    id: 'swiss-susten-east',
    name: 'Susten Pass — East Ascent (Wassen)',
    region: 'Uri / Bern (Wassen → Sustenpass)',
    description:
      'Engineered Swiss alpine highway featuring dramatic granite rock tunnels, stone arch bridges, steady 7.5% climbing grades, and glaciers near the 2,224 m summit.',
    defaultSurface: 'asphalt',
    defaultRoadWidthM: 6.4,
    waypoints: [
      { lat: 46.7072, lon: 8.6004, elevationM: 928 }, // Wassen
      { lat: 46.7128, lon: 8.5842, elevationM: 1055 },
      { lat: 46.7186, lon: 8.5675, elevationM: 1185 },
      { lat: 46.7235, lon: 8.5508, elevationM: 1315 }, // Färnigen
      { lat: 46.7274, lon: 8.5322, elevationM: 1455 },
      { lat: 46.7312, lon: 8.5138, elevationM: 1595 }, // Sustenbrüggli
      { lat: 46.7336, lon: 8.4945, elevationM: 1740 },
      { lat: 46.7352, lon: 8.4765, elevationM: 1890 },
      { lat: 46.7332, lon: 8.4622, elevationM: 2035 },
      { lat: 46.7308, lon: 8.4518, elevationM: 2150 },
      { lat: 46.7294, lon: 8.4455, elevationM: 2224 }, // Sustenpass Tunnel & Summit
    ],
    overrides: [
      { startFrac: 0.0, endFrac: 0.14, placeName: 'Wassen — Sustenstrasse' },
      { startFrac: 0.3, endFrac: 0.34, structure: 'tunnel', roadWidthM: 6.0, placeName: 'Meiental Rock Tunnel' },
      { startFrac: 0.52, endFrac: 0.56, structure: 'bridge', roadWidthM: 6.2, placeName: 'Sustenbrüggli' },
      { startFrac: 0.88, endFrac: 0.96, structure: 'tunnel', roadWidthM: 6.2, placeName: 'Susten Scheiteltunnel' },
      { startFrac: 0.96, endFrac: 1.0, placeName: 'Sustenpass (2224 m)' },
    ],
  },
];

export function buildBundledSwissRoutes(): RoutePackage[] {
  return BUNDLED_SPECS.map((spec) => {
    const route = buildRoutePackage(
      {
        name: spec.name,
        description: spec.description,
        points: spec.waypoints,
      },
      {
        id: spec.id,
        name: spec.name,
        region: spec.region,
        stationSpacingM: 10,
        elevationSmoothWindow: 15,
        defaultSurface: spec.defaultSurface,
        defaultRoadWidthM: spec.defaultRoadWidthM,
      },
    );

    const totalDist = Math.max(1, route.totalDistanceM);
    for (const st of route.stations) {
      const frac = st.distanceM / totalDist;
      for (const ov of spec.overrides) {
        if (frac >= ov.startFrac && frac <= ov.endFrac) {
          if (ov.surface) st.surface = ov.surface;
          if (ov.structure) st.structure = ov.structure;
          if (ov.roadWidthM) st.roadWidthM = ov.roadWidthM;
          if (ov.placeName) st.placeName = ov.placeName;
        }
      }
    }

    return route;
  });
}

export function seedBundledSwissRoutes(db: AppDatabase): RoutePackage[] {
  const routes = buildBundledSwissRoutes();
  for (const r of routes) {
    db.saveRoute(r, true);
  }
  return routes;
}
