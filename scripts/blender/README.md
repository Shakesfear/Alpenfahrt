# AlpenRide CC0 Blender Authoring Suite

All scripts in this folder generate **100% original, strictly CC0-compatible assets** with zero paid packs, using Blender 3.6+ / 4.x in headless mode.

## Scripts & Invocations

1. **Multi-seed Swiss Alpine Tree Species** (`picea_abies`, `larix_decidua`, `pinus_mugo`, `fagus_sylvatica`, `betula_pendula`):
   ```powershell
   blender --background --python scripts/blender/generate_swiss_trees.py -- --out assets/generated/trees --seeds 2
   ```
   Exports GLBs with normalized `(0, 0, 0)` base pivots and vertex-color wind/AO channels (`R=trunkBend`, `G=tipFlutter`, `B=ao`, `A=autumnTintFlag`).

2. **Swiss Interior Room Cubemaps (Cycles Equirectangular PNGs)**:
   ```powershell
   blender --background --python scripts/blender/bake_interior_cubemaps.py -- --out assets/generated/interiors --res 512 --samples 32
   ```
   Bakes 6 rooms (`chalet_living`, `engadin_parlor`, `modern_zurich`, `alpine_kitchen`, `warm_bedroom`, `stairwell_dim`).

3. **Foliage Pivot Normalizer**:
   ```powershell
   blender --background --python scripts/blender/normalize_foliage_pivots.py -- --in ue5/AlpenRideUE5/RawAssets --out assets/generated/normalized_flora
   ```
   Translates every flora mesh so `(bbox_center_x, bbox_center_y, min_z) == (0, 0, 0)` and emits `pivot_report.json`. Once re-imported into UE 5.9, remove the 11 legacy offsets in `AlpenRideFoliageComponent::GetComponentPivotOffsetLocal`.

4. **Articulated Swiss Fleet & Storytelling Props**:
   ```powershell
   blender --background --python scripts/blender/generate_swiss_fleet_and_props.py -- --out assets/generated/fleet_props
   ```
   Exports `swiss_postauto.glb`, `swiss_sedan.glb`, `swiss_van.glb` (separate `Wheel_FL/FR/RL/RR` nodes) plus 7 alpine/cycling props (`swiss_cycling_arch`, `swiss_cattle_fence`, `swiss_dry_stone_wall`, `swiss_alpine_bench`, `swiss_village_fountain`, `sbb_catenary_mast`, `swiss_wanderweg_signpost`).

## Hero Cyclist & Road Bike (External Free/CC0 Workflow)
For the anatomical rider rig, pair **MPFB2 / MakeHuman CC0** export with Blender **Rigify** and export glTF with embedded skin weights to both UE 5.9 (Control Rig) and WebGPU (`SkinnedMesh`). Keep source URLs and licenses recorded in `apps/web/public/assets/ATTRIBUTION.md`.
