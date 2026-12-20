"""
AlpenRide GWR Prototype (Wangen SZ corridor):
1. Imports T_WangenGWR.png (uncompressed BGRA8, linear, nearest, no mips, clamp)
2. Adds GwrBasisU / GwrBasisV vector parameters to MPC_AlpenWeather (preserving all existing params)
3. Rebuilds M_SwissBuildings3D to drive architectural archetype, roof tint, era patina,
   floor spacing, and dusk/night window lighting from real BFS GWR data inside Wangen SZ,
   falling back 100% unchanged outside the Wangen SZ map bounds.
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
    if not os.path.exists(GWR_PNG):
        raise RuntimeError(f"Missing GWR PNG: {GWR_PNG}")
    full_path = f"{DEST_DATA}/T_WangenGWR"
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

    # Exact byte-preserving uncompressed linear nearest sampling (no mip bleed across adjacent buildings!)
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
            unreal.log(f"[AlpenGWR] MPC param already exists: {name}")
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

    wpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionWorldPosition, -1650, -320)
    cpos = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCameraPositionWS, -1650, -180)
    wnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionVertexNormalWS, -1650, -40)
    snow_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 100)
    snow_p.set_editor_property("collection", mpc)
    snow_p.set_editor_property("parameter_name", "SnowParams")
    region_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 240)
    region_p.set_editor_property("collection", mpc)
    region_p.set_editor_property("parameter_name", "RegionParams")

    gwr_u_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 420)
    gwr_u_p.set_editor_property("collection", mpc)
    gwr_u_p.set_editor_property("parameter_name", "GwrBasisU")
    gwr_v_p = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCollectionParameter, -1650, 560)
    gwr_v_p.set_editor_property("collection", mpc)
    gwr_v_p.set_editor_property("parameter_name", "GwrBasisV")

    # Compute exact GWR lookup UV via dot products against CesiumGeoreference-projected East/North basis vectors
    gwr_uv_node = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1260, 460)
    gwr_uv_node.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    gwr_uv_node.set_editor_property("inputs", make_custom_inputs(["WP", "GwrU", "GwrV"]))
    gwr_uv_node.set_editor_property("code", """
float2 rel = WP.xy - GwrU.xy;
float u = dot(rel, GwrU.zw);
float vRaw = dot(rel, GwrV.xy);
float valid = (GwrV.z > 0.5 && u >= 0.0 && u <= 1.0 && vRaw >= 0.0 && vRaw <= 1.0) ? 1.0 : 0.0;
return float3(saturate(u), saturate(1.0 - vRaw), valid);
""")
    must_connect_expr(wpos, "", gwr_uv_node, "WP")
    must_connect_expr(gwr_u_p, "", gwr_uv_node, "GwrU")
    must_connect_expr(gwr_v_p, "", gwr_uv_node, "GwrV")

    gwr_uv_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1000, 440)
    gwr_uv_mask.set_editor_property("r", True); gwr_uv_mask.set_editor_property("g", True)
    gwr_uv_mask.set_editor_property("b", False); gwr_uv_mask.set_editor_property("a", False)
    must_connect_expr(gwr_uv_node, "", gwr_uv_mask, "")

    gwr_valid_mask = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -1000, 560)
    gwr_valid_mask.set_editor_property("r", False); gwr_valid_mask.set_editor_property("g", False)
    gwr_valid_mask.set_editor_property("b", True); gwr_valid_mask.set_editor_property("a", False)
    must_connect_expr(gwr_uv_node, "", gwr_valid_mask, "")

    s_gwr = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSampleParameter2D, -720, 420)
    s_gwr.set_editor_property("parameter_name", "GwrAttrTex")
    s_gwr.texture = gwr_tex
    s_gwr.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(gwr_uv_mask, "", s_gwr, "UVs")

    # Combine RGBA sample + valid flag into a single float4 passed to custom HLSL
    gwr_pack = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -460, 440)
    gwr_pack.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    gwr_pack.set_editor_property("inputs", make_custom_inputs(["S", "SAlpha", "Valid"]))
    gwr_pack.set_editor_property("code", """
if (Valid < 0.5) return float4(0.0, 0.0, 0.0, 0.0);
return float4(S.r, S.g, S.b, SAlpha);
""")
    must_connect_expr(s_gwr, "RGB", gwr_pack, "S")
    must_connect_expr(s_gwr, "A", gwr_pack, "SAlpha")
    must_connect_expr(gwr_valid_mask, "", gwr_pack, "Valid")

    uv_custom = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -1260, -240)
    uv_custom.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    uv_custom.set_editor_property("inputs", make_custom_inputs(["WP", "WN"]))
    uv_custom.set_editor_property("code", """
float uWall = (abs(WN.x) > abs(WN.y)) ? WP.y : WP.x;
float2 wallUV = float2(uWall, WP.z) * 0.0028;
float2 roofUV = WP.xy * 0.0036;
return float4(wallUV.x, wallUV.y, roofUV.x, roofUV.y);
""")
    must_connect_expr(wpos, "", uv_custom, "WP")
    must_connect_expr(wnor, "", uv_custom, "WN")

    wall_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -980, -320)
    wall_uv.set_editor_property("r", True); wall_uv.set_editor_property("g", True)
    wall_uv.set_editor_property("b", False); wall_uv.set_editor_property("a", False)
    must_connect_expr(uv_custom, "", wall_uv, "")

    roof_uv = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, -980, -120)
    roof_uv.set_editor_property("r", False); roof_uv.set_editor_property("g", False)
    roof_uv.set_editor_property("b", True); roof_uv.set_editor_property("a", True)
    must_connect_expr(uv_custom, "", roof_uv, "")

    s_stucco = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, -480)
    s_stucco.texture = stucco_diff; must_connect_expr(wall_uv, "", s_stucco, "UVs")
    s_roof = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, -240)
    s_roof.texture = roof_diff; must_connect_expr(roof_uv, "", s_roof, "UVs")
    s_rao = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, -20)
    s_rao.texture = roof_ao if roof_ao else roof_diff; s_rao.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_LINEAR_COLOR
    must_connect_expr(roof_uv, "", s_rao, "UVs")
    s_stone = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, 180)
    s_stone.texture = stone_diff; must_connect_expr(wall_uv, "", s_stone, "UVs")

    s_snor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, 700)
    s_snor.texture = stucco_nor; s_snor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_snor, "UVs")
    s_rnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, 900)
    s_rnor.texture = roof_nor; s_rnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(roof_uv, "", s_rnor, "UVs")
    s_stnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionTextureSample, -680, 1100)
    s_stnor.texture = stone_nor; s_stnor.sampler_type = unreal.MaterialSamplerType.SAMPLERTYPE_NORMAL
    must_connect_expr(wall_uv, "", s_stnor, "UVs")

    facade = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, -180)
    facade.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT4)
    facade.set_editor_property("description", "SwissBuildingsGWR_V5")
    facade.set_editor_property("inputs", make_custom_inputs([
        "WP", "CP", "WN", "StuccoCol", "RoofCol", "RoofAO", "StoneCol", "SnowP", "RegionP", "GwrData"
    ]))
    facade.set_editor_property("code", """
float distM = length(WP - CP) * 0.01;
float distSoft = smoothstep(320.0, 1250.0, distM);
float altM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (altM >= 900.0 && altM < 1650.0);
bool isHighAlpine = (altM >= 1650.0);

// Decode real BFS GWR attributes when inside Wangen SZ corridor!
int gwrArch = int(floor(GwrData.r * 255.0 + 0.5));
int gwrFloors = int(floor(GwrData.g * 255.0 + 0.5));
float gwrEra = GwrData.b; // 0 = unknown, >0 maps 1880..2026
bool hasGwr = (gwrArch >= 1 && gwrArch <= 7);

float2 bCell = floor(WP.xy / 1800.0);
float seed  = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell, float2(269.5, 183.3))) * 43758.5453);
float seed3 = frac(sin(dot(bCell, float2(419.2, 371.9))) * 43758.5453);
float grimeN = 0.5 + 0.5 * sin(WP.x * 0.004 + sin(WP.y * 0.005) * 1.7) * cos(WP.z * 0.006);

// Resolve archetype:
//   0 = Historic Swiss Stucco + Shutters
//   1 = Modern Multi-Family / Commercial Ribbon-Glazing
//   2 = Rural Weathered Timber Barn
//   3 = Alpine Larch Chalet / High-Alpine Stone
//   4 = Modern Single-Family (clean contemporary render, dark slate roof, slim anthracite frames)
//   5 = Utility / Garage / Shed / Industrial (no residential windows!)
//   6 = Church / Chapel / Sacred Building (stone masonry + slate/copper roof)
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
    else if (seed > 0.50 && seed < 0.68) arch = 2;
}

// 1. Roof shading driven by GWR archetype & era!
if (WN.z > 0.34)
{
    float3 roofTint;
    float roofRough = 0.72;
    if (hasGwr)
    {
        if (arch == 6)      { roofTint = float3(0.16, 0.24, 0.22); roofRough = 0.48; } // Patinated copper/slate church roof
        else if (arch == 5) { roofTint = float3(0.24, 0.25, 0.27); roofRough = 0.58; } // Corrugated/dark utility roof
        else if (arch == 2) { roofTint = float3(0.27, 0.16, 0.12); roofRough = 0.80; } // Aged dark farm barn tiles
        else if (arch == 1 || arch == 4)
        {
            // Post-1985 modern charcoal/anthracite roof vs warm older clay tile
            bool isModernEra = (gwrEra > 0.68 || gwrEra < 0.01);
            roofTint = isModernEra ? float3(0.18, 0.19, 0.22) : float3(0.36, 0.21, 0.15);
            roofRough = isModernEra ? 0.56 : 0.72;
        }
        else // Historic Swiss village core terracotta!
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

    float aboveSnow = smoothstep(-2000.0, 10000.0, WP.z - SnowP.x) * saturate(SnowP.y);
    float roofSnow = aboveSnow * smoothstep(0.34, 0.65, WN.z) * 0.92;
    rCol = lerp(rCol, float3(0.87, 0.91, 0.97), roofSnow);
    roofRough = lerp(roofRough, 0.42, roofSnow);
    return float4(rCol, roofRough);
}

// 2. Curved farm silos / round towers
float curv = length(fwidth(WN.xy));
if (curv > 0.012)
{
    float band = 0.90 + 0.10 * sin(WP.z * 0.08);
    float3 siloCol = lerp(StuccoCol * float3(0.68, 0.68, 0.65), StoneCol * 0.74, 0.35) * band * lerp(0.82, 1.04, grimeN);
    return float4(siloCol, 0.88);
}

bool xMajor = abs(WN.x) > abs(WN.y);
float uCoord = (xMajor ? WP.y : WP.x) + seed3 * 240.0;
float vCoord = WP.z;
float hAboveRoadCm = WP.z - RegionP.z;
bool isGroundFloor = (hAboveRoadCm >= -120.0 && hAboveRoadCm < 260.0);

float storyH = (arch == 1) ? 300.0 : ((arch == 4) ? 295.0 : (isHighAlpine ? 305.0 : (315.0 + seed2 * 35.0)));
if (hasGwr && gwrFloors >= 1 && gwrFloors <= 6)
{
    // Slightly taller ground/floor heights on fewer-storey historic homes vs compact 4-5 floor blocks
    storyH = (gwrFloors >= 4) ? 290.0 : ((gwrFloors <= 2 && arch == 0) ? 325.0 : 302.0);
}
float bayW = (arch == 1) ? 380.0 : ((arch == 2) ? 420.0 : ((arch == 4) ? 320.0 : ((arch == 6) ? 360.0 : (265.0 + seed3 * 55.0))));
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float wHash = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);
bool nearCorner = (curv > 0.003);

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
    // Utility / garage / shed / industrial hall: muted mineral grey concrete or dark corrugated cladding
    float rib = 0.90 + 0.10 * sin(uCoord * 0.18);
    float3 utilCol = (seed2 > 0.5) ? float3(0.56, 0.57, 0.58) : float3(0.46, 0.45, 0.43);
    baseCol = saturate(StuccoCol * utilCol * rib * lerp(0.86, 1.04, grimeN));
    rough = 0.86;
}
else if (arch == 6)
{
    // Church / chapel / sacred building: pale Swiss Jura limestone / warm ashlar plaster
    float3 churchCol = lerp(StoneCol * float3(1.06, 1.03, 0.96), StuccoCol * float3(1.08, 1.04, 0.94), 0.58);
    baseCol = saturate(churchCol * lerp(0.88, 1.04, grimeN));
    rough = 0.88;
}
else if (arch == 1)
{
    // Modern Swiss apartment block / commercial building
    float3 modTint = (seed2 < 0.35) ? float3(0.92, 0.92, 0.90)
                   : ((seed2 < 0.70) ? float3(0.79, 0.80, 0.79) : float3(0.89, 0.86, 0.80));
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * modTint * lerp(0.90, 1.04, grimeN));
    rough = 0.80;
}
else if (arch == 4)
{
    // Modern single-family home: crisp cool off-white / warm greige render
    float3 sfTint = (seed2 < 0.5) ? float3(0.98, 0.97, 0.94) : float3(0.86, 0.84, 0.80);
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * sfTint * lerp(0.90, 1.04, grimeN));
    rough = 0.82;
}
else if (arch == 3 && !isHighAlpine)
{
    float plank = 0.78 + 0.22 * smoothstep(0.08, 0.22, frac(vCoord / 21.0));
    float woodVar = 0.90 + 0.10 * sin(uCoord * 0.012 + floor(vCoord / 21.0) * 3.1);
    float3 larchCol = (seed2 > 0.5) ? float3(0.40, 0.25, 0.15) : float3(0.32, 0.21, 0.14);
    baseCol = larchCol * plank * woodVar * lerp(0.88, 1.08, StuccoCol.r);
    rough = 0.84;
}
else if (isHighAlpine)
{
    float3 stoneBase = lerp(StoneCol * float3(0.88, 0.87, 0.84), StuccoCol * float3(1.10, 1.08, 1.02), (seed > 0.42) ? 0.72 : 0.22);
    baseCol = saturate(stoneBase * lerp(0.86, 1.04, grimeN));
    rough = 0.90;
}
else
{
    // Historic Swiss village core stucco (warm ochre / soft sand / chalk white)
    float3 wallTint = float3(1.10, 1.05, 0.94);
    if (seed < 0.20)      wallTint = float3(1.06, 1.07, 1.08);
    else if (seed < 0.46) wallTint = float3(1.15, 1.03, 0.85);
    else                  wallTint = float3(1.04, 0.99, 0.90);
    baseCol = saturate(pow(max(StuccoCol, 0.001), 0.96) * wallTint * lerp(0.88, 1.05, grimeN));
}

float plinthAO = smoothstep(-20.0, 110.0, hAboveRoadCm);
baseCol *= lerp(0.68, 1.0, plinthAO);

if (arch == 1 && (fv < 0.14 || fv > 0.94))
{
    float3 slabCol = (fv < 0.14) ? float3(0.56, 0.57, 0.59) : float3(0.45, 0.46, 0.48);
    return float4(slabCol * lerp(0.75, 1.0, plinthAO), 0.76);
}
if (arch != 1 && arch != 5 && fv < 0.045) return float4(StoneCol * 0.62, 0.88);
if (arch == 3 && !isHighAlpine && fv >= 0.045 && fv < 0.21)
{
    float baluster = smoothstep(0.32, 0.48, abs(frac(uCoord / 18.0) - 0.5));
    float topRail = smoothstep(0.18, 0.21, fv);
    return float4(lerp(float3(0.28, 0.17, 0.10), float3(0.46, 0.30, 0.18), max(baluster * 0.75, topRail)), 0.80);
}
if (fv > 0.94) baseCol *= lerp(0.72, 1.0, (1.0 - fv) / 0.06);

if (isGroundFloor && !nearCorner)
{
    if (arch == 2 && wHash > 0.50 && fu > 0.16 && fu < 0.84 && fv < 0.82)
    {
        float brace = (abs(fu - 0.50) < 0.025) ? 0.65 : 1.0;
        return float4(float3(0.14, 0.10, 0.07) * brace, 0.88);
    }
    if (arch == 5 && wHash > 0.45 && fu > 0.14 && fu < 0.86 && fv < 0.78)
    {
        // Clean garage / utility shutter door
        float slat = 0.86 + 0.14 * sin(fv * 90.0);
        return float4(float3(0.24, 0.25, 0.27) * slat, 0.62);
    }
    if (arch != 2 && arch != 5 && arch != 6 && wHash > 0.72 && fu > 0.32 && fu < 0.68 && fv < 0.76)
    {
        bool dFrame = (fu < 0.36 || fu > 0.64 || fv > 0.71);
        return float4(dFrame ? float3(0.55, 0.55, 0.54) : float3(0.16, 0.15, 0.14), dFrame ? 0.68 : 0.55);
    }
}

if (nearCorner) return float4(baseCol, rough);

// Utility / garage / shed: plain walls with occasional narrow high clerestory slot
if (arch == 5)
{
    bool inVent = (wHash > 0.72) && (fu > 0.28 && fu < 0.72 && fv > 0.66 && fv < 0.82);
    if (inVent) return float4(float3(0.08, 0.09, 0.11), 0.28);
    return float4(baseCol, rough);
}

// Church / chapel: tall lancet stone-framed windows
if (arch == 6)
{
    bool inLancet = (fu > 0.36 && fu < 0.64 && fv > 0.20 && fv < 0.84);
    bool inArchFrame = (fu > 0.32 && fu < 0.68 && fv > 0.16 && fv < 0.88);
    if (inLancet) return float4(float3(0.08, 0.10, 0.14), 0.12);
    if (inArchFrame) return float4(StoneCol * 0.78, 0.84);
    return float4(baseCol, rough);
}

// Modern Apartment / Commercial ribbon glazing
if (arch == 1)
{
    bool inModWin = (wHash > 0.12) && (fu > 0.08 && fu < 0.92 && fv > 0.24 && fv < 0.86);
    bool inModFrame = (wHash > 0.12) && (fu > 0.06 && fu < 0.94 && fv > 0.21 && fv < 0.89);
    if (inModWin)
    {
        bool mullion = (abs(fu - 0.36) < 0.012) || (abs(fu - 0.64) < 0.012);
        if (mullion) return float4(float3(0.16, 0.17, 0.19), 0.38);
        float3 V = normalize(CP - WP);
        float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
        float3 glassCol = lerp(float3(0.05, 0.07, 0.09), float3(0.32, 0.42, 0.52), fres * 0.65);
        return float4(glassCol, 0.04);
    }
    if (inModFrame) return float4(float3(0.18, 0.19, 0.21), 0.44);
    return float4(baseCol, rough);
}

// Agricultural Barn: small dark hayloft openings only
if (arch == 2)
{
    bool inLoft = (wHash > 0.62) && (fu > 0.36 && fu < 0.64 && fv > 0.38 && fv < 0.72);
    if (inLoft) return float4(float3(0.04, 0.04, 0.04), 0.82);
    return float4(baseCol, rough);
}

// Modern Single-Family: sleek slim anthracite frames, NO heritage shutters!
if (arch == 4)
{
    bool hasModSf = (wHash > 0.26);
    bool inSfWin = hasModSf && (fu > 0.20 && fu < 0.80 && fv > 0.26 && fv < 0.78);
    bool inSfFrame = hasModSf && (fu > 0.17 && fu < 0.83 && fv > 0.23 && fv < 0.81);
    if (inSfWin)
    {
        bool div = (abs(fu - 0.50) < 0.012);
        if (div) return float4(float3(0.16, 0.17, 0.19), 0.36);
        float3 V = normalize(CP - WP);
        float fres = pow(1.0 - saturate(abs(dot(V, WN))), 3.0);
        return float4(lerp(float3(0.05, 0.07, 0.09), float3(0.30, 0.40, 0.50), fres * 0.55), 0.04);
    }
    if (inSfFrame) return float4(float3(0.17, 0.18, 0.20), 0.46);
    return float4(baseCol, rough);
}

// Historic Swiss (arch 0) & Alpine Chalet (arch 3): classic mullioned windows + shutters
float winMargin = isHighAlpine ? 0.33 : 0.29;
bool hasWin = (wHash > 0.24);
bool inWin = hasWin && (fu > winMargin && fu < (1.0 - winMargin) && fv > 0.28 && fv < 0.76);
bool inFrame = hasWin && (fu > (winMargin - 0.035) && fu < (1.0 - winMargin + 0.035) && fv > 0.24 && fv < 0.80);
bool inSill = hasWin && (fu > (winMargin - 0.06) && fu < (1.0 - winMargin + 0.06) && fv > 0.20 && fv <= 0.24);
bool inSillShadow = hasWin && (fu > (winMargin - 0.05) && fu < (1.0 - winMargin + 0.05) && fv > 0.14 && fv <= 0.20);
bool inShutter = hasWin && ((fu > 0.11 && fu <= (winMargin - 0.035)) || (fu >= (1.0 - winMargin + 0.035) && fu < 0.89)) && (fv > 0.25 && fv < 0.79);

if (inWin)
{
    bool muntin = (abs(fu - 0.50) < 0.015) || (abs(fv - 0.52) < 0.018);
    if (muntin) return float4(float3(0.78, 0.78, 0.76), 0.46);
    float3 V = normalize(CP - WP);
    float vU = xMajor ? V.y : V.x;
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
    float frameAO = (fv > 0.76) ? 0.64 : 0.94;
    return float4(float3(0.78, 0.78, 0.76) * frameAO, 0.55);
}
if (inSill) return float4(StoneCol * 0.74, 0.80);
if (inSillShadow) baseCol *= lerp(1.0, 0.62, (fv - 0.14) / 0.06);
if (inShutter && seed2 > 0.24 && !isHighAlpine)
{
    float3 shutCol = (seed > 0.35) ? float3(0.10, 0.21, 0.13) : ((seed > 0.18) ? float3(0.28, 0.12, 0.10) : float3(0.22, 0.23, 0.25));
    float slats = 0.74 + 0.26 * sin(fv * 105.0);
    return float4(shutCol * slats, 0.68);
}

return float4(baseCol, rough);
""")
    must_connect_expr(wpos, "", facade, "WP")
    must_connect_expr(cpos, "", facade, "CP")
    must_connect_expr(wnor, "", facade, "WN")
    must_connect_expr(s_stucco, "", facade, "StuccoCol")
    must_connect_expr(s_roof, "", facade, "RoofCol")
    must_connect_expr(s_rao, "", facade, "RoofAO")
    must_connect_expr(s_stone, "", facade, "StoneCol")
    must_connect_expr(snow_p, "", facade, "SnowP")
    must_connect_expr(region_p, "", facade, "RegionP")
    must_connect_expr(gwr_pack, "", facade, "GwrData")

    b_col = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -280)
    b_col.set_editor_property("r", True); b_col.set_editor_property("g", True)
    b_col.set_editor_property("b", True); b_col.set_editor_property("a", False)
    must_connect_expr(facade, "", b_col, "")
    must_connect_prop(b_col, "", unreal.MaterialProperty.MP_BASE_COLOR)

    b_rgh = mat_lib.create_material_expression(mat, unreal.MaterialExpressionComponentMask, 160, -120)
    b_rgh.set_editor_property("r", False); b_rgh.set_editor_property("g", False)
    b_rgh.set_editor_property("b", False); b_rgh.set_editor_property("a", True)
    must_connect_expr(facade, "", b_rgh, "")
    must_connect_prop(b_rgh, "", unreal.MaterialProperty.MP_ROUGHNESS)

    em_hlsl = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -100, 180)
    em_hlsl.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    em_hlsl.set_editor_property("inputs", make_custom_inputs(["WP", "WN", "SnowP", "RegionP", "GwrData"]))
    em_hlsl.set_editor_property("code", """
float nightGlow = saturate(SnowP.w);
if (nightGlow < 0.01 || WN.z > 0.34) return float3(0.0, 0.0, 0.0);

int gwrArch = int(floor(GwrData.r * 255.0 + 0.5));
int gwrFloors = int(floor(GwrData.g * 255.0 + 0.5));
bool hasGwr = (gwrArch >= 1 && gwrArch <= 7);
if (hasGwr && GwrData.a < 0.25) return float3(0.0, 0.0, 0.0); // Barns, garages, sheds stay dark!

float2 bCell = floor(WP.xy / 1800.0);
float seed  = frac(sin(dot(bCell, float2(127.1, 311.7))) * 43758.5453);
float seed2 = frac(sin(dot(bCell + 19.3, float2(269.5, 183.3))) * 43758.5453);
float seed3 = frac(sin(dot(bCell + 41.7, float2(419.2, 371.9))) * 43758.5453);
float absEleM = RegionP.x + WP.z * 0.01;
bool isAlpineZone = (absEleM > 820.0);
bool isHighAlpine = (absEleM > 1420.0);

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
    else if (seed > 0.50 && seed < 0.68) arch = 2;
}
if (arch == 2 || arch == 5 || arch == 6) return float3(0.0, 0.0, 0.0);

float uCoord = ((abs(WN.x) > abs(WN.y)) ? WP.y : WP.x) + seed3 * 240.0;
float vCoord = WP.z;
float storyH = (arch == 1) ? 300.0 : ((arch == 4) ? 295.0 : (isHighAlpine ? 305.0 : (315.0 + seed2 * 35.0)));
if (hasGwr && gwrFloors >= 1 && gwrFloors <= 6)
{
    storyH = (gwrFloors >= 4) ? 290.0 : ((gwrFloors <= 2 && arch == 0) ? 325.0 : 302.0);
}
float bayW = (arch == 1) ? 380.0 : ((arch == 4) ? 320.0 : (265.0 + seed3 * 55.0));
float2 winIdx = floor(float2(uCoord / bayW, vCoord / storyH));
float fu = frac(uCoord / bayW);
float fv = frac(vCoord / storyH);
bool inWin = (arch == 1)
    ? (fu > 0.08 && fu < 0.92 && fv > 0.24 && fv < 0.86)
    : ((arch == 4)
        ? (fu > 0.20 && fu < 0.80 && fv > 0.26 && fv < 0.78)
        : (fu > 0.29 && fu < 0.71 && fv > 0.28 && fv < 0.76));
if (!inWin) return float3(0.0, 0.0, 0.0);
float h = frac(sin(dot(winIdx + bCell * 7.3, float2(127.1, 311.7))) * 43758.5453);
float litThresh = (arch == 1) ? 0.48 : 0.62;
if (h < litThresh) return float3(0.0, 0.0, 0.0);
float3 warmCol = lerp(float3(1.0, 0.56, 0.20), float3(1.0, 0.78, 0.42), frac(h * 7.3));
return warmCol * lerp(0.60, 1.05, fv) * nightGlow * 2.1;
""")
    must_connect_expr(wpos, "", em_hlsl, "WP")
    must_connect_expr(wnor, "", em_hlsl, "WN")
    must_connect_expr(snow_p, "", em_hlsl, "SnowP")
    must_connect_expr(region_p, "", em_hlsl, "RegionP")
    must_connect_expr(gwr_pack, "", em_hlsl, "GwrData")
    must_connect_prop(em_hlsl, "", unreal.MaterialProperty.MP_EMISSIVE_COLOR)

    bnor = mat_lib.create_material_expression(mat, unreal.MaterialExpressionCustom, -140, 740)
    bnor.set_editor_property("output_type", unreal.CustomMaterialOutputType.CMOT_FLOAT3)
    bnor.set_editor_property("inputs", make_custom_inputs(["WN", "SNor", "RNor", "StNor"]))
    bnor.set_editor_property("code", """
if (WN.z > 0.34) return normalize(lerp(float3(0,0,1), RNor, 0.85));
return normalize(lerp(SNor, StNor, 0.25));
""")
    must_connect_expr(wnor, "", bnor, "WN")
    must_connect_expr(s_snor, "", bnor, "SNor")
    must_connect_expr(s_rnor, "", bnor, "RNor")
    must_connect_expr(s_stnor, "", bnor, "StNor")
    must_connect_prop(bnor, "", unreal.MaterialProperty.MP_NORMAL)

    mat_lib.recompile_material(mat)
    eal.save_asset(path, only_if_is_dirty=False)
    unreal.log(f"[AlpenGWR] Rebuilt & saved {path} with live Wangen SZ GWR archetype shader!")


def main():
    mpc = unreal.load_asset(f"{DEST_MAT}/MPC_AlpenWeather")
    if not mpc:
        raise RuntimeError("Missing MPC_AlpenWeather!")
    gwr_tex = import_gwr_texture()
    ensure_mpc_vector_param(mpc, "GwrBasisU", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    ensure_mpc_vector_param(mpc, "GwrBasisV", unreal.LinearColor(0.0, 0.0, 0.0, 0.0))
    eal.save_asset(f"{DEST_MAT}/MPC_AlpenWeather", only_if_is_dirty=False)
    rebuild_buildings_shader(mpc, gwr_tex)
    unreal.log("[AlpenGWR] === DONE! ===")


if __name__ == "__main__":
    main()
