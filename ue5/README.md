# AlpenRide UE5 — RTX 5090 Workstation Photorealism Engine

This directory contains the **Unreal Engine 5.5 C++ project** (`AlpenRideUE5`) designed to run on your **NVIDIA RTX 5090 workstation** and stream 60–120 FPS **Nanite + Hardware Ray-Traced Lumen + Cesium** video via **Pixel Streaming 2 (WebRTC)** straight into Chrome/Edge on your trainer laptop — while your laptop continues to handle **Web Bluetooth (Tacx NEO Bike + Garmin HRM-Pro Plus)**, HUD, Elevation Profile, Rider Weight/Size physics, and automatic `.FIT` export.

## One-Time Workstation Setup
1. Install **Unreal Engine 5.5** via the **Epic Games Launcher** (recommended path: `D:\Epic Games\UE_5.5`).
2. In **Fab / Epic Marketplace**, add the free **Cesium for Unreal** plugin and install it to **UE 5.5**.
3. *(Optional, for maximum photorealism)* Set your Google Maps Platform Map Tiles API key before first launch so `setup_alpenride_level.py` automatically wires **Google Photorealistic 3D Tiles** across all of Switzerland:
   ```powershell
   $env:GOOGLE_MAPS_TILES_API_KEY = "YOUR_API_KEY"
   ```
   *(If unset, AlpenRide automatically configures official **swisstopo 3D Tiles**.)*

## Launch Workstation Streamer + LAN HTTPS Host
From `d:\Projects\CyclingApp`:
```powershell
.\start-ue5-workstation.ps1
# Optional 1440p stream on RTX 5090:
.\start-ue5-workstation.ps1 -ResX 2560 -ResY 1440
```

## Ride from Your Trainer Laptop
1. Open `https://192.168.1.103:3443/` (or `https://Selavie:3443/`) in Chrome/Edge on your laptop.
2. Pair your **Tacx NEO Bike** and **Garmin HRM-Pro Plus** over Web Bluetooth.
3. In the right-hand controls drawer under **Renderer Engine**, switch from **`WebGPU Local`** to **`UE5 RTX 5090 Stream`**.
   - Local laptop 3D rendering suspends immediately (0% laptop GPU load).
   - Your 60 Hz cycling physics, Tacx grade/Road Feel, HUD, Mini-Map, Elevation Profile, Weather presets, and automatic `.FIT` export stay 100% active on top of the live RTX 5090 stream!

## Enhancing Road & Foliage Materials in UE5 Editor
Once `SwissPassMain.umap` is generated, open `ue5/AlpenRideUE5/AlpenRideUE5.uproject` in UE 5.5 Editor and assign free **Quixel Megascans / Fab** Nanite materials directly onto `AlpenRideRoadBuilder`:
- **AsphaltMaterial:** Quixel Swiss/European wet-capable road asphalt
- **CobblestoneMaterial:** Quixel Nanite-displaced granite cobblestones (for Via Tremola!)
- **GravelMaterial:** Quixel alpine crushed limestone gravel
