"""
Single-boot UE 5.9 Python runner executing the Sprint 1-6 lossless texture import,
material re-bake, and CC0 Blender generated-asset import stages in dependency order.

Usage:
  UnrealEditor-Cmd.exe AlpenRideUE5.uproject -ExecutePythonScript="D:/Projects/CyclingApp/ue5/AlpenRideUE5/Scripts/run_sprint_rebake.py" -unattended -nop4 -nosplash -RenderOffScreen -stdout -FullStdOutLogOutput
"""
from __future__ import annotations

import runpy
import time
import traceback
from pathlib import Path

import unreal

SCRIPTS_DIR = Path(__file__).resolve().parent

STAGES = [
    "upgrade_photorealism_4k.py",
    "upgrade_photorealism_tier12.py",
    "upgrade_swiss_greenery.py",
    "upgrade_photo_realism_v4.py",
    "build_gravel_material.py",
    "import_generated_assets.py",
]


def main() -> None:
    failures: list[str] = []
    t_all = time.time()
    for name in STAGES:
        script_path = SCRIPTS_DIR / name
        unreal.log(f"[AlpenRebake] === STAGE START: {name} ===")
        t0 = time.time()
        try:
            runpy.run_path(str(script_path), run_name="__main__")
            unreal.log(f"[AlpenRebake] === STAGE OK: {name} ({time.time() - t0:.1f}s) ===")
        except Exception as exc:
            unreal.log_error(f"[AlpenRebake] === STAGE FAILED: {name}: {exc} ===")
            unreal.log_error(traceback.format_exc())
            failures.append(f"{name}: {exc}")

    total_s = time.time() - t_all
    if failures:
        unreal.log_error(f"[AlpenRebake] COMPLETED WITH {len(failures)} FAILURE(S) in {total_s:.1f}s: {failures}")
        raise RuntimeError(f"Re-bake had {len(failures)} failure(s): {failures}")
    unreal.log(f"[AlpenRebake] ALL {len(STAGES)} STAGES SUCCEEDED in {total_s:.1f}s!")


if __name__ == "__main__":
    main()
