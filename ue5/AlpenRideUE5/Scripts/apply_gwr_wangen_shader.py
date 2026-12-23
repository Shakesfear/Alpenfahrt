"""
AlpenRide Unified Swiss Buildings Shader (M_SwissBuildings3D) — Single Authoritative Source of Truth:
  1. Consumes exact per-building & per-wall-face geometry baked by UAlpenRideBuildingLifecycleReceiver:
       - UV0: (uBay, vFloor) — symmetric integer window bays with clean corner piers & building-aligned floors!
       - UV1: (distLeftRoofM, distRightRoofM) — exact affine vertical clearance below gable / shed / flat eaves!
       - UV2: (BldgCenter.XY - WP.XY) — origin-rebase-invariant building centroid offset so ALL walls & roofs
              of a building sample the exact same BFS GWR pixel (zero mid-wall archetype / shutter splits!).
       - VertexColor: R=NBays, G=WallNFloors (<=240 = valid baked data), B=GeoSeed1, A=GeoSeed2.
  2. Live nationwide BFS GWR archetypes (historic Swiss stucco+shutters, modern apartment ribbon glazing,
     rural timber barns, Alpine larch chalets with masonry base, modern single-family, utility/garages, churches).
  3. Preserves ALL seasonal shaders in one clean graph:
       - Winter Phase 2: aspect-aware solar-melt roof snow + Snow Ultra eave crust + cozy overcast glowing windows.
       - Non-Winter Phase 3: summer/spring Swiss chalet balcony & historic window-sill red/pink geranium flowerboxes.
       - Snow Ultra #4: banked winter snowdrifts & icy contact crease around each building's TRUE ground plinth
         + winter sill snow cushions.
"""
import os
import unreal

asset_tools = unreal.AssetToolsHelpers.get_asset_tools()
mat_lib = unreal.MaterialEditingLibrary
eal = unreal.EditorAssetLibrary

GWR_PNG = r"D:\Projects\CyclingApp\ue5\AlpenRideUE5\RawAssets\Data\T_WangenGWR.png"
DEST_DATA = "/Game/AlpenRide/Data"
DEST_MAT = "/Game/AlpenRide/Materials"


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


def import_gwr_texture():
    full_path = f"{DEST_DATA}/T_WangenGWR"
    if not os.path.exists(GWR_PNG):
        existing = unreal.load_asset(full_path)
        if existing:
            return existing
        raise RuntimeError(f"Missing GWR PNG: {GWR_PNG}")
    if not eal.does_directory_exist(DEST_DATA):
        eal.make_directory(DEST_DATA)
    task = unreal.AssetImportTask()
    task.filename = GWR_PNG
    task.destination_path = DEST_DATA
    task.destination_name = "T_WangenGWR"
    task.replace_existing = True
    task.automated = True
    task.save = True
    asset_tools.import_asset_tasks([task])

    tex = unreal.load_asset(full_path)
    if not tex:
        raise RuntimeError(f"Failed to load imported texture {full_path}")

    tex.set_editor_property("compression_settings", unreal.TextureCompressionSettings.TC_VECTOR_DISPLACEMENTMAP)
    tex.set_editor_property("srgb", False)
    tex.set_editor_property("filter", unreal.TextureFilter.TF_NEAREST)
    tex.set_editor_property("mip_gen_settings", unreal.TextureMipGenSettings.TMGS_NO_MIPMAPS)
    tex.set_editor_property("address_x", unreal.TextureAddress.TA_CLAMP)
    tex.set_editor_property("address_y", unreal.TextureAddress.TA_CLAMP)
    eal.save_asset(full_path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGWR] Imported & configured {full_path} ({tex.blueprint_get_size_x()}x{tex.blueprint_get_size_y()})")
    return tex


def ensure_mpc_vector_param(mpc, name, default_col):
    vec_params = list(mpc.get_editor_property("vector_parameters"))
    for p in vec_params:
        if str(p.get_editor_property("parameter_name")) == name:
            return
    new_p = unreal.CollectionVectorParameter()
    new_p.set_editor_property("parameter_name", name)
    new_p.set_editor_property("default_value", default_col)
    vec_params.append(new_p)
    mpc.set_editor_property("vector_parameters", vec_params)
    unreal.log(f"[AlpenGWR] Added MPC vector param: {name}")


def rebuild_buildings_shader(mpc, gwr_tex):
    path = f"{DEST_MAT}/M_SwissBuildings3D"
    mat = unreal.load_asset(path)
    if not mat:
        raise RuntimeError(f"Missing material {path}")
    mat_lib.delete_all_material_expressions(mat)
    mat.set_editor_property("blend_mode", unreal.BlendMode.BLEND_OPAQUE)
    mat.set_editor_property("shading_model", unreal.MaterialShadingModel.MSM_DEFAULT_LIT)
    mat.set_editor_property("two_sided", True)

    stucco_diff = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Diff")
    stucco_nor  = unreal.load_asset("/Game/AlpenRide/Textures/white_stucco/T_Normal")
    roof_diff   = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Diff")
    roof_nor    = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_Normal")
    roof_ao     = unreal.load_asset("/Game/AlpenRide/Textures/clay_roof_tiles_02/T_AO")
    stone_diff  = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Diff")
    stone_nor   = unreal.load_asset("/Game/AlpenRide/Textures/stone_wall/T_Normal")

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1800, -420)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1800, -280)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1800, -140)

    uv0 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1800, 0)
    uv0.set_editor_property("coordinate_index", 0)
    uv1 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1800, 120)
    uv1.set_editor_property("coordinate_index", 1)
    uv2 = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureCoordinate, -1800, 240)
    uv2.set_editor_property("coordinate_index", 2)
    vcol = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexColor, -1800, 360)

    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 520)
    snow_p.set_editor_property("collection", mpc); snow_p.set_editor_property("parameter_name", "SnowParams")
    region_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 660)
    region_p.set_editor_property("collection", mpc); region_p.set_editor_property("parameter_name", "RegionParams")
    gwr_u_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 800)
    gwr_u_p.set_editor_property("collection", mpc); gwr_u_p.set_editor_property("parameter_name", "GwrBasisU")
    gwr_v_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 940)
    gwr_v_p.set_editor_property("collection", mpc); gwr_v_p.set_editor_property("parameter_name", "GwrBasisV")
    winter_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 1080)
    winter_p.set_editor_property("collection", mpc); winter_p.set_editor_property("parameter_name", "WinterParams")
    sun_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 1220)
    sun_p.set_editor_property("collection", mpc); sun_p.set_editor_property("parameter_name", "WinterSunDir")
    nw_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1800, 1360)
    nw_p.set_editor_property("collection", mpc); nw_p.set_editor_property("parameter_name", "NonWinterParams")

    # Compute exact per-building-centroid GWR lookup UV (zero corner/edge bleed across adjacent buildings!)
    gwr_uv_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1320, 740)
    gwr_uv_node.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    gwr_uv_node.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "UV2", "VCol", "GwrU", "GwrV"]))
    gwr_uv_node.set_editor_property("code", """
int meshNFloors = int(floor(VCol.g * 255.0 + 0.5));
bool hasMeshData = (meshNFloors <= 240);
float2 sampleXY = hasMeshData ? (WP.xy + UV2.xy) : (WP.xy - WN.xy * 120.0);
float2 rel = sampleXY - GwrU.xy;
float u = dot(rel, GwrU.zw);
float vRaw = dot(rel, GwrV.xy);
float valid = (GwrV.z > 0.5 && u >= 0.0 && u <= 1.0 && vRaw >= 0.0 && vRaw <= 1.0) ? 1.0 : 0.0;
return float3(saturate(u), saturate(1.0 - vRaw), valid);
""")
    must_connect_expr(wpos, "", gwr_uv_node, "WP")
    must_connect_expr(wnor, "", gwr_uv_node, "WN")
    must_connect_expr(uv2, "", gwr_uv_node, "UV2")
    must_connect_expr(vcol, "RGB", gwr_uv_node, "VCol")
    must_connect_expr(gwr_u_p, "", gwr_uv_node, "GwrU")
    must_connect_expr(gwr_v_p, "", gwr_uv_node, "GwrV")

    gwr_uv_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1040, 700)
    gwr_uv_mask.set_editor_property("r", True); gwr_uv_mask.set_editor_property("g", True)
    gwr_uv_mask.set_editor_property("b", False); gwr_uv_mask.set_editor_property("a", False)
    must_connect_expr(gwr_uv_node, "", gwr_uv_mask, "")

    gwr_valid_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1040, 820)
    gwr_valid_mask.set_editor_property("r", False); gwr_valid_mask.set_editor_property("g", False)
    gwr_valid_mask.set_editor_property("b", True); gwr_valid_mask.set_editor_property("a", False)
    must_connect_expr(gwr_uv_node, "", gwr_valid_mask, "")

    s_gwr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -760, 680)
    s_gwr.set_editor_property("parameter_name", "GwrAttrTex")
    s_gwr.texture = gwr_tex
    s_gwr.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(gwr_uv_mask, "", s_gwr, "UVs")

    gwr_pack = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -480, 700)
    gwr_pack.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    gwr_pack.set_editor_property("inputs", make_custom_inputs(["S", "SAlpha", "Valid"]))
    gwr_pack.set_editor_property("code", """
if (Valid < 0.5) return float4(0.0, 0.0, 0.0, 0.0);
return float4(S.r, S.g, S.b, SAlpha);
""")
    must_connect_expr(s_gwr, "RGB", gwr_pack, "S")
    must_connect_expr(s_gwr, "A", gwr_pack, "SAlpha")
    must_connect_expr(gwr_valid_mask, "", gwr_pack, "Valid")

    # True wall-plane tangent UV for stucco/stone/roof micro-textures (zero diagonal stretching on angled walls!)
    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1320, -300)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_custom.set_editor_property("code", """
float2 wn2 = normalize(WN.xy + float2(1e-5, 0.0));
float2 wallTan = float2(-wn2.y, wn2.x);
float uWall = dot(WP.xy, wallTan);
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0036;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    must_connect_expr(wpos, "", uv_custom, "WP")
    must_connect_expr(wnor, "", uv_custom, "WN")

    wall_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1020, -380)
    wall_uv.set_editor_property("r", True); wall_uv.set_editor_property("g", True)
    wall_uv.set_editor_property("b", False); wall_uv.set_editor_property("a", False)
    must_connect_expr(uv_custom, "", wall_uv, "")

    roof_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1020, -180)
    roof_uv.set_editor_property("r", False); roof_uv.set_editor_property("g", False)
    roof_uv.set_editor_property("b", True); roof_uv.set_editor_property("a", True)
    must_connect_expr(uv_custom, "", roof_uv, "")

    s_stucco = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, -520)
    s_stucco.texture = stucco_diff; must_connect_expr(wall_uv, "", s_stucco, "UVs")
    s_roof = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, -280)
    s_roof.texture = roof_diff; must_connect_expr(roof_uv, "", s_roof, "UVs")
    s_rao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, -60)
    s_rao.texture = roof_ao if roof_ao else roof_diff; s_rao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(roof_uv, "", s_rao, "UVs")
    s_stone = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, 160)
    s_stone.texture = stone_diff; must_connect_expr(wall_uv, "", s_stone, "UVs")

    s_snor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, 960)
    s_snor.texture = stucco_nor; s_snor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_snor, "UVs")
    s_rnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, 1160)
    s_rnor.texture = roof_nor; s_rnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(roof_uv, "", s_rnor, "UVs")
    s_stnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -720, 1360)
    s_stnor.texture = stone_nor; s_stnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_stnor, "UVs")

    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissBuildingsGWR_FacadeBaked_V6")
    facade.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "UV0", "UV1", "VCol", "VAlpha",
        "StuccoCol", "RoofCol", "RoofAO", "StoneCol",
        "SnowP", "RegionP", "GwrData", "WinterP", "SunDir", "NonWinterP"
    ]))
    facade.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float distSoft = smoothstep(320.0, 1250.0, distM);
float altM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (altM >= 900.0 && altM < 1650.0);
bool isHighAlpine = (altM >= 1650.0);

// Decode geometry-baked per-building & per-wall-face layout (UAlpenRideBuildingLifecycleReceiver)
int meshNBays   = int(floor(VCol.r * 255.0 + 0.5));
int meshNFloors = int(floor(VCol.g * 255.0 + 0.5));
bool hasMeshData = (meshNFloors <= 240);

// Decode live BFS GWR attributes sampled at building centroid (uniform across entire building!)
int gwrArch   = int(floor(GwrData.r * 255.0 + 0.5));
int gwrFloors = int(floor(GwrData.g * 255.0 + 0.5));
float gwrEra  = GwrData.b;
bool hasGwr   = (gwrArch >= 1 && gwrArch <= 7);

// 100% per-building coherent geographic seeds (NEVER splits shutter/stucco/roof colors mid-house!)
float2 fallbackCell = floor(WP.xy / 3600.0);
float seed  = hasMeshData
    ? saturate(VCol.b * (255.0 / 254.0))
    : frac(sin(dot(fallbackCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = hasMeshData
    ? saturate(VAlpha * (255.0 / 254.0))
    : frac(sin(dot(fallbackCell, float2(269.5, 183.3))) * 43758.5453);
float seed3 = frac(seed * 13.37 + seed2 * 7.91);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// Resolve architectural archetype:
//   0 = Historic Swiss Stucco + Shutters
//   1 = Modern Multi-Family / Commercial Ribbon Glazing
//   2 = Rural Weathered Timber Barn
//   3 = Alpine Larch Chalet / High-Alpine Stone
//   4 = Modern Single-Family (clean contemporary render, slim anthracite frames)
//   5 = Utility / Garage / Shed / Industrial
//   6 = Church / Chapel / Sacred Building
int arch = 0;
if (hasGwr)
{
    if (gwrArch == 1) arch = 0;
    else if (gwrArch == 2) arch = 1;
    else if (gwrArch == 3) arch = 2;
    else if (gwrArch == 4) arch = 3;
    else if (gwrArch == 5) arch = 4;
    else if (gwrArch == 6) arch = 5;
    else if (gwrArch == 7) arch = 6;
}
else
{
    if (isHighAlpine || (isAlpineZone && seed > 0.32)) arch = 3;
    else if (seed > 0.68) arch = 1;
    else if (seed > 0.52 && seed < 0.68) arch = 2;
}

// 1. Roof shading (WN.z > 0.22 catches all pitched roofs, dormers & steep gables — NEVER windows on roofs!)
if (WN.z > 0.22)
{
    float3 roofTint;
    float roofRough = 0.72;
    if (hasGwr)
    {
        if (arch == 6)      { roofTint = float3(0.16, 0.24, 0.22); roofRough = 0.48; }
        else if (arch == 5) { roofTint = float3(0.24, 0.25, 0.27); roofRough = 0.58; }
        else if (arch == 2) { roofTint = float3(0.27, 0.16, 0.12); roofRough = 0.80; }
        else if (arch == 1 || arch == 4)
        {
            bool isModernEra = (gwrEra > 0.68 || gwrEra < 0.01);
            roofTint = isModernEra ? float3(0.18, 0.19, 0.22) : float3(0.36, 0.21, 0.15);
            roofRough = isModernEra ? 0.56 : 0.72;
        }
        else
        {
            roofTint = (seed > 0.42) ? float3(0.47, 0.22, 0.14) : float3(0.38, 0.20, 0.13);
            roofRough = 0.76;
        }
    }
    else
    {
        if (isHighAlpine)      roofTint = (seed > 0.35) ? float3(0.24, 0.25, 0.27) : float3(0.32, 0.30, 0.28);
        else if (isAlpineZone) roofTint = (seed > 0.38) ? float3(0.21, 0.22, 0.24) : float3(0.38, 0.23, 0.17);
        else
        {
            roofTint = float3(0.46, 0.24, 0.16);
            if (seed > 0.68)      roofTint = float3(0.20, 0.21, 0.23);
            else if (seed > 0.40) roofTint = float3(0.35, 0.21, 0.15);
        }
        roofRough = (seed > 0.55 || isAlpineZone || isHighAlpine) ? 0.60 : 0.74;
    }

    float tileAO = lerp(0.55, 1.06, clamp(RoofAO.r, 0.2, 1.0));
    float3 rCol = pow(max(RoofCol, 0.001), 1.10) * roofTint * tileAO * lerp(0.84, 1.06, grimeN);
    float rLum = dot(rCol, float3(0.30, 0.59, 0.11));
    rCol = lerp(rCol, float3(rLum, rLum, rLum * 1.04), distSoft * 0.38);

    // Winter Phase 2 aspect-aware roof snow + Snow Ultra eave crust
    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float2 s2d = normalize(SunDir.xy + float2(0.0, -0.001));
    float aspectRoof = dot(normalize(WN.xy + float2(0.0, 0.001)), s2d) * smoothstep(0.08, 0.35, length(WN.xy));
    float meltRoof = saturate(0.25 + WinterP.y * 0.45 + (1.0 - saturate(WinterP.x / 1.4)) * 0.40);
    float roofSnow = saturate(aboveSnow * smoothstep(0.30, 0.58, WN.z - max(0.0, aspectRoof) * 0.14 * meltRoof) * 0.97);
    float eaveCrust = smoothstep(0.006, 0.018, length(fwidth(WN))) * roofSnow;
    float3 roofSnowCol = lerp(float3(0.73, 0.83, 0.97), float3(0.96, 0.98, 1.00), smoothstep(0.36, 0.76, WN.z) + eaveCrust * 0.25);
    rCol = lerp(rCol, roofSnowCol, roofSnow);
    roofRough = lerp(roofRough, 0.52, roofSnow);
    return float4(rCol, roofRough);
}

// 1b. Roof eaves undersides / overhanging soffits (WN.z < -0.12)
if (WN.z < -0.12)
{
    float3 soffitCol = (arch == 2 || arch == 3) ? float3(0.22, 0.14, 0.09) : (StuccoCol * 0.62);
    return float4(soffitCol, 0.88);
}

// 2. Curved farm silos / round towers
float curv = length(fwidth(WN.xy));
if ((!hasMeshData && curv > 0.015) || (hasMeshData && meshNBays == 0 && curv > 0.012))
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.68, 0.68, 0.65), StoneCol * 0.74, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

// Wall-plane tangent coordinates for surface wood/plaster micro-detail
float2 wn2 = normalize(WN.xy + float2(1e-5, 0.0));
float2 wallTan = float2(-wn2.y, wn2.x);
float uCoord = dot(WP.xy, wallTan);

// Resolve exact facade bay & floor coordinates (baked per-wall geometry vs safe fallback)
float uBay, vFloor, roofClearM, peakClearM, hAboveGroundCm;
int bayIdx, floorIdx, effNBays, effNFloors;
bool inSolidMargin = false;

if (hasMeshData)
{
    uBay = UV0.x;
    vFloor = UV0.y;
    roofClearM = min(UV1.x, UV1.y);
    peakClearM = 0.5 * (UV1.x + UV1.y);
    hAboveGroundCm = vFloor * 300.0 + 55.0;
    effNBays = meshNBays;
    effNFloors = meshNFloors;
    if (effNBays <= 0 || uBay < 0.0 || uBay >= float(effNBays))
    {
        inSolidMargin = true;
        bayIdx = 0;
    }
    else
    {
        bayIdx = int(floor(uBay));
    }
    floorIdx = int(floor(vFloor));
}
else
{
    float storyH = (arch == 1) ? 300.0 : ((arch == 4) ? 295.0 : 305.0);
    float bayW = (arch == 1) ? 340.0 : ((arch == 2) ? 400.0 : 290.0);
    hAboveGroundCm = WP.z - RegionP.z;
    uBay = uCoord / bayW;
    vFloor = (hAboveGroundCm - 55.0) / storyH;
    roofClearM = 4.0;
    peakClearM = 4.0;
    effNBays = 4;
    effNFloors = (hasGwr && gwrFloors >= 1 && gwrFloors <= 8) ? gwrFloors : 4;
    bayIdx = int(floor(uBay));
    floorIdx = int(floor(vFloor));
    inSolidMargin = (length(fwidth(WN)) > 0.0025) || (abs(WN.z) > 0.10);
}

float fu = frac(uBay);
float fv = frac(vFloor);
float vCoord = hAboveGroundCm;
bool isBelowPlinth = (vFloor < 0.0);
bool isGroundFloor = (floorIdx == 0 && !isBelowPlinth);
bool inGableZone = (floorIdx >= effNFloors);

float wHash = frac(sin(dot(float2(float(bayIdx) + seed * 37.0, float(floorIdx) + seed2 * 19.0), float2(127.1, 311.7))) * 43758.5453);

// 3. Base wall material per Swiss archetype
float3 baseCol;
float rough = 0.85;

if (arch == 2)
{
    // Rural Swiss weathered vertical timber barn boards
    float board = 0.74 + 0.26 * smoothstep(0.06, 0.20, frac(uCoord / 18.0));
    float grain = 0.88 + 0.12 * sin(vCoord * 0.035 + floor(uCoord / 18.0) * 4.7);
    float3 barnCol = (seed2 > 0.45) ? float3(0.28, 0.22, 0.17) : float3(0.35, 0.24, 0.16);
    baseCol = barnCol * board * grain * lerp(0.86, 1.06, StuccoCol.r);
    rough = 0.88;
}
else if (arch == 5)
{
    // Utility / garage / shed / industrial hall
    float rib = 0.90 + 0.10 * sin(uCoord * 0.18);
    float3 utilCol = (seed2 > 0.5) ? float3(0.56, 0.57, 0.58) : float3(0.46, 0.45, 0.43);
    baseCol = saturate(StuccoCol * utilCol * rib * lerp(0.86, 1.04, grimeN));
    rough = 0.86;
}
else if (arch == 6)
{
    // Church / chapel / sacred building: Jura limestone / warm ashlar plaster
    float3 churchCol = lerp(StoneCol * float3(1.06, 1.03, 0.96), StuccoCol * float3(1.08, 1.04, 0.94), 0.58);
    baseCol = saturate(churchCol * lerp(0.88, 1.04, grimeN));
    rough = 0.88;
}
else if (arch == 1)
{
    // Modern Swiss apartment block / commercial building
    float3 modTint = (seed2 < 0.35) ? float3(0.93, 0.93, 0.91)
                   : ((seed2 < 0.70) ? float3(0.81, 0.82, 0.81) : float3(0.90, 0.87, 0.81));
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * modTint * lerp(0.91, 1.04, grimeN));
    rough = 0.80;
}
else if (arch == 4)
{
    // Modern single-family home: crisp cool off-white / warm greige render
    float3 sfTint = (seed2 < 0.5) ? float3(0.98, 0.97, 0.94) : float3(0.86, 0.84, 0.80);
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * sfTint * lerp(0.91, 1.04, grimeN));
    rough = 0.82;
}
else if (arch == 3 && !isHighAlpine)
{
    // Authentic Swiss Alpine chalet: masonry whitewashed ground floor + weathered larch upper storeys!
    if (floorIdx <= 0)
    {
        baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * float3(1.04, 1.01, 0.94) * lerp(0.88, 1.04, grimeN));
        rough = 0.86;
    }
    else
    {
        float plank = 0.78 + 0.22 * smoothstep(0.08, 0.22, frac(vCoord / 21.0));
        float woodVar = 0.90 + 0.10 * sin(uCoord * 0.012 + floor(vCoord / 21.0) * 3.1);
        float3 larchCol = (seed2 > 0.5) ? float3(0.40, 0.25, 0.15) : float3(0.32, 0.21, 0.14);
        baseCol = larchCol * plank * woodVar * lerp(0.88, 1.08, StuccoCol.r);
        rough = 0.84;
    }
}
else if (isHighAlpine)
{
    float3 stoneBase = lerp(StoneCol * float3(0.88, 0.87, 0.84), StuccoCol * float3(1.10, 1.08, 1.02), (seed > 0.42) ? 0.72 : 0.22);
    baseCol = saturate(stoneBase * lerp(0.86, 1.04, grimeN));
    rough = 0.90;
}
else
{
    // Historic Swiss village core stucco (chalk white / warm cream / soft ochre)
    float3 wallTint = float3(1.06, 1.03, 0.95);
    if (seed < 0.25)      wallTint = float3(1.04, 1.05, 1.06);
    else if (seed < 0.52) wallTint = float3(1.13, 1.03, 0.88);
    else                  wallTint = float3(1.03, 0.99, 0.91);
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * wallTint * lerp(0.89, 1.05, grimeN));
}

// Ground plinth AO + Snow Ultra #4 banked winter snowdrifts around building's TRUE ground plinth!
float plinthAO = smoothstep(-20.0, 110.0, hAboveGroundCm);
baseCol *= lerp(0.72, 1.0, plinthAO);
if (WinterP.x > 0.10)
{
    float driftWave = 30.0 + 34.0 * sin(uCoord * 0.008 + seed * 6.28) + 16.0 * cos(uCoord * 0.023 - seed2 * 4.5);
    float driftTopCm = clamp(WinterP.x * 74.0 + driftWave, 18.0, 122.0);
    float snowPlinth = smoothstep(driftTopCm + 14.0, driftTopCm - 12.0, hAboveGroundCm) * smoothstep(0.10, 0.32, WinterP.x);
    float contactCrease = smoothstep(driftTopCm + 26.0, driftTopCm + 4.0, hAboveGroundCm) * smoothstep(driftTopCm - 8.0, driftTopCm + 4.0, hAboveGroundCm) * smoothstep(0.10, 0.32, WinterP.x);
    baseCol *= lerp(1.0, 0.72, contactCrease * 0.65);
    if (snowPlinth > 0.02)
    {
        float3 driftCol = lerp(float3(0.72, 0.82, 0.95), float3(0.94, 0.96, 1.00), smoothstep(driftTopCm - 65.0, driftTopCm, hAboveGroundCm));
        return float4(lerp(baseCol, driftCol, snowPlinth * 0.94), lerp(rough, 0.58, snowPlinth));
    }
}

// Solid dressed Swiss stone/concrete foundation plinth below Ground Floor (zero half-buried windows!)
if (isBelowPlinth)
{
    float3 plinthCol = (arch == 1 || arch == 4 || arch == 5)
        ? (StuccoCol * float3(0.58, 0.59, 0.60))
        : (StoneCol * 0.74);
    return float4(plinthCol * lerp(0.72, 1.0, saturate((hAboveGroundCm + 30.0) / 85.0)), 0.88);
}

// Horizontal architectural floor slabs & stringcourses (only on main rectangular storeys below eave!)
if (arch == 1 && !inGableZone && (fv < 0.13 || fv > 0.94))
{
    float3 slabCol = (fv < 0.13) ? float3(0.58, 0.59, 0.61) : float3(0.46, 0.47, 0.49);
    return float4(slabCol * lerp(0.78, 1.0, plinthAO), 0.76);
}
if (arch != 1 && arch != 5 && !inGableZone && floorIdx > 0 && fv < 0.04)
{
    return float4(lerp(baseCol * 0.78, StoneCol * 0.68, 0.45), 0.86);
}

// Non-Winter Phase 3: Swiss chalet timber balcony + summer geranium flowerboxes (upper floors only!)
if (arch == 3 && !isHighAlpine && !inGableZone && floorIdx >= 1 && !inSolidMargin && fv >= 0.04 && fv < 0.23)
{
    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));
    if (warmBloom > 0.15 && distM < 220.0 && fv >= 0.155 && fv < 0.23 && sin(uCoord * 0.045 + seed * 6.2) > -0.18)
    {
        float gF = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.14), float2(127.1, 311.7))) * 43758.5453);
        float3 leafG = float3(0.06, 0.22, 0.06);
        float3 gerRed = (seed3 > 0.32) ? float3(0.76, 0.06, 0.10) : float3(0.84, 0.18, 0.34);
        return float4(lerp(leafG, gerRed, smoothstep(0.38, 0.72, gF) * warmBloom), 0.76);
    }
    if (fv < 0.21)
    {
        float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));
        float topRail = smoothstep(0.18, 0.21, fv);
        return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);
    }
}

// Subtle eave shadow right below roof line
if (roofClearM < 0.24)
{
    baseCol *= lerp(0.76, 1.0, saturate(roofClearM / 0.24));
}

// Solid corner masonry piers, narrow walls, dormer cheeks, parapets -> NEVER draw sliced windows!
if (inSolidMargin)
{
    return float4(baseCol, rough);
}

// 4. Gable attic triangle above WallEaveZ: clean gable wall + centered attic window(s) strictly clear of pitched roofs!
if (inGableZone)
{
    if (floorIdx == effNFloors && (arch == 0 || arch == 3 || arch == 4) && effNBays >= 1)
    {
        // Constant across the window box: vertical peak headroom above attic window top (fv=0.64)
        float peakAboveWinTopM = peakClearM - (0.64 - fv) * 3.0;
        if (peakAboveWinTopM > 0.90 && roofClearM > 0.30)
        {
            float uCenter = 0.5 * float(effNBays);
            float du;
            if (effNBays >= 4 && peakAboveWinTopM > 1.45)
            {
                // Two neat symmetric attic windows on wide tall Swiss gables
                du = abs(abs(uBay - uCenter) - 0.85);
            }
            else
            {
                // Single centered Swiss attic window right under the ridge peak
                du = abs(uBay - uCenter);
            }
            bool inAtticGlass = (du < 0.18 && fv > 0.20 && fv < 0.62);
            bool inAtticFrame = (du < 0.22 && fv > 0.16 && fv < 0.66);
            bool inAtticSill  = (du < 0.24 && fv > 0.12 && fv <= 0.16);
            if (inAtticGlass)
            {
                bool muntin = (du < 0.015) || (abs(fv - 0.41) < 0.018);
                if (muntin) return float4(float3(0.78, 0.78, 0.76), 0.48);
                float3 V = normalize(CP - WP);
                float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
                return float4(lerp(float3(0.05, 0.07, 0.09), float3(0.28, 0.38, 0.48), fres * 0.46), 0.05);
            }
            if (inAtticFrame) return float4(float3(0.78, 0.78, 0.76), 0.56);
            if (inAtticSill)  return float4(StoneCol * 0.74, 0.80);
        }
    }
    return float4(baseCol, rough);
}

// Guard against odd stepped roof notches slicing a top-floor window
if (roofClearM < 0.22)
{
    return float4(baseCol, rough);
}

// 5. Ground-floor entrances (EXACTLY ONE doorway per facade on chosen bay!)
if (isGroundFloor)
{
    int doorBay = (effNBays >= 3) ? (effNBays / 2) : ((seed > 0.5) ? 0 : (effNBays - 1));
    if (arch == 2 && bayIdx == doorBay && fu > 0.14 && fu < 0.86 && fv < 0.82)
    {
        float brace = (abs(fu - 0.50) < 0.025) ? 0.65 : 1.0;
        return float4(float3(0.14, 0.10, 0.07) * brace, 0.88);
    }
    if (arch == 5 && (bayIdx == doorBay || wHash > 0.55) && fu > 0.12 && fu < 0.88 && fv < 0.78)
    {
        float slat = 0.86 + 0.14 * sin(fv * 90.0);
        return float4(float3(0.24, 0.25, 0.27) * slat, 0.62);
    }
    if (arch != 2 && arch != 5 && arch != 6 && effNBays >= 2 && seed2 > 0.30 && bayIdx == doorBay && fu > 0.30 && fu < 0.70 && fv < 0.78)
    {
        bool dFrame = (fu < 0.34 || fu > 0.66 || fv > 0.73);
        bool fanlight = (fv > 0.60 && fv <= 0.73 && fu >= 0.35 && fu <= 0.65);
        if (fanlight) return float4(float3(0.08, 0.10, 0.13), 0.10);
        float3 doorCol = (arch == 1 || arch == 4) ? float3(0.16, 0.17, 0.19) : float3(0.22, 0.15, 0.10);
        return float4(dFrame ? float3(0.72, 0.71, 0.69) : doorCol, dFrame ? 0.66 : 0.52);
    }
}

// 6. Regular storey windows per archetype (100% aligned, whole bays, zero clipped corners!)
if (arch == 5)
{
    bool inVent = (wHash > 0.65) && (fu > 0.26 && fu < 0.74 && fv > 0.64 && fv < 0.82);
    if (inVent) return float4(float3(0.08, 0.09, 0.11), 0.28);
    return float4(baseCol, rough);
}

if (arch == 6)
{
    bool inLancet = (fu > 0.35 && fu < 0.65 && fv > 0.18 && fv < 0.84);
    bool inArchFrame = (fu > 0.31 && fu < 0.69 && fv > 0.14 && fv < 0.88);
    if (inLancet) return float4(float3(0.08, 0.10, 0.14), 0.12);
    if (inArchFrame) return float4(StoneCol * 0.78, 0.84);
    return float4(baseCol, rough);
}

if (arch == 1)
{
    // Modern Swiss apartment block / commercial ribbon glazing (symmetric bays inside corner piers!)
    bool inModWin = (fu > 0.07 && fu < 0.93 && fv > 0.22 && fv < 0.86);
    bool inModFrame = (fu > 0.05 && fu < 0.95 && fv > 0.19 && fv < 0.89);
    if (inModWin)
    {
        bool mullion = (abs(fu - 0.35) < 0.012) || (abs(fu - 0.65) < 0.012);
        if (mullion) return float4(float3(0.15, 0.16, 0.18), 0.38);
        float3 V = normalize(CP - WP);
        float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
        float3 glassCol = lerp(float3(0.05, 0.07, 0.09), float3(0.32, 0.42, 0.52), fres * 0.62);
        return float4(glassCol, 0.04);
    }
    if (inModFrame) return float4(float3(0.17, 0.18, 0.20), 0.44);
    return float4(baseCol, rough);
}

if (arch == 2)
{
    bool inLoft = (floorIdx >= 1 && wHash > 0.45) && (fu > 0.36 && fu < 0.64 && fv > 0.38 && fv < 0.72);
    if (inLoft) return float4(float3(0.04, 0.04, 0.04), 0.82);
    return float4(baseCol, rough);
}

if (arch == 4)
{
    // Modern single-family home: sleek anthracite frames, NO heritage shutters!
    bool inSfWin = (fu > 0.18 && fu < 0.82 && fv > 0.24 && fv < 0.80);
    bool inSfFrame = (fu > 0.15 && fu < 0.85 && fv > 0.21 && fv < 0.83);
    if (inSfWin)
    {
        bool div = (abs(fu - 0.50) < 0.012);
        if (div) return float4(float3(0.15, 0.16, 0.18), 0.36);
        float3 V = normalize(CP - WP);
        float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
        return float4(lerp(float3(0.05, 0.07, 0.09), float3(0.30, 0.40, 0.50), fres * 0.55), 0.04);
    }
    if (inSfFrame) return float4(float3(0.16, 0.17, 0.19), 0.46);
    return float4(baseCol, rough);
}

// Historic Swiss (arch 0) & Alpine Chalet (arch 3): rhythmic mullioned Swiss windows + coherent per-house shutters!
float winMargin = isHighAlpine ? 0.32 : 0.28;
bool inWin = (fu > winMargin && fu < (1.0 - winMargin) && fv > 0.28 && fv < 0.76);
bool inFrame = (fu > (winMargin - 0.035) && fu < (1.0 - winMargin + 0.035) && fv > 0.24 && fv < 0.80);
bool inSill = (fu > (winMargin - 0.055) && fu < (1.0 - winMargin + 0.055) && fv > 0.195 && fv <= 0.24);
bool inSillShadow = (fu > (winMargin - 0.05) && fu < (1.0 - winMargin + 0.05) && fv > 0.145 && fv <= 0.195);
bool hasShutters = (seed2 > 0.22) && !isHighAlpine;
bool inShutter = hasShutters && ((fu > 0.105 && fu <= (winMargin - 0.035)) || (fu >= (1.0 - winMargin + 0.035) && fu < 0.895)) && (fv > 0.245 && fv < 0.795);
bool inShutterShadow = hasShutters && ((fu > 0.090 && fu <= 0.105) || (fu >= 0.895 && fu < 0.910)) && (fv > 0.235 && fv < 0.785);

if (inWin)
{
    bool muntin = (abs(fu - 0.50) < 0.015) || (abs(fv - 0.52) < 0.018);
    if (muntin) return float4(float3(0.80, 0.80, 0.78), 0.46);
    float3 V = normalize(CP - WP);
    float vU = dot(V.xy, wallTan);
    float vN = max(0.28, abs(dot(V, WN)));
    float fres = pow(1.0 - saturate(vN), 3.0);
    float2 pUV = float2((fu - winMargin) / (1.0 - 2.0 * winMargin), (fv - 0.28) / 0.48);
    float2 roomUV = pUV - float2(vU, V.z) * (0.28 / vN);
    float revealAO = smoothstep(0.0, 0.16, pUV.x) * smoothstep(1.0, 0.84, pUV.x) * smoothstep(1.0, 0.78, pUV.y);
    float3 roomWall = lerp(float3(0.04, 0.05, 0.06), float3(0.11, 0.10, 0.09), saturate(roomUV.y * 0.8));
    float blindLine = 0.52 + frac(wHash * 9.7) * 0.38;
    if (wHash > 0.55 && pUV.y > blindLine)
    {
        roomWall = lerp(roomWall, float3(0.28, 0.27, 0.25), 0.75);
    }
    float3 glassOut = lerp(roomWall * lerp(0.35, 1.0, revealAO), float3(0.30, 0.40, 0.50), fres * 0.48);
    return float4(glassOut, 0.04);
}
if (inFrame)
{
    float frameAO = (fv > 0.76) ? 0.66 : 0.95;
    return float4(float3(0.80, 0.80, 0.78) * frameAO, 0.55);
}
if (inSill)
{
    float warmBloom = saturate(1.0 - saturate(WinterP.x * 2.5) - saturate(NonWinterP.y * 0.90) - saturate((SnowP.y - 0.35) * 1.4));
    if (warmBloom > 0.18 && distM < 180.0 && wHash > 0.46 && fu > (winMargin - 0.01) && fu < (1.0 - winMargin + 0.01))
    {
        float fDot = frac(sin(dot(floor(float2(uCoord, vCoord) * 0.18), float2(127.1, 311.7))) * 43758.5453);
        float3 gerCol = (wHash > 0.76) ? float3(0.86, 0.20, 0.36) : float3(0.78, 0.05, 0.09);
        return float4(lerp(float3(0.06, 0.21, 0.05), gerCol, smoothstep(0.35, 0.68, fDot) * warmBloom), 0.74);
    }
    float sillSnow = smoothstep(0.10, 0.45, WinterP.x) * smoothstep(0.20, 0.235, fv);
    return float4(lerp(StoneCol * 0.74, float3(0.92, 0.95, 1.00), sillSnow * 0.90), lerp(0.80, 0.56, sillSnow));
}
if (inSillShadow) baseCol *= lerp(1.0, 0.64, (fv - 0.145) / 0.05);
if (inShutterShadow) baseCol *= 0.74;
if (inShutter)
{
    // Rich authentic Swiss shutter palette (100% consistent per building!)
    float3 shutCol;
    if (seed > 0.45)      shutCol = float3(0.08, 0.19, 0.11); // Classic Swiss forest green
    else if (seed > 0.26) shutCol = float3(0.26, 0.09, 0.08); // Heritage oxblood red
    else if (seed > 0.12) shutCol = float3(0.15, 0.19, 0.23); // Lake Zurich slate blue-grey
    else                  shutCol = float3(0.19, 0.20, 0.22); // Anthracite charcoal
    float slats = 0.78 + 0.22 * sin(fv * 110.0);
    return float4(shutCol * slats, 0.66);
}

return float4(baseCol, rough);
""")
    must_connect_expr(wpos, "", facade, "WP")
    must_connect_expr(cpos, "", facade, "CP")
    must_connect_expr(wnor, "", facade, "WN")
    must_connect_expr(uv0, "", facade, "UV0")
    must_connect_expr(uv1, "", facade, "UV1")
    must_connect_expr(vcol, "RGB", facade, "VCol")
    must_connect_expr(vcol, "A", facade, "VAlpha")
    must_connect_expr(s_stucco, "", facade, "StuccoCol")
    must_connect_expr(s_roof, "", facade, "RoofCol")
    must_connect_expr(s_rao, "", facade, "RoofAO")
    must_connect_expr(s_stone, "", facade, "StoneCol")
    must_connect_expr(snow_p, "", facade, "SnowP")
    must_connect_expr(region_p, "", facade, "RegionP")
    must_connect_expr(gwr_pack, "", facade, "GwrData")
    must_connect_expr(winter_p, "", facade, "WinterP")
    must_connect_expr(sun_p, "", facade, "SunDir")
    must_connect_expr(nw_p, "", facade, "NonWinterP")

    b_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 200, -280)
    b_col.set_editor_property("r", True); b_col.set_editor_property("g", True)
    b_col.set_editor_property("b", True); b_col.set_editor_property("a", False)
    must_connect_expr(facade, "", b_col, "")
    must_connect_prop(b_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    b_rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 200, -120)
    b_rgh.set_editor_property("r", False); b_rgh.set_editor_property("g", False)
    b_rgh.set_editor_property("b", False); b_rgh.set_editor_property("a", True)
    must_connect_expr(facade, "", b_rgh, "")
    must_connect_prop(b_rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    # Night & Winter-Cozy window glow synced 100% to baked UV0/UV1/VCol!
    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 320)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_custom_inputs([
        "WP", "WN", "UV0", "UV1", "VCol", "VAlpha", "SnowP", "RegionP", "GwrData", "WinterP"
    ]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
float winterCozy = saturate((WinterP.x - 0.12) / 0.35) * 0.42;
float glowLvl = max(nightGlow, winterCozy);
if (glowLvl < 0.01 || WN.z > 0.22 || WN.z < -0.12) return float3(0.0, 0.0, 0.0);

int gwrArch = int(floor(GwrData.r * 255.0 + 0.5));
int gwrFloors = int(floor(GwrData.g * 255.0 + 0.5));
bool hasGwr = (gwrArch >= 1 && gwrArch <= 7);
if (hasGwr && GwrData.a < 0.25) return float3(0.0, 0.0, 0.0);

int meshNBays   = int(floor(VCol.r * 255.0 + 0.5));
int meshNFloors = int(floor(VCol.g * 255.0 + 0.5));
bool hasMeshData = (meshNFloors <= 240);

float2 fallbackCell = floor(WP.xy / 3600.0);
float seed  = hasMeshData ? saturate(VCol.b * (255.0 / 254.0)) : frac(sin(dot(fallbackCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = hasMeshData ? saturate(VAlpha * (255.0 / 254.0)) : frac(sin(dot(fallbackCell, float2(269.5, 183.3))) * 43758.5453);
float absEleM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (absEleM >= 900.0 && absEleM < 1650.0);
bool isHighAlpine = (absEleM >= 1650.0);

int arch = 0;
if (hasGwr)
{
    if (gwrArch == 1) arch = 0;
    else if (gwrArch == 2) arch = 1;
    else if (gwrArch == 3) arch = 2;
    else if (gwrArch == 4) arch = 3;
    else if (gwrArch == 5) arch = 4;
    else if (gwrArch == 6) arch = 5;
    else if (gwrArch == 7) arch = 6;
}
else
{
    if (isHighAlpine || (isAlpineZone && seed > 0.32)) arch = 3;
    else if (seed > 0.68) arch = 1;
    else if (seed > 0.52 && seed < 0.68) arch = 2;
}
if (arch == 2 || arch == 5 || arch == 6) return float3(0.0, 0.0, 0.0);

float uBay, vFloor, roofClearM, peakClearM;
int bayIdx, floorIdx, effNBays, effNFloors;
if (hasMeshData)
{
    uBay = UV0.x;
    vFloor = UV0.y;
    roofClearM = min(UV1.x, UV1.y);
    peakClearM = 0.5 * (UV1.x + UV1.y);
    effNBays = meshNBays;
    effNFloors = meshNFloors;
    if (effNBays <= 0 || uBay < 0.0 || uBay >= float(effNBays) || vFloor < 0.0) return float3(0.0, 0.0, 0.0);
    bayIdx = int(floor(uBay));
    floorIdx = int(floor(vFloor));
}
else
{
    if (length(fwidth(WN)) > 0.0025 || abs(WN.z) > 0.10) return float3(0.0, 0.0, 0.0);
    float2 wn2 = normalize(WN.xy + float2(1e-5, 0.0));
    float2 wallTan = float2(-wn2.y, wn2.x);
    float storyH = (arch == 1) ? 300.0 : ((arch == 4) ? 295.0 : 305.0);
    float bayW = (arch == 1) ? 340.0 : 290.0;
    uBay = dot(WP.xy, wallTan) / bayW;
    vFloor = (WP.z - RegionP.z - 55.0) / storyH;
    if (vFloor < 0.0) return float3(0.0, 0.0, 0.0);
    roofClearM = 4.0; peakClearM = 4.0;
    effNBays = 4;
    effNFloors = (hasGwr && gwrFloors >= 1 && gwrFloors <= 8) ? gwrFloors : 4;
    bayIdx = int(floor(uBay));
    floorIdx = int(floor(vFloor));
}

float fu = frac(uBay);
float fv = frac(vFloor);
bool inWin = false;

if (floorIdx >= effNFloors)
{
    if (floorIdx == effNFloors && (arch == 0 || arch == 3 || arch == 4) && effNBays >= 1)
    {
        float peakAboveWinTopM = peakClearM - (0.64 - fv) * 3.0;
        if (peakAboveWinTopM > 0.90 && roofClearM > 0.30)
        {
            float uCenter = 0.5 * float(effNBays);
            float du = (effNBays >= 4 && peakAboveWinTopM > 1.45) ? abs(abs(uBay - uCenter) - 0.85) : abs(uBay - uCenter);
            inWin = (du < 0.18 && fv > 0.20 && fv < 0.62);
        }
    }
}
else if (roofClearM >= 0.22)
{
    int doorBay = (effNBays >= 3) ? (effNBays / 2) : ((seed > 0.5) ? 0 : (effNBays - 1));
    if (floorIdx == 0 && effNBays >= 2 && seed2 > 0.30 && bayIdx == doorBay)
    {
        inWin = (fv > 0.60 && fv <= 0.73 && fu >= 0.35 && fu <= 0.65);
    }
    else
    {
        float winMargin = isHighAlpine ? 0.32 : 0.28;
        inWin = (arch == 1)
            ? (fu > 0.07 && fu < 0.93 && fv > 0.22 && fv < 0.86)
            : ((arch == 4)
                ? (fu > 0.18 && fu < 0.82 && fv > 0.24 && fv < 0.80)
                : (fu > winMargin && fu < (1.0 - winMargin) && fv > 0.28 && fv < 0.76));
    }
}

if (!inWin) return float3(0.0, 0.0, 0.0);
float h = frac(sin(dot(float2(float(bayIdx) + seed * 37.0, float(floorIdx) + seed2 * 19.0), float2(127.1, 311.7))) * 43758.5453);
float litThresh = lerp(0.76, (arch == 1) ? 0.48 : 0.62, saturate(nightGlow * 1.4));
if (h < litThresh) return float3(0.0, 0.0, 0.0);
float3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));
return warmCol * lerp(0.60, 1.05, fv) * glowLvl * 2.1;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(uv0, "", em_hlsl, "UV0")
    must_connect_expr(uv1, "", em_hlsl, "UV1")
    must_connect_expr(vcol, "RGB", em_hlsl, "VCol")
    must_connect_expr(vcol, "A", em_hlsl, "VAlpha")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_expr(region_p, "", em_hlsl, "RegionP")
    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")
    must_connect_expr(winter_p, "", em_hlsl, "WinterP")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    bnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 1040)
    bnor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    bnor.set_editor_property("inputs", make_custom_inputs(["WN", "SNor", "RNor", "StNor"]))
    bnor.set_editor_property("code", """
if (WN.z > 0.22) return normalize(lerp(float3(0,0,1), RNor, 0.85));
return normalize(lerp(SNor, StNor, 0.25));
""")
    must_connect_expr(wnor, "", bnor, "WN")
    must_connect_expr(s_snor, "", bnor, "SNor")
    must_connect_expr(s_rnor, "", bnor, "RNor")
    must_connect_expr(s_stnor, "", bnor, "StNor")
    must_connect_prop(bnor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGWR] Rebuilt & saved unified geometry-baked {path} (GWR + FacadeUV + Winter/Summer/SnowUltra)!")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    gwr_tex = import_gwr_texture()
    ensure_mpc_vector_param(mpc, "GwrBasisU", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ensure_mpc_vector_param(mpc, "GwrBasisV", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    eal.save_asset(f"{DEST_MAT}/MPC_AlpenWeather", only_if_is_dirty=False)
    rebuild_buildings_shader(mpc, gwr_tex)
    unreal.log("[AlpenGWR] === UNIFIED SWISS BUILDINGS SHADER DONE! ===")


if __name__ == "__main__":
    main()
