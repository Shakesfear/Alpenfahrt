import argparse
import concurrent.futures
import json
import os
import urllib.request

RAW_ROOT = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets"
TEX4K_ROOT = os.path.join(RAW_ROOT, "Textures4K")
HEADERS = {"User-Agent": "AlpenRide-UE5-Photorealism/1.0"}


def fetch_json(url):
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8"))


def download_file(url, dest_path):
    os.makedirs(os.path.dirname(dest_path), exist_ok=True)
    if os.path.exists(dest_path) and os.path.getsize(dest_path) > 10000:
        return f"SKIP {os.path.basename(dest_path)}"
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=120) as r:
        data = r.read()
    with open(dest_path, "wb") as f:
        f.write(data)
    return f"OK   {os.path.basename(dest_path)} ({len(data) // 1024} KB)"


def collect_texture_jobs(asset_id, target_res="4k", prefer_lossless=True):
    info = fetch_json(f"https://api.polyhaven.com/files/{asset_id}")
    jobs = []
    out_dir = os.path.join(TEX4K_ROOT, asset_id)
    # Linear data maps (normal/roughness/AO) MUST stay lossless PNG to avoid DCT ringing
    channel_map = [
        ("Diffuse", "diff", not prefer_lossless),
        ("nor_gl", "nor", False),
        ("Rough", "rough", False),
        ("AO", "ao", False),
    ]
    for ch_key, out_stem, allow_jpg_first in channel_map:
        ch = info.get(ch_key)
        if not ch:
            continue
        res_dict = ch.get(target_res) or ch.get("4k") or ch.get("2k")
        if not res_dict:
            continue
        if allow_jpg_first:
            fmt = res_dict.get("jpg") or res_dict.get("png")
        else:
            fmt = res_dict.get("png") or res_dict.get("exr") or res_dict.get("jpg")
        if not fmt or "url" not in fmt:
            continue
        url_low = fmt["url"].lower()
        ext = ".exr" if url_low.endswith(".exr") else (".png" if ".png" in url_low else ".jpg")
        jobs.append((fmt["url"], os.path.join(out_dir, out_stem + ext)))
    return jobs


def collect_gltf_jobs(asset_id, target_res="2k"):
    info = fetch_json(f"https://api.polyhaven.com/files/{asset_id}")
    gltf = info.get("gltf")
    if not gltf:
        return []
    res_block = gltf.get(target_res) or gltf.get("2k") or gltf.get("1k")
    if not res_block or "gltf" not in res_block:
        return []
    main = res_block["gltf"]
    out_dir = os.path.join(RAW_ROOT, asset_id)
    jobs = [(main["url"], os.path.join(out_dir, f"{asset_id}_{target_res}.gltf"))]
    for rel_path, inc in main.get("include", {}).items():
        jobs.append((inc["url"], os.path.join(out_dir, rel_path.replace("/", os.sep))))
    return jobs


def main():
    parser = argparse.ArgumentParser(description="Download CC0 4K Poly Haven PBR textures & flora (lossless PNG for linear maps).")
    parser.add_argument("--res", default="4k", choices=["1k", "2k", "4k"], help="Target texture resolution.")
    parser.add_argument("--format", default="png", choices=["png", "jpg"], help="Diffuse format (normal/rough/AO always prefer lossless PNG).")
    parser.add_argument("--dry-run", action="store_true", help="List resolved URLs without downloading.")
    args = parser.parse_args()

    prefer_lossless = args.format == "png"
    tex_assets = [
        "asphalt_02",
        "cobblestone_floor_02",
        "gravel_road",
        "leafy_grass",
        "rock_face_03",
        "forest_floor",
        "aerial_grass_rock",
        "clay_roof_tiles_02",
        "white_stucco",
        "stone_wall",
    ]
    model_assets = [
        ("dandelion_01", "2k"),
        ("celandine_01", "2k"),
        ("fir_sapling_medium", "2k"),
    ]

    all_jobs = []
    for tid in tex_assets:
        try:
            jobs = collect_texture_jobs(tid, args.res, prefer_lossless=prefer_lossless)
            print(f"[Catalog] Texture {tid} ({args.res}, {args.format}): {len(jobs)} files")
            all_jobs.extend(jobs)
        except Exception as exc:
            print(f"[Warn] Texture {tid}: {exc}")

    for mid, mres in model_assets:
        try:
            jobs = collect_gltf_jobs(mid, mres)
            print(f"[Catalog] Model {mid} ({mres}): {len(jobs)} files")
            all_jobs.extend(jobs)
        except Exception as exc:
            print(f"[Warn] Model {mid}: {exc}")

    if args.dry_run:
        for url, dst in all_jobs:
            print(f"  WOULD DOWNLOAD {dst} <- {url}")
        print(f"\nDRY RUN: {len(all_jobs)} files cataloged.")
        return

    print(f"\nDownloading {len(all_jobs)} files in parallel...")
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        futs = [ex.submit(download_file, url, dst) for url, dst in all_jobs]
        for fut in concurrent.futures.as_completed(futs):
            print(" ", fut.result())
    print("\nDONE downloading lossless 4K textures & Swiss Alpine flora!")


if __name__ == "__main__":
    main()
