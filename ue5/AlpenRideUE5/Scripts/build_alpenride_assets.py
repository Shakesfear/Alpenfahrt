"""
Ordered orchestrator for the active AlpenRide UE 5.9 asset generation scripts.

Run with --dry-run to inspect stages, or invoke inside UnrealEditor-Cmd Python
once RawAssets/ and Content/AlpenRide/ are ready to populate.
"""
from __future__ import annotations

import argparse
import runpy
from pathlib import Path

SCRIPTS_DIR = Path(__file__).resolve().parent

ASSET_FETCH_STAGES = [
    "download_4k_assets.py",
    "download_v4_assets.py",
]

UE_EDITOR_IMPORT_STAGES = [
    "import_pbr_assets.py",
    "fix_foliage_materials.py",
    "build_terrain_detail_shader.py",
    "upgrade_photorealism_tier12.py",
    "upgrade_photorealism_4k.py",
    "bind_new_flora_materials.py",
    "build_gravel_material.py",
    "upgrade_swiss_greenery.py",
    "upgrade_photo_realism_v2.py",
    "upgrade_photo_realism_v3.py",
    "upgrade_photo_realism_v4.py",
    "import_generated_assets.py",
]


def run_stages(stages: list[str], dry_run: bool) -> None:
    for name in stages:
        script_path = SCRIPTS_DIR / name
        if not script_path.is_file():
            raise FileNotFoundError(f"Missing pipeline stage script: {script_path}")
        print(f"[AlpenRide Assets] {'(dry-run) ' if dry_run else ''}Stage: {name}")
        if not dry_run:
            runpy.run_path(str(script_path), run_name="__main__")


def main() -> None:
    parser = argparse.ArgumentParser(description="Build AlpenRide UE 5.9 content assets.")
    parser.add_argument("--dry-run", action="store_true", help="Print stages without executing.")
    parser.add_argument("--skip-download", action="store_true", help="Skip Poly Haven download scripts.")
    parser.add_argument("--download-only", action="store_true", help="Run only external asset downloads.")
    args = parser.parse_args()

    if not args.skip_download:
        run_stages(ASSET_FETCH_STAGES, args.dry_run)
    if not args.download_only:
        run_stages(UE_EDITOR_IMPORT_STAGES, args.dry_run)


if __name__ == "__main__":
    main()
