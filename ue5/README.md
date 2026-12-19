# AlpenRide UE5 — Workstation Photorealism Streaming Engine

This directory contains the **Unreal Engine 5.9 C++ project** (`AlpenRideUE5`) designed to stream Swiss alpine rides over **Pixel Streaming 2 (WebRTC)** into Chrome/Edge on your trainer laptop, while the browser handles **Web Bluetooth (Tacx NEO Bike + Garmin HRM-Pro Plus)**, 60 Hz cycling physics, HUD, structured workouts, and `.FIT` export.

## Current Configuration
- **Engine:** Unreal Engine **5.9** (`AlpenRideUE5.uproject`)
- **World bootstrap:** Dynamic runtime scene spawned by `AAlpenRideGameMode` on `/Engine/Maps/Entry` (no checked-in `.umap`).
- **Geospatial source:** Official **swisstopo** `swissALTI3D` terrain + 10 cm `SWISSIMAGE` (`Overlay0`) + `/api/landcover/{z}/{x}/{reverseY}.png` (`Overlay1`) + `swissBUILDINGS3D` via `CesiumForUnreal` (no Google API key required).
- **Lighting & frame pacing:** `Config/DefaultEngine.ini` uses **Hardware Ray-Traced Lumen** (`r.RayTracing=1`, `r.Lumen.HardwareRayTracing=1`, `r.Lumen.Reflections.HardwareRayTracing=1`), tight VSM `NormalBias=0.4`, `VolumetricFog` (`GridPixelSize=8`, `GridSizeZ=128`), subtle `Tonemapper.Sharpen=0.20`, and locked `SmoothedFrameRateRange` **60 FPS** aligned with 60 Hz WebRTC & telemetry. Pass `-LowGpu` to `start-ue5-workstation.ps1` for the **Software Lumen** fallback.
- **Environment variables:**
  - `ALPENRIDE_API_URL` (default `http://127.0.0.1:3001`) — used by bridge, game mode, road builder, water, and foliage HTTP clients.
  - `ALPENRIDE_WS_URL` (default `ws://127.0.0.1:3001/ws/sim?role=ue5`) — telemetry WebSocket endpoint.

## Asset Generation Pipeline (`Scripts/`)
Because `Content/AlpenRide/`, `RawAssets/`, and `Plugins/CesiumForUnreal/` are gitignored, generated assets are rebuilt using the scripts under `ue5/AlpenRideUE5/Scripts/`. Run the active pipeline wrapper from inside the UE 5.9 Python environment:

```powershell
# Inspect stages without executing:
python ue5/AlpenRideUE5/Scripts/build_alpenride_assets.py --dry-run
```

### Script Classification
- **Active fetchers & final material/mesh builders:** `download_4k_assets.py`, `download_v4_assets.py`, `import_pbr_assets.py`, `fix_foliage_materials.py`, `build_terrain_detail_shader.py` (creates `M_AlpineStar` / `M_AlpinePrecip`), `upgrade_photorealism_tier12.py` (`WindCloudParams`, `M_AlpenFoliageOpaque`), `upgrade_photorealism_4k.py` (`M_SwissPaint*`, `M_SwissFenceWood`, cobblestone), `bind_new_flora_materials.py`, `build_gravel_material.py`, `upgrade_swiss_greenery.py` (`M_AlpenFoliageMasked`), `upgrade_photo_realism_v2.py` (`M_SwissAsphalt`), `upgrade_photo_realism_v3.py` (`RegionParams`, tunnel & Veloland sign materials), `upgrade_photo_realism_v4.py` (final terrain, water, buildings, grass, precip, sky dome, vehicle/cyclist/cockpit assets).
- **One-off historical migration/hotfix scripts:** `enable_nanite_foliage.py`, `save_nanite_flags.py`, `reimport_v4_meshes.py`, `upgrade_architecture_and_foliage.py`.

## Launch Workstation Streamer + LAN HTTPS Host
From the repository root:

```powershell
.\start-ue5-workstation.ps1
# Custom resolution, codec, or Software Lumen fallback:
.\start-ue5-workstation.ps1 -ResX 2560 -ResY 1440 -Codec H264
.\start-ue5-workstation.ps1 -LowGpu
```

Then open the HTTPS LAN URL printed by `AlpenRide.Api` (for example `https://<workstation-ip>:3443/`), pair your trainer and HRM over Web Bluetooth, and switch **Renderer Engine** to **UE5 Workstation Stream**.
