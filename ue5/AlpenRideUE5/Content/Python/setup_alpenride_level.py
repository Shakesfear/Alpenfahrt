"""
UE5.5 Editor Python Auto-Setup Script for AlpenRide.
Creates /Game/Maps/SwissPassMain with:
  - CesiumGeoreference (default origin: St. Gotthard Pass, Airolo)
  - Cesium3DTileset (Google Photorealistic 3D Tiles if GOOGLE_MAPS_TILES_API_KEY is set,
    otherwise swisstopo official swissBUILDINGS3D 3D Tiles)
  - Physically-based SkyAtmosphere, VolumetricCloud, Real-Time SkyLight, DirectionalLight,
    ExponentialHeightFog, and Unbound Hardware Lumen PostProcessVolume
  - AlpenRideRoadBuilderActor, AlpenRideCameraPawn, and AlpenRideWeatherController
"""
import os
import unreal

MAP_PATH = "/Game/Maps/SwissPassMain"


def spawn_actor(cls_or_path, label, location=unreal.Vector(0, 0, 0), rotation=unreal.Rotator(0, 0, 0)):
    if isinstance(cls_or_path, str):
        cls = unreal.load_class(None, cls_or_path)
    else:
        cls = cls_or_path
    if cls is None:
        unreal.log_warning(f"[AlpenRideSetup] Class not found: {cls_or_path}")
        return None
    actor = unreal.EditorLevelLibrary.spawn_actor_from_class(cls, location, rotation)
    if actor:
        actor.set_actor_label(label)
    return actor


def build_swiss_pass_level():
    editor_sub = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    editor_sub.new_level(MAP_PATH)

    # 1. Cesium Georeference centered at Airolo / St. Gotthard Pass start
    georef = spawn_actor("/Script/CesiumRuntime.CesiumGeoreference", "CesiumGeoreference")
    if georef:
        georef.set_editor_property("origin_latitude", 46.5284)
        georef.set_editor_property("origin_longitude", 8.6092)
        georef.set_editor_property("origin_height", 1175.0)

    # 2. Cesium 3D Tileset (Google Photorealistic 3D Tiles OR official swisstopo 3D Tiles)
    tileset = spawn_actor("/Script/CesiumRuntime.Cesium3DTileset", "SwissPhotorealistic3DTiles")
    if tileset:
        gkey = os.environ.get("GOOGLE_MAPS_TILES_API_KEY", "").strip()
        if gkey:
            tileset.set_editor_property("tileset_source", unreal.ETilesetSource.FROM_URL)
            tileset.set_editor_property(
                "url",
                f"https://tile.googleapis.com/v1/3dtiles/root.json?key={gkey}",
            )
            unreal.log("[AlpenRideSetup] Configured Google Photorealistic 3D Tiles")
        else:
            tileset.set_editor_property("tileset_source", unreal.ETilesetSource.FROM_URL)
            tileset.set_editor_property(
                "url",
                "https://vectortiles.geo.admin.ch/3d-tiles/ch.swisstopo.swisstlm3d.3d/20201020/tileset.json",
            )
            unreal.log(
                "[AlpenRideSetup] Configured swisstopo 3D Tiles (set GOOGLE_MAPS_TILES_API_KEY for Google Photorealistic 3D Tiles)"
            )

    # 3. Physically-Based Alpine Sky, Sun, Volumetric Clouds & Real-Time SkyLight
    sun = spawn_actor(unreal.DirectionalLight, "AlpineSunLight", rotation=unreal.Rotator(-32.0, 140.0, 0.0))
    if sun:
        dlc = sun.get_component_by_class(unreal.DirectionalLightComponent)
        if dlc:
            dlc.set_mobility(unreal.ComponentMobility.MOVABLE)
            dlc.set_intensity(10.0)
            dlc.set_editor_property("atmosphere_sun_light", True)

    spawn_actor(unreal.SkyAtmosphere, "AlpineSkyAtmosphere")
    spawn_actor(unreal.VolumetricCloud, "AlpineVolumetricClouds")

    sky_light = spawn_actor(unreal.SkyLight, "AlpineSkyLight")
    if sky_light:
        slc = sky_light.get_component_by_class(unreal.SkyLightComponent)
        if slc:
            slc.set_mobility(unreal.ComponentMobility.MOVABLE)
            slc.set_editor_property("real_time_capture", True)

    fog = spawn_actor(unreal.ExponentialHeightFog, "AlpineValleyFog")
    if fog:
        fc = fog.get_component_by_class(unreal.ExponentialHeightFogComponent)
        if fc:
            fc.set_fog_density(0.006)
            fc.set_volumetric_fog(True)

    # 4. Unbound Hardware Lumen & ACES Exposure PostProcessVolume
    ppv = spawn_actor(unreal.PostProcessVolume, "AlpineLumenPostProcess")
    if ppv:
        ppv.set_editor_property("unbound", True)

    # 5. AlpenRide C++ Bridge Actors (Road Builder, Camera Pawn, Weather Controller)
    spawn_actor("/Script/AlpenRideUE5.AlpenRideRoadBuilderActor", "AlpenRideRoadBuilder")
    spawn_actor("/Script/AlpenRideUE5.AlpenRideCameraPawn", "AlpenRideCameraPawn")
    spawn_actor("/Script/AlpenRideUE5.AlpenRideWeatherController", "AlpenRideWeatherController")

    editor_sub.save_current_level()
    unreal.log(f"[AlpenRideSetup] Saved {MAP_PATH} successfully!")


if __name__ == "__main__":
    build_swiss_pass_level()
