"""
Imports the 5 sculpted Alpine wildlife OBJ meshes (Standing/Grazing/Resting Swiss cows
and Standing/Grazing Alpine sheep) into /Game/AlpenRide/Meshes and creates rich
breed-specific PBR materials (including procedural 3D spotted Fleckvieh & Holstein coats
and textured curly sheep wool) in /Game/AlpenRide/Materials/Wildlife.
"""
import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

MESH_SRC = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\ProceduralMeshes"
DEST_MESH = "/Game/AlpenRide/Meshes"
DEST_MAT = "/Game/AlpenRide/Materials/Wildlife"


def must_connect_expr(src, src_pin, dst, dst_pin):
    if not mat_lib.connect_material_expressions(src, src_pin, dst, dst_pin):
        raise RuntimeError(f"Connect failed: {src.get_name()}.{src_pin} -> {dst.get_name()}.{dst_pin}")


def must_connect_prop(src, src_pin, prop):
    if not mat_lib.connect_material_property(src, src_pin, prop):
        raise RuntimeError(f"Prop connect failed: {src.get_name()}.{src_pin} -> {prop}")


def make_custom_inputs(names):
    res = []
    for n in names:
        inp = unreal.CustomInput()
        inp.set_editor_property("input_name", n)
        res.append(inp)
    return res


def get_or_create_mat(name):
    if not eal.does_directory_exist(DEST_MAT):
        eal.make_directory(DEST_MAT)
    path = f"{DEST_MAT}/{name}"
    if eal.does_asset_exist(path):
        mat = unreal.load_asset(path)
        mat_lib.delete_all_material_expressions(mat)
    else:
        mat = asset_tools.create_asset(name, DEST_MAT, unreal.Material, unreal.MaterialFactoryNew())
    try:
        mat.set_editor_property("used_with_instanced_static_meshes", True)
    except Exception:
        pass
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    return mat, path


def make_solid_mat(name, rgb, rough=0.86, metal=0.0, spec=0.35):
    mat, path = get_or_create_mat(name)
    c = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant3Vector, -360, -140)
    c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1.0))
    must_connect_prop(c, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 20)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    m = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 140)
    m.set_editor_property("r", metal)
    must_connect_prop(m, "", unreal.MaterialProperty.MP_METALLIC)

    s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -360, 260)
    s.set_editor_property("r", spec)
    must_connect_prop(s, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def make_spotted_coat_mat(name, base_rgb, patch_rgb, thresh=0.06, freq=0.032, rough=0.88):
    """Organic 3D spotted hide shader (instance-local coords + PerInstanceRandom so every cow is unique!)."""
    mat, path = get_or_create_mat(name)

    lp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionLocalPosition, -640, -180)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -640, 20)

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -240, -120)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    hlsl.set_editor_property("inputs", make_custom_inputs(["LP", "Rnd"]))
    hlsl.set_editor_property("code", f"""
float3 p = LP * {freq:.4f} + float3(Rnd * 11.7, Rnd * 7.3, Rnd * 5.1);
float n = sin(p.x * 1.15 + sin(p.z * 1.4) * 1.3) * cos(p.y * 1.25 + sin(p.x * 0.9) * 0.8);
float n2 = 0.55 * sin(p.x * 2.3 - p.y * 1.9 + p.z * 2.1);
float v = n + n2;
float patchMask = smoothstep({thresh - 0.08:.3f}, {thresh + 0.08:.3f}, v);
float micro = 0.92 + 0.08 * sin(LP.x * 0.45 + LP.z * 0.65);
float3 baseC = float3({base_rgb[0]:.3f}, {base_rgb[1]:.3f}, {base_rgb[2]:.3f});
float3 patchC = float3({patch_rgb[0]:.3f}, {patch_rgb[1]:.3f}, {patch_rgb[2]:.3f});
return lerp(baseC, patchC, patchMask) * micro;
""")
    must_connect_expr(lp, "", hlsl, "LP")
    must_connect_expr(rnd, "", hlsl, "Rnd")
    must_connect_prop(hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 120)
    r.set_editor_property("r", rough)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -240, 220)
    s.set_editor_property("r", 0.25)
    must_connect_prop(s, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def make_wool_mat(name, rgb=(0.84, 0.82, 0.75)):
    """Matte curly Alpine wool fleece with subtle soft cellular shading."""
    mat, path = get_or_create_mat(name)
    lp = mat_lib.create_material_expression(mat, unreal.MaterialExpressionLocalPosition, -620, -140)
    rnd = mat_lib.create_material_expression(mat, unreal.MaterialExpressionPerInstanceRandom, -620, 40)

    hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -220, -100)
    hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    hlsl.set_editor_property("inputs", make_custom_inputs(["LP", "Rnd"]))
    hlsl.set_editor_property("code", f"""
float3 p = LP * 0.28 + Rnd * 6.7;
float curl = 0.5 + 0.5 * (sin(p.x) * cos(p.y) * sin(p.z) + 0.5 * sin(p.x * 2.1 + p.z * 1.9));
float shade = lerp(0.84, 1.04, curl);
float3 col = float3({rgb[0]:.3f}, {rgb[1]:.3f}, {rgb[2]:.3f}) * lerp(0.93, 1.05, Rnd) * shade;
return col;
""")
    must_connect_expr(lp, "", hlsl, "LP")
    must_connect_expr(rnd, "", hlsl, "Rnd")
    must_connect_prop(hlsl, "", unreal.MaterialProperty.MP_BASE_COLOR)

    r = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 120)
    r.set_editor_property("r", 0.96)
    must_connect_prop(r, "", unreal.MaterialProperty.MP_ROUGHNESS)

    s = mat_lib.create_material_expression(mat, unreal.MaterialExpressionConstant, -220, 220)
    s.set_editor_property("r", 0.14)
    must_connect_prop(s, "", unreal.MaterialProperty.MP_SPECULAR)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    return mat


def import_obj_mesh(obj_filename):
    src = os.path.join(MESH_SRC, obj_filename)
    name = os.path.splitext(obj_filename)[0]
    if not os.path.exists(src):
        raise RuntimeError(f"Missing wildlife OBJ: {src}")
    task = unreal.AssetImportTask()
    task.filename = src
    task.destination_path = DEST_MESH
    task.destination_name = name
    task.replace_existing = True
    task.automated = True
    task.save = True
    opts = unreal.FbxImportUI()
    opts.import_mesh = True
    opts.import_materials = False
    opts.import_textures = False
    opts.static_mesh_import_data.combine_meshes = True
    opts.static_mesh_import_data.auto_generate_collision = False
    opts.static_mesh_import_data.convert_scene = True
    opts.static_mesh_import_data.force_front_x_axis = False
    task.options = opts
    asset_tools.import_asset_tasks([task])

    mesh_path = f"{DEST_MESH}/{name}"
    mesh = unreal.load_asset(mesh_path)
    if not mesh:
        for a in eal.list_assets(DEST_MESH, recursive=True):
            if name.lower() in a.lower():
                cand = unreal.load_asset(a)
                if isinstance(cand, unreal.StaticMesh):
                    mesh = cand
                    break
    if not mesh:
        raise RuntimeError(f"Failed to import StaticMesh {name}")
    b = mesh.get_bounding_box()
    slots = [str(sm.get_editor_property("material_slot_name")) for sm in mesh.get_editor_property("static_materials")]
    unreal.log(
        f"[AlpenWildlife] Imported {mesh.get_name()} | Min=({b.min.x:.1f},{b.min.y:.1f},{b.min.z:.1f}) "
        f"Max=({b.max.x:.1f},{b.max.y:.1f},{b.max.z:.1f}) | Slots={slots}"
    )
    return mesh


def bind_slots(mesh, mat_map):
    mats = mesh.get_editor_property("static_materials")
    bound = []
    for idx, sm in enumerate(mats):
        sname = str(sm.get_editor_property("material_slot_name"))
        chosen = mat_map.get(sname)
        if not chosen:
            for k, v in mat_map.items():
                if k.lower() in sname.lower():
                    chosen = v
                    break
        if chosen:
            mesh.set_material(idx, chosen)
            bound.append(f"{idx}:{sname}->{chosen.get_name()}")
    eal.save_asset(mesh.get_path_name().split(".")[0], only_if_is_dirty=False)
    unreal.log(f"[AlpenWildlife] Bound {mesh.get_name()}: {bound}")


def main():
    # Breed & anatomical PBR materials
    m_braunvieh = make_solid_mat("M_CowCoat_Braunvieh", (0.28, 0.175, 0.105), rough=0.88, spec=0.22)
    m_braun_head = make_solid_mat("M_CowHead_Braunvieh", (0.24, 0.15, 0.095), rough=0.88, spec=0.22)
    make_spotted_coat_mat("M_CowCoat_Fleckvieh", (0.85, 0.81, 0.72), (0.42, 0.17, 0.08), thresh=0.05, freq=0.028)
    make_spotted_coat_mat("M_CowCoat_Holstein", (0.86, 0.84, 0.79), (0.04, 0.04, 0.045), thresh=0.08, freq=0.030)
    m_muzzle = make_solid_mat("M_CowMuzzle", (0.66, 0.50, 0.45), rough=0.58, spec=0.38)
    m_horn = make_solid_mat("M_CowHorn", (0.78, 0.72, 0.56), rough=0.46, spec=0.42)
    m_strap = make_solid_mat("M_CowLeatherStrap", (0.14, 0.08, 0.045), rough=0.72, spec=0.32)
    m_bell = make_solid_mat("M_CowBellBrass", (0.88, 0.66, 0.18), rough=0.26, metal=0.90, spec=0.75)
    m_udder = make_solid_mat("M_CowUdder", (0.78, 0.56, 0.52), rough=0.74, spec=0.28)
    m_hoof = make_solid_mat("M_AnimalHoof", (0.055, 0.050, 0.046), rough=0.68, spec=0.30)

    m_wool = make_wool_mat("M_SheepWool_White", (0.84, 0.82, 0.75))
    m_sheep_face_w = make_solid_mat("M_SheepFace_White", (0.60, 0.52, 0.45), rough=0.90, spec=0.18)
    m_sheep_leg_w = make_solid_mat("M_SheepLeg_White", (0.50, 0.44, 0.39), rough=0.90, spec=0.18)
    make_solid_mat("M_SheepFace_Blacknose", (0.042, 0.040, 0.042), rough=0.92, spec=0.15)
    make_solid_mat("M_SheepLeg_Blacknose", (0.048, 0.045, 0.046), rough=0.92, spec=0.15)

    cow_default_slots = {
        "CoatPrimary": m_braunvieh,
        "HeadCoat": m_braun_head,
        "Muzzle": m_muzzle,
        "Horn": m_horn,
        "LeatherStrap": m_strap,
        "BrassBell": m_bell,
        "Udder": m_udder,
        "DarkHoof": m_hoof,
    }
    sheep_default_slots = {
        "WoolFleece": m_wool,
        "SheepFace": m_sheep_face_w,
        "SheepLeg": m_sheep_leg_w,
        "DarkHoof": m_hoof,
    }

    for fname in ("SM_SwissCow_Standing.obj", "SM_SwissCow_Grazing.obj", "SM_SwissCow_Resting.obj"):
        bind_slots(import_obj_mesh(fname), cow_default_slots)
    for fname in ("SM_AlpineSheep_Standing.obj", "SM_AlpineSheep_Grazing.obj"):
        bind_slots(import_obj_mesh(fname), sheep_default_slots)

    unreal.log("[AlpenWildlife] === ALL SCULPTED COW & SHEEP MESHES + BREED SHADERS READY! ===")


if __name__ == "__main__":
    main()
