# AlpenRide — Swiss Indoor Cycling Simulator

AlpenRide is a dual-engine indoor cycling simulator combining official **swisstopo** geospatial data (`swissALTI3D`, `SWISSIMAGE`, `swissBUILDINGS3D`, vector landcover/roads/water), **Web Bluetooth** smart-trainer control (Tacx NEO Bike FTMS/CPS/FE-C + Road Feel + ERG + Garmin HRM-Pro Plus), structured `.zwo` workouts, 6-month PMC/PDC training analytics, and Strava API v3 integration.

## Repository Layout
- `apps/web/` — React 19 + TypeScript + Three.js **WebGPU/TSL** frontend (with WebGL2 fallback), HUD, workout engine, IndexedDB ride checkpointing, and WebRTC Pixel Streaming 2 client.
- `backend/` — **.NET 9** `AlpenRide.Api` server (SQLite cache & ride history, binary `ARM1`/`ARV1`/`ARF1` terrain/vector/forest endpoints, `.FIT`/`.GPX`/`.ZWO` import/export, PMC/PDC analytics, Strava OAuth2, LAN HTTPS cert host, and `/ws/sim` + `/ws/ps` WebSocket hub).
- `packages/` — Shared TypeScript packages: `@swiss-cycling/shared`, `@swiss-cycling/geo`, `@swiss-cycling/physics`, `@swiss-cycling/ble`.
- `ue5/AlpenRideUE5/` — Optional **Unreal Engine 5.9** C++ streaming renderer (see [ue5/README.md](ue5/README.md)).
- `data/` — Runtime SQLite database (`cycling-cache.sqlite`), TLS certificates (`certs/`), and secret key (gitignored).

## Prerequisites
- **Node.js >= 22** & npm
- **.NET 9 SDK**
- *(Optional)* **Unreal Engine 5.9** + `CesiumForUnreal` plugin for workstation Pixel Streaming 2

## Common Commands
```powershell
# Type-check & build all TypeScript workspaces + web bundle
npm run typecheck
npm run build

# Run TypeScript tests (Vitest)
npm test

# Run .NET backend tests (xUnit)
npm run test:backend

# Start C# API locally (http://127.0.0.1:3001)
npm run dev:api

# Start Vite dev server (http://127.0.0.1:5173, proxies /api and /ws -> :3001)
npm run dev:web

# Start single-port LAN HTTPS host for trainer laptop Web Bluetooth
npm run start:lan
```

## Security & Configuration Environment Variables
| Variable | Purpose |
|---|---|
| `CYCLING_DB_PATH` | Override SQLite DB path (default: `<repoRoot>/data/cycling-cache.sqlite`). |
| `LAN_HOST=1` | Enable HTTPS `:3443` + HTTP `:3001` LAN hosting with auto-generated SAN certificate. |
| `ALPENRIDE_API_TOKEN` | Optional token required in `X-AlpenRide-Token` for non-loopback mutating/Strava/delete calls. |
| `ALPENRIDE_ALLOWED_ORIGINS` | Optional comma-separated extra origins allowed for CORS & Strava OAuth callback redirect. |
| `ALPENRIDE_SECRET_KEY` | Optional passphrase deriving the AES-256-GCM key used to encrypt Strava tokens at rest. |
| `ALPENRIDE_CERT_PASSWORD` | Optional password for `alpenride-lan.pfx` (otherwise a random secret is saved to `alpenride-lan.pwd`). |
| `ALPENRIDE_DOWNLOADS_DIR` | Target folder for explicit `POST /api/rides/{id}/save-to-downloads`. |
| `STRAVA_CLIENT_ID` / `STRAVA_CLIENT_SECRET` | Fallback Strava API v3 app credentials when not saved in UI. |
