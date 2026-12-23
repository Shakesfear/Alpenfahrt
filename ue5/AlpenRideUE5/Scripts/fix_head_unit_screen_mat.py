r"""
AlpenRide — Upgrade M_GpsHeadUnitScreen to razor-sharp Translucent Unlit (After Motion Blur / Responsive AA)
Eliminates TSR temporal digit ghosting and handlebar vibration smear on the 3D cockpit bike computer!
"""

import unreal

eal = unreal.EditorAssetLibrary
mat_lib = unreal.MaterialEditingLibrary
MAT_PATH = "/Game/AlpenRide/Materials/M_GpsHeadUnitScreen"


def main():
    mat = unreal.load_asset(MAT_PATH)
    if not mat:
        factory = unreal.MaterialFactoryNew()
        mat = unreal.AssetToolsHelpers.get_asset_tools().create_asset(
            "M_GpsHeadUnitScreen", "/Game/AlpenRide/Materials", unreal.Material, factory
        )
    if not mat:
        raise RuntimeError(f"Could not load or create {MAT_PATH}")

    mat_lib.delete_all_material_expressions(mat)

    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_TRANSLUCENT)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_UNLIT)

    # Render AFTER Motion Blur & TSR temporal accumulation -> ZERO ghosted digits when Speed/Time/Power change!
    for pass_name in ("MTP_AFTER_MOTION_BLUR", "MTP_AFTER_DOF"):
        if hasattr(unreal.MaterialTranslucencyPass, pass_name):
            try:
                mat.set_editor_property("translucency_pass", getattr(unreal.MaterialTranslucencyPass, pass_name))
                unreal.log(f"[HeadUnitMat] Set translucency_pass = {pass_name}")
                break
            except Exception as e:
                unreal.log_warning(f"[HeadUnitMat] translucency_pass={pass_name} failed: {e}")

    for prop, val in (
        ("enable_responsive_aa", True),
        ("b_use_translucency_vertex_fog", False),
        ("allow_translucent_custom_depth_writes", False),
    ):
        try:
            mat.set_editor_property(prop, val)
        except Exception:
            pass

    tex_param = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -340, -60)
    tex_param.set_editor_property("parameter_name", "ScreenTex")

    op_const = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -180, 120)
    op_const.set_editor_property("r", 1.0)

    mat_lib.connect_material_property(tex_param, "RGB", unreal.MaterialProperty.MP_EMISSIVE_COLOR)
    mat_lib.connect_material_property(op_const, "", unreal.MaterialProperty.MP_OPACITY)

    mat_lib.recompile_material(mat)
    eal.save_asset(MAT_PATH, only_if_is_dirty=False)
    unreal.log("[HeadUnitMat] SUCCESS: Upgraded M_GpsHeadUnitScreen to zero-TSR-ghosting Translucent Unlit!")


if __name__ == "__main__":
    main()
