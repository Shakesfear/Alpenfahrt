"""
UE5.9 Editor Python Auto-Setup Script for AlpenRide.
1) Creates /Game/Materials/M_AlpenVertexPBR (VertexColor -> BaseColor, Roughness 0.82)
   so ProceduralMesh roads & Alpine terrain render with Hardware Ray-Traced Lumen PBR lighting.
2) Creates & saves /Game/Maps/SwissPassMain with SkyAtmosphere, VolumetricCloud,
   Real-Time SkyLight, DirectionalLight, ExponentialHeightFog, Unbound PostProcessVolume,
   AlpenRideRoadBuilderActor, AlpenRideCameraPawn, and AlpenRideWeatherController.
"""
import unreal

MAP_PATH = "/Game/Maps/SwissPassMain"
MAT_PACKAGE = "/Game/Materials"
MAT_NAME = "M_AlpenVertexPBR"


def ensure_vertex_pbr_material():
    full_path = f"{MAT_PACKAGE}/{MAT_NAME}"
    if unreal.EditorAssetLibrary.does_asset_exist(full_path):
        return unreal.load_asset(full_path)

    asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
    mat_factory = unreal.MaterialFactoryNew()
    mat = asset_tools.create_asset(MAT_NAME, MAT_PACKAGE, unreal.Material, mat_factory)
    if not mat:
        unreal.log_warning("[AlpenRideSetup] Could not create M_AlpenVertexPBR")
        return None

    vc_node = unreal.MaterialEditingLibrary.create_material_expression(
        mat, unreal.MaterialExpressionVertexColor, -300, 0
    )
    rough_node = unreal.MaterialEditingLibrary.create_material_expression(
        mat, unreal.MaterialExpressionConstant, -300, 180
    )
    rough_node.set_editor_property("r", 0.82)

    unreal.MaterialEditingLibrary.connect_material_property(
        vc_node, "RGB", unreal.MaterialProperty.MP_BASE_COLOR
    )
    unreal.MaterialEditingLibrary.connect_material_property(
        rough_node, "", unreal.MaterialProperty.MP_ROUGHNESS
    )
    unreal.MaterialEditingLibrary.recompile_material(mat)
    unreal.EditorAssetLibrary.save_asset(full_path)
    unreal.log(f"[AlpenRideSetup] Created and saved {full_path}")
    return mat


def spawn_actor(cls_or_path, label, location=unreal.Vector(0, 0, 0), rotation=unreal.Rotator(0, 0, 0)):
    cls = unreal.load_class(None, cls_or_path) if isinstance(cls_or_path, str) else cls_or_path
    if cls is None:
        unreal.log_warning(f"[AlpenRideSetup] Class not found: {cls_or_path}")
        return None
    actor = unreal.EditorLevelLibrary.spawn_actor_from_class(cls, location, rotation)
    if actor:
        actor.set_actor_label(label)
    return actor


def build_swiss_pass_level():
    mat = ensure_vertex_pbr_material()

    editor_sub = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
    editor_sub.new_level(MAP_PATH)

    # 1. Physically-Based Alpine Sky, Sun, Volumetric Clouds & Real-Time SkyLight
    sun = spawn_actor(
        unreal.DirectionalLight,
        "AlpineSunLight",
        location=unreal.Vector(0, 0, 500),
        rotation=unreal.Rotator(-32.0, 140.0, 0.0),
    )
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
            fc.set_fog_density(0.005)
            fc.set_volumetric_fog(True)

    ppv = spawn_actor(unreal.PostProcessVolume, "AlpineLumenPostProcess")
    if ppv:
        ppv.set_editor_property("unbound", True)

    # 2. AlpenRide C++ Bridge Actors (Road Builder, Camera Pawn, Weather Controller)
    road_actor = spawn_actor("/Script/AlpenRideUE5.AlpenRideRoadBuilderActor", "AlpenRideRoadBuilder")
    if road_actor and mat:
        for prop in ("asphalt_material", "cobblestone_material", "gravel_material", "alpine_terrain_material"):
            try:
                road_actor.set_editor_property(prop, mat)
            except Exception:
                pass

    spawn_actor("/Script/AlpenRideUE5.AlpenRideCameraPawn", "AlpenRideCameraPawn", location=unreal.Vector(65, 0, 150))
    spawn_actor("/Script/AlpenRideUE5.AlpenRideWeatherController", "AlpenRideWeatherController")

    editor_sub.save_current_level()
    unreal.log(f"[AlpenRideSetup] Saved {MAP_PATH} successfully!")


if __name__ == "__main__":
    build_swiss_pass_level()
