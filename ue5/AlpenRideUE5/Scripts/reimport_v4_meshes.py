import os
import unreal
import sys

sys.path.insert(0, r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts")
import upgrade_photo_realism_v4 as v4

DEST_MAT = "/Game/AlpenRide/Materials"

def main():
    mat_map = {
        "BodyPaint":       unreal.load_asset(f"{DEST_MAT}/M_VehPaintSilver"),
        "PostYellow":      unreal.load_asset(f"{DEST_MAT}/M_VehPostYellow"),
        "PostRed":         unreal.load_asset(f"{DEST_MAT}/M_VehPostRed"),
        "Glass":           unreal.load_asset(f"{DEST_MAT}/M_VehGlass"),
        "TrimDark":        unreal.load_asset(f"{DEST_MAT}/M_VehTrimDark"),
        "AlloyRim":        unreal.load_asset(f"{DEST_MAT}/M_VehAlloyRim"),
        "TireRubber":      unreal.load_asset(f"{DEST_MAT}/M_VehTireRubber"),
        "Headlight":       unreal.load_asset(f"{DEST_MAT}/M_VehHeadlight"),
        "Taillight":       unreal.load_asset(f"{DEST_MAT}/M_VehTaillight"),
        "WhiteBody":       unreal.load_asset(f"{DEST_MAT}/M_LeitpfostenWhite"),
        "BlackBand":       unreal.load_asset(f"{DEST_MAT}/M_LeitpfostenBlack"),
        "ReflectorOrange": unreal.load_asset(f"{DEST_MAT}/M_LeitpfostenReflector"),
        "GuardrailSteel":  unreal.load_asset(f"{DEST_MAT}/M_SwissGuardrail"),
        "PoleSteel":       unreal.load_asset(f"{DEST_MAT}/M_StreetlightPole"),
        "LuminaireGlow":   unreal.load_asset(f"{DEST_MAT}/M_StreetlightLuminaire"),
        "StoneWall":       unreal.load_asset(f"{DEST_MAT}/M_SwissStoneWall"),
        "KmGranite":       unreal.load_asset(f"{DEST_MAT}/M_LeitpfostenWhite"),
        "NightSky":        unreal.load_asset(f"{DEST_MAT}/M_AlpineNightSkyDome"),
        "PrecipSprite":    unreal.load_asset(f"{DEST_MAT}/M_AlpineSnowflake"),
        "Carbon":          unreal.load_asset(f"{DEST_MAT}/M_BikeCarbonFrame"),
        "BarTape":         unreal.load_asset(f"{DEST_MAT}/M_CockpitBarTape"),
        "BrakeHood":       unreal.load_asset(f"{DEST_MAT}/M_CockpitBrakeHood"),
        "MetalLever":      unreal.load_asset(f"{DEST_MAT}/M_BikeChromeMetal"),
        "GpsBezel":        unreal.load_asset(f"{DEST_MAT}/M_CockpitGpsBezel"),
        "White":           unreal.load_asset(f"{DEST_MAT}/M_VehPaintWhite"),
    }
    for obj_name in (
        "SM_SwissSedan.obj",
        "SM_SwissVan.obj",
        "SM_SwissPostBus.obj",
        "SM_SwissLeitpfosten.obj",
        "SM_SwissGuardrailBeam.obj",
        "SM_SwissGuardrailPost.obj",
        "SM_SwissStreetlight.obj",
        "SM_SwissStoneParapet.obj",
        "SM_SwissKmStone.obj",
        "SM_AlpineNightSkyDome.obj",
        "SM_PrecipQuad.obj",
        "SM_AeroCockpit.obj",
    ):
        mesh = v4.import_obj_mesh(obj_name)
        overrides = {"BodyPaint": mat_map["White"]} if obj_name == "SM_SwissVan.obj" else None
        v4.bind_slots_on_mesh(mesh, mat_map, overrides=overrides)
    unreal.log("[AlpenV4] Reimported all 12 upright Z-up sculpted meshes successfully!")

if __name__ == "__main__":
    main()
