r"""
AlpenRide Virtual Cyclist Phase 4 — Holographic Cyan Fresnel PR Phantom Ghost Shader (M_CyclistPrGhost)
Run via:
  UnrealEditor-Cmd.exe AlpenRideUE5.uproject -AllowCommandletRendering -ExecutePythonScript=d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts\cyclist_phase4_pr_ghost.py -unattended -nop4 -nosplash -NullAudio
"""

import sys
import unreal

sys.path.insert(0, r"d:\Projects\CyclingApp\ue5\AlpenRideUE5\Scripts")
import upgrade_photo_realism_v4 as v4
import cyclist_phase1_materials_weather as p1

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary


def build_pr_ghost_material():
    mat, path = v4.get_or_create_material("M_CyclistPrGhost")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)
    mat.set_editor_property("two_sided", False)
    for prop in ("used_with_skeletal_mesh", "used_with_morph_targets"):
        mat.set_editor_property(prop, True)

    wnorm = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -620, -140)
    cam_v = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraVectorWS, -620, -20)
    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -620, 100)
    time_n = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTime, -620, 220)

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -120)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", p1.make_inputs(["WN", "CV", "WP", "T"]))
    em_hlsl.set_editor_property("code", """
float ndv = saturate(dot(normalize(WN), normalize(CV)));
float fres = pow(1.0 - ndv, 2.2);
float scan = 0.78 + 0.22 * sin(WP.z * 0.85 - T * 6.5);
float3 coreCol = float3(0.04, 0.72, 0.96);
float3 rimCol  = float3(0.45, 1.00, 1.00);
return lerp(coreCol, rimCol, fres) * (1.2 + 2.8 * fres) * scan;
""")
    p1.connect(wnorm, "", em_hlsl, "WN")
    p1.connect(cam_v, "", em_hlsl, "CV")
    p1.connect(wpos, "", em_hlsl, "WP")
    p1.connect(time_n, "", em_hlsl, "T")
    p1.connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    op_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, 100)
    op_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT1)
    op_hlsl.set_editor_property("inputs", p1.make_inputs(["WN", "CV", "WP", "T"]))
    op_hlsl.set_editor_property("code", """
float ndv = saturate(dot(normalize(WN), normalize(CV)));
float fres = pow(1.0 - ndv, 2.0);
float scan = 0.85 + 0.15 * sin(WP.z * 0.85 - T * 6.5);
return saturate((0.14 + 0.56 * fres) * scan);
""")
    p1.connect(wnorm, "", op_hlsl, "WN")
    p1.connect(cam_v, "", op_hlsl, "CV")
    p1.connect(wpos, "", op_hlsl, "WP")
    p1.connect(time_n, "", op_hlsl, "T")
    p1.connect_prop(op_hlsl, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[CyclistP4] Built holographic cyan Fresnel PR Ghost material: {path}")


def main():
    build_pr_ghost_material()
    unreal.log("[CyclistP4] SUCCESS: Phase 4 holographic PR Ghost shader ready!")


if __name__ == "__main__":
    main()
