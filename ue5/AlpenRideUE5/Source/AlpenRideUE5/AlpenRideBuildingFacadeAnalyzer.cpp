#include "AlpenRideBuildingFacadeAnalyzer.h"

#include "Cesium3DTileset.h"
#include "CesiumGeoreference.h"
#include "CesiumLoadedTile.h"
#include "CesiumPrimitiveFeatures.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/Texture2D.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "StaticMeshResources.h"

namespace
{
struct FDisjointSet
{
    TArray<int32> Parent;

    void Init(int32 Count)
    {
        Parent.SetNumUninitialized(Count);
        for (int32 i = 0; i < Count; ++i) Parent[i] = i;
    }

    int32 Find(int32 x)
    {
        int32 r = x;
        while (Parent[r] != r) r = Parent[r];
        while (Parent[x] != r)
        {
            const int32 Next = Parent[x];
            Parent[x] = r;
            x = Next;
        }
        return r;
    }

    void Unite(int32 a, int32 b)
    {
        a = Find(a);
        b = Find(b);
        if (a != b) Parent[b] = a;
    }
};

static uint64 SplitMix64(uint64 x)
{
    x += 0x9e3779b97f4a7c15ULL;
    x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9ULL;
    x = (x ^ (x >> 27)) * 0x94d049bb133111ebULL;
    return x ^ (x >> 31);
}

static FIntVector QuantizePos(const FVector& W, double GridCm)
{
    return FIntVector(
        FMath::FloorToInt(W.X / GridCm),
        FMath::FloorToInt(W.Y / GridCm),
        FMath::FloorToInt(W.Z / GridCm));
}

struct FWallFaceInfo
{
    int32 BldgIdx = -1;
    FVector NormalSum = FVector::ZeroVector;
    FVector NormalXY = FVector(1.0, 0.0, 0.0);
    FVector TangentXY = FVector(0.0, 1.0, 0.0);
    double UMin = 1e30, UMax = -1e30;
    double ZMin = 1e30, ZMax = -1e30;
    double WallWidth = 0.0;
    double WallHeight = 0.0;
    double WallEaveZ = 0.0;
    double WallBotZ = 0.0;

    // Conservative linear roof slope lines: zRoofL(u) = SlopeL * u + InterceptL
    double SlopeL = 0.0, InterceptL = 0.0;
    double SlopeR = 0.0, InterceptR = 0.0;

    int32 NBays = 0;
    int32 WallNFloors = 0;
    double MarginCm = 55.0;
    double BayW = 290.0;

    TArray<int32> Triangles;
};

struct FBuildingInfo
{
    double MinX = 1e30, MaxX = -1e30;
    double MinY = 1e30, MaxY = -1e30;
    double MinZ = 1e30, MaxZ = -1e30;
    double WallMinZ = 1e30, WallMaxZ = -1e30;
    double WeightedBotZSum = 0.0;
    double WeightedBotZWeight = 0.0;
    double MaxWallBotZ = -1e30;
    double MinWallBotZ = 1e30;
    double DominantEaveZ = -1e30;
    double DominantEaveWeight = 0.0;
    double FallbackMaxEaveZ = -1e30;

    FVector2D CenterXY = FVector2D::ZeroVector;
    double SpanXY = 0.0;
    double FloorZeroZ = 0.0;
    double StoryH = 300.0;
    int32 BldgNFloors = 1;
    uint8 Seed1 = 128;
    uint8 Seed2 = 128;
};
} // namespace

void UAlpenRideBuildingLifecycleReceiver::CustomizeMaterial(
    ICesiumLoadedTilePrimitive& TilePrimitive,
    UMaterialInstanceDynamic& Material,
    const UCesiumMaterialUserData* CesiumData,
    const CesiumGltf::Material& GltfMaterial)
{
    ICesium3DTilesetLifecycleEventReceiver::CustomizeMaterial(TilePrimitive, Material, CesiumData, GltfMaterial);

    if (GwrRuntimeTex)
    {
        Material.SetTextureParameterValue(TEXT("GwrAttrTex"), GwrRuntimeTex);
    }

    AnalyzeAndBakeMesh(TilePrimitive);
}

void UAlpenRideBuildingLifecycleReceiver::AnalyzeAndBakeMesh(ICesiumLoadedTilePrimitive& TilePrimitive)
{
    UStaticMeshComponent& MeshComp = TilePrimitive.GetMeshComponent();
    UStaticMesh* StaticMesh = MeshComp.GetStaticMesh();
    if (!StaticMesh || !StaticMesh->GetRenderData() || StaticMesh->GetRenderData()->LODResources.Num() == 0)
    {
        return;
    }

    FStaticMeshLODResources& LOD = StaticMesh->GetRenderData()->LODResources[0];
    if (LOD.Sections.Num() != 1)
    {
        return;
    }

    FPositionVertexBuffer& PosBuf = LOD.VertexBuffers.PositionVertexBuffer;
    FStaticMeshVertexBuffer& VertBuf = LOD.VertexBuffers.StaticMeshVertexBuffer;
    FRawStaticIndexBuffer& IdxBuf = LOD.IndexBuffer;

    // Must run BEFORE InitResources() uploads buffers to GPU!
    if (PosBuf.IsInitialized() || VertBuf.IsInitialized())
    {
        return;
    }

    const uint32 OrigNumVerts = PosBuf.GetNumVertices();
    if (OrigNumVerts < 3 || VertBuf.GetNumVertices() != OrigNumVerts)
    {
        return;
    }

    TArray<uint32> Indices;
    IdxBuf.GetCopy(Indices);
    const int32 NumTris = Indices.Num() / 3;
    if (NumTris <= 0 || NumTris > 250000)
    {
        return;
    }

    ACesium3DTileset& Tileset = TilePrimitive.GetLoadedTile().GetTilesetActor();
    const FTransform TileToWorld = MeshComp.GetRelativeTransform() * Tileset.GetActorTransform();

    // 1. Read original vertices (positions + tangents) and compute world-space triangle geometry
    TArray<FVector> WorldVerts;
    WorldVerts.SetNumUninitialized(OrigNumVerts);
    for (uint32 v = 0; v < OrigNumVerts; ++v)
    {
        WorldVerts[v] = TileToWorld.TransformPosition(FVector(PosBuf.VertexPosition(v)));
    }

    TArray<FVector> TriNormal;
    TArray<double> TriArea;
    TArray<uint8> TriIsWall;
    TriNormal.SetNumUninitialized(NumTris);
    TriArea.SetNumUninitialized(NumTris);
    TriIsWall.SetNumUninitialized(NumTris);

    for (int32 t = 0; t < NumTris; ++t)
    {
        const uint32 i0 = Indices[t * 3 + 0];
        const uint32 i1 = Indices[t * 3 + 1];
        const uint32 i2 = Indices[t * 3 + 2];
        if (i0 >= OrigNumVerts || i1 >= OrigNumVerts || i2 >= OrigNumVerts)
        {
            TriNormal[t] = FVector::UpVector;
            TriArea[t] = 0.0;
            TriIsWall[t] = 0;
            continue;
        }

        const FVector& W0 = WorldVerts[i0];
        const FVector& W1 = WorldVerts[i1];
        const FVector& W2 = WorldVerts[i2];
        const FVector Cross = FVector::CrossProduct(W1 - W0, W2 - W0);
        const double CrossLen = Cross.Size();
        TriArea[t] = 0.5 * CrossLen;

        FVector VertN = TileToWorld.TransformVectorNoScale(FVector(VertBuf.VertexTangentZ(i0))).GetSafeNormal();
        FVector N = (CrossLen > 1e-4) ? (Cross / CrossLen) : VertN;
        if (!VertN.IsNearlyZero() && FVector::DotProduct(N, VertN) < 0.0)
        {
            N = -N;
        }
        if (N.IsNearlyZero())
        {
            N = FVector::UpVector;
        }
        TriNormal[t] = N;
        TriIsWall[t] = (FMath::Abs(N.Z) < 0.22 && TriArea[t] > 50.0) ? 1 : 0;
    }

    // 2. Group triangles into discrete buildings via swisstopo glTF FeatureID (preferred) or 3D connected components
    TArray<int32> TriBldg;
    TriBldg.Init(-1, NumTris);
    int32 NumBuildings = 0;

    const FCesiumPrimitiveFeatures& Features = TilePrimitive.GetPrimitiveFeatures();
    const bool bHasFeatureIds = UCesiumPrimitiveFeaturesBlueprintLibrary::GetFeatureIDSets(Features).Num() > 0;
    TMap<int64, int32> FidToBldg;
    int32 AssignedByFid = 0;

    if (bHasFeatureIds)
    {
        for (int32 t = 0; t < NumTris; ++t)
        {
            const int64 Fid = UCesiumPrimitiveFeaturesBlueprintLibrary::GetFeatureIDFromFace(Features, t, 0);
            if (Fid >= 0)
            {
                int32* Found = FidToBldg.Find(Fid);
                if (!Found)
                {
                    const int32 NewId = NumBuildings++;
                    FidToBldg.Add(Fid, NewId);
                    TriBldg[t] = NewId;
                }
                else
                {
                    TriBldg[t] = *Found;
                }
                ++AssignedByFid;
            }
        }
    }

    // Quantized vertex map (15 cm grid) for building fallback AND contiguous coplanar wall-face clustering
    TMap<FIntVector, int32> QVertFirstTri;
    QVertFirstTri.Reserve(OrigNumVerts);
    TArray<FIntVector> VertQKey;
    VertQKey.SetNumUninitialized(OrigNumVerts);
    for (uint32 v = 0; v < OrigNumVerts; ++v)
    {
        VertQKey[v] = QuantizePos(WorldVerts[v], 15.0);
    }

    if (AssignedByFid < NumTris)
    {
        FDisjointSet BldgDSU;
        BldgDSU.Init(NumTris);

        for (int32 t = 0; t < NumTris; ++t)
        {
            if (TriBldg[t] >= 0) continue;
            for (int32 k = 0; k < 3; ++k)
            {
                const uint32 v = Indices[t * 3 + k];
                if (v >= OrigNumVerts) continue;
                const FIntVector Key = VertQKey[v];
                if (int32* ExistingTri = QVertFirstTri.Find(Key))
                {
                    BldgDSU.Unite(t, *ExistingTri);
                }
                else
                {
                    QVertFirstTri.Add(Key, t);
                }
            }
        }

        TMap<int32, int32> RootToBldg;
        for (int32 t = 0; t < NumTris; ++t)
        {
            if (TriBldg[t] >= 0) continue;
            const int32 Root = BldgDSU.Find(t);
            int32* Found = RootToBldg.Find(Root);
            if (!Found)
            {
                const int32 NewId = NumBuildings++;
                RootToBldg.Add(Root, NewId);
                TriBldg[t] = NewId;
            }
            else
            {
                TriBldg[t] = *Found;
            }
        }
    }

    if (NumBuildings <= 0)
    {
        return;
    }

    // 3. Group contiguous vertical wall triangles of the same building into coplanar wall faces!
    TArray<int32> WallTris;
    WallTris.Reserve(NumTris);
    TArray<int32> TriToWallIdx;
    TriToWallIdx.Init(-1, NumTris);
    for (int32 t = 0; t < NumTris; ++t)
    {
        if (TriIsWall[t])
        {
            TriToWallIdx[t] = WallTris.Num();
            WallTris.Add(t);
        }
    }

    const int32 NumWallTris = WallTris.Num();
    FDisjointSet FaceDSU;
    FaceDSU.Init(NumWallTris);

    // Build adjacency list per quantized vertex ONLY for wall triangles (fast O(W)!)
    TMap<FIntVector, TArray<int32, TInlineAllocator<6>>> WallQVertAdj;
    WallQVertAdj.Reserve(NumWallTris * 2);
    for (int32 w = 0; w < NumWallTris; ++w)
    {
        const int32 t = WallTris[w];
        for (int32 k = 0; k < 3; ++k)
        {
            const uint32 v = Indices[t * 3 + k];
            if (v < OrigNumVerts)
            {
                WallQVertAdj.FindOrAdd(VertQKey[v]).Add(w);
            }
        }
    }

    for (const auto& Pair : WallQVertAdj)
    {
        const auto& Adj = Pair.Value;
        const int32 N = Adj.Num();
        if (N < 2 || N > 24) continue;
        for (int32 i = 0; i < N; ++i)
        {
            const int32 wi = Adj[i];
            const int32 ti = WallTris[wi];
            const int32 bi = TriBldg[ti];
            const FVector& Ni = TriNormal[ti];
            const FVector& Pi = WorldVerts[Indices[ti * 3]];

            for (int32 j = i + 1; j < N; ++j)
            {
                const int32 wj = Adj[j];
                const int32 tj = WallTris[wj];
                if (TriBldg[tj] != bi) continue;
                const FVector& Nj = TriNormal[tj];
                // Normals within ~10 deg and coplanar within 22 cm
                if (FVector::DotProduct(Ni, Nj) > 0.984)
                {
                    const FVector& Pj = WorldVerts[Indices[tj * 3]];
                    if (FMath::Abs(FVector::DotProduct(Pj - Pi, Ni)) < 22.0)
                    {
                        FaceDSU.Unite(wi, wj);
                    }
                }
            }
        }
    }

    TMap<int32, int32> FaceRootToIdx;
    TArray<FWallFaceInfo> Faces;
    TArray<int32> TriFaceIdx;
    TriFaceIdx.Init(-1, NumTris);

    for (int32 w = 0; w < NumWallTris; ++w)
    {
        const int32 t = WallTris[w];
        const int32 Root = FaceDSU.Find(w);
        int32* Found = FaceRootToIdx.Find(Root);
        int32 FIdx = -1;
        if (!Found)
        {
            FIdx = Faces.Num();
            FaceRootToIdx.Add(Root, FIdx);
            FWallFaceInfo& Face = Faces.AddDefaulted_GetRef();
            Face.BldgIdx = TriBldg[t];
        }
        else
        {
            FIdx = *Found;
        }
        TriFaceIdx[t] = FIdx;
        Faces[FIdx].Triangles.Add(t);
        Faces[FIdx].NormalSum += TriNormal[t] * TriArea[t];
    }

    // 4. Compute per-building bounding boxes and per-wall-face 2D silhouettes (eave lines & roof slope lines!)
    TArray<FBuildingInfo> Buildings;
    Buildings.SetNum(NumBuildings);

    for (int32 t = 0; t < NumTris; ++t)
    {
        const int32 b = TriBldg[t];
        if (b < 0 || b >= NumBuildings) continue;
        FBuildingInfo& B = Buildings[b];
        for (int32 k = 0; k < 3; ++k)
        {
            const uint32 v = Indices[t * 3 + k];
            if (v >= OrigNumVerts) continue;
            const FVector& W = WorldVerts[v];
            B.MinX = FMath::Min(B.MinX, W.X);
            B.MaxX = FMath::Max(B.MaxX, W.X);
            B.MinY = FMath::Min(B.MinY, W.Y);
            B.MaxY = FMath::Max(B.MaxY, W.Y);
            B.MinZ = FMath::Min(B.MinZ, W.Z);
            B.MaxZ = FMath::Max(B.MaxZ, W.Z);
            if (TriIsWall[t])
            {
                B.WallMinZ = FMath::Min(B.WallMinZ, W.Z);
                B.WallMaxZ = FMath::Max(B.WallMaxZ, W.Z);
            }
        }
    }

    constexpr int32 NumBins = 32;
    double BinMaxZ[NumBins];
    double BinMinZ[NumBins];

    for (FWallFaceInfo& Face : Faces)
    {
        FVector Nxy(Face.NormalSum.X, Face.NormalSum.Y, 0.0);
        if (!Nxy.Normalize())
        {
            Nxy = FVector(1.0, 0.0, 0.0);
        }
        Face.NormalXY = Nxy;
        Face.TangentXY = FVector(-Nxy.Y, Nxy.X, 0.0);

        for (int32 t : Face.Triangles)
        {
            for (int32 k = 0; k < 3; ++k)
            {
                const FVector& W = WorldVerts[Indices[t * 3 + k]];
                const double u = FVector::DotProduct(W, Face.TangentXY);
                Face.UMin = FMath::Min(Face.UMin, u);
                Face.UMax = FMath::Max(Face.UMax, u);
                Face.ZMin = FMath::Min(Face.ZMin, W.Z);
                Face.ZMax = FMath::Max(Face.ZMax, W.Z);
            }
        }

        Face.WallWidth = FMath::Max(0.0, Face.UMax - Face.UMin);
        Face.WallHeight = FMath::Max(0.0, Face.ZMax - Face.ZMin);
        Face.WallEaveZ = Face.ZMax;
        Face.WallBotZ = Face.ZMin;

        if (Face.WallWidth < 20.0 || Face.WallHeight < 20.0)
        {
            Face.SlopeL = 0.0; Face.InterceptL = Face.ZMax;
            Face.SlopeR = 0.0; Face.InterceptR = Face.ZMax;
            continue;
        }

        // Rasterize upper & lower Z envelope of all triangle edges across 32 horizontal bins
        for (int32 k = 0; k < NumBins; ++k)
        {
            BinMaxZ[k] = -1e30;
            BinMinZ[k] = 1e30;
        }

        for (int32 t : Face.Triangles)
        {
            double uV[3], zV[3];
            for (int32 k = 0; k < 3; ++k)
            {
                const FVector& W = WorldVerts[Indices[t * 3 + k]];
                uV[k] = FVector::DotProduct(W, Face.TangentXY);
                zV[k] = W.Z;
            }
            for (int32 e = 0; e < 3; ++e)
            {
                const int32 e2 = (e + 1) % 3;
                double uA = uV[e], zA = zV[e];
                double uB = uV[e2], zB = zV[e2];
                if (uA > uB)
                {
                    Swap(uA, uB);
                    Swap(zA, zB);
                }
                const int32 k0 = FMath::Clamp(FMath::FloorToInt((uA - Face.UMin) / Face.WallWidth * NumBins), 0, NumBins - 1);
                const int32 k1 = FMath::Clamp(FMath::FloorToInt((uB - Face.UMin) / Face.WallWidth * NumBins), 0, NumBins - 1);
                const double dU = uB - uA;
                for (int32 kb = k0; kb <= k1; ++kb)
                {
                    const double uBin = Face.UMin + (double(kb) + 0.5) / double(NumBins) * Face.WallWidth;
                    const double alpha = (dU > 1e-3) ? FMath::Clamp((uBin - uA) / dU, 0.0, 1.0) : 0.5;
                    const double zVal = FMath::Lerp(zA, zB, alpha);
                    BinMaxZ[kb] = FMath::Max(BinMaxZ[kb], zVal);
                    BinMinZ[kb] = FMath::Min(BinMinZ[kb], zVal);
                }
            }
        }

        // Fill any empty edge bins from nearest valid neighbor
        int32 FirstValid = -1, LastValid = -1;
        for (int32 k = 0; k < NumBins; ++k)
        {
            if (BinMaxZ[k] > -1e20)
            {
                if (FirstValid < 0) FirstValid = k;
                LastValid = k;
            }
        }
        if (FirstValid < 0)
        {
            Face.SlopeL = 0.0; Face.InterceptL = Face.ZMax;
            Face.SlopeR = 0.0; Face.InterceptR = Face.ZMax;
            continue;
        }
        for (int32 k = 0; k < FirstValid; ++k) { BinMaxZ[k] = BinMaxZ[FirstValid]; BinMinZ[k] = BinMinZ[FirstValid]; }
        for (int32 k = LastValid + 1; k < NumBins; ++k) { BinMaxZ[k] = BinMaxZ[LastValid]; BinMinZ[k] = BinMinZ[LastValid]; }
        for (int32 k = FirstValid + 1; k < LastValid; ++k)
        {
            if (BinMaxZ[k] < -1e20) { BinMaxZ[k] = BinMaxZ[k - 1]; BinMinZ[k] = BinMinZ[k - 1]; }
        }

        // Extract top profile geometry: left eave, right eave, peak, min top, average bottom
        const double ZTopL = FMath::Min(BinMaxZ[0], FMath::Min(BinMaxZ[1], BinMaxZ[2]));
        const double ZTopR = FMath::Min(BinMaxZ[NumBins - 1], FMath::Min(BinMaxZ[NumBins - 2], BinMaxZ[NumBins - 3]));
        double ZPeak = -1e30;
        double ZTopMin = 1e30;
        double BotSum = 0.0;
        int32 KPeak = NumBins / 2;

        for (int32 k = 0; k < NumBins; ++k)
        {
            if (BinMaxZ[k] > ZPeak)
            {
                ZPeak = BinMaxZ[k];
                KPeak = k;
            }
            ZTopMin = FMath::Min(ZTopMin, BinMaxZ[k]);
            BotSum += BinMinZ[k];
        }
        Face.WallBotZ = BotSum / double(NumBins);

        const double ZEdgeMin = FMath::Min(ZTopL, ZTopR);
        const bool bIsSlopedTop = (ZPeak - ZTopMin > 60.0);
        Face.WallEaveZ = bIsSlopedTop ? FMath::Min(ZEdgeMin, ZTopMin + 40.0) : ZTopMin;

        // Fit tight conservative affine roof lines zRoofL(u) & zRoofR(u)
        if (!bIsSlopedTop)
        {
            Face.SlopeL = 0.0; Face.InterceptL = ZTopMin;
            Face.SlopeR = 0.0; Face.InterceptR = ZTopMin;
        }
        else if (KPeak <= 2 || KPeak >= NumBins - 3)
        {
            // Shed / mono-pitch roof from left edge to right edge
            const double Slope = (ZTopR - ZTopL) / Face.WallWidth;
            double Intercept = ZTopL - Slope * Face.UMin;
            double MaxOver = 0.0;
            for (int32 k = 0; k < NumBins; ++k)
            {
                const double uBin = Face.UMin + (double(k) + 0.5) / double(NumBins) * Face.WallWidth;
                const double zPred = Slope * uBin + Intercept;
                MaxOver = FMath::Max(MaxOver, zPred - BinMaxZ[k]);
            }
            Intercept -= FMath::Max(0.0, MaxOver - 12.0);
            Face.SlopeL = Slope; Face.InterceptL = Intercept;
            Face.SlopeR = Slope; Face.InterceptR = Intercept;
        }
        else
        {
            // Classic gable roof peaking at uPeak
            const double UPeak = Face.UMin + (double(KPeak) + 0.5) / double(NumBins) * Face.WallWidth;
            const double DenL = FMath::Max(25.0, UPeak - Face.UMin);
            const double DenR = FMath::Max(25.0, Face.UMax - UPeak);
            const double SL = (ZPeak - ZTopL) / DenL;
            const double SR = (ZTopR - ZPeak) / DenR;
            double IL = ZTopL - SL * Face.UMin;
            double IR = ZPeak - SR * UPeak;

            double OverL = 0.0;
            for (int32 k = 0; k <= KPeak; ++k)
            {
                const double uBin = Face.UMin + (double(k) + 0.5) / double(NumBins) * Face.WallWidth;
                OverL = FMath::Max(OverL, (SL * uBin + IL) - BinMaxZ[k]);
            }
            IL -= FMath::Max(0.0, OverL - 12.0);

            double OverR = 0.0;
            for (int32 k = KPeak; k < NumBins; ++k)
            {
                const double uBin = Face.UMin + (double(k) + 0.5) / double(NumBins) * Face.WallWidth;
                OverR = FMath::Max(OverR, (SR * uBin + IR) - BinMaxZ[k]);
            }
            IR -= FMath::Max(0.0, OverR - 12.0);

            Face.SlopeL = SL; Face.InterceptL = IL;
            Face.SlopeR = SR; Face.InterceptR = IR;
        }

        // Accumulate building-wide floor & eave reference from major walls
        if (Face.BldgIdx >= 0 && Face.BldgIdx < NumBuildings && Face.WallWidth >= 220.0 && Face.WallHeight >= 210.0)
        {
            FBuildingInfo& B = Buildings[Face.BldgIdx];
            B.WeightedBotZSum += Face.WallBotZ * Face.WallWidth;
            B.WeightedBotZWeight += Face.WallWidth;
            B.MinWallBotZ = FMath::Min(B.MinWallBotZ, Face.WallBotZ);
            B.MaxWallBotZ = FMath::Max(B.MaxWallBotZ, Face.WallBotZ);
            B.FallbackMaxEaveZ = FMath::Max(B.FallbackMaxEaveZ, Face.WallEaveZ);
            if (!bIsSlopedTop)
            {
                // Prefer flat-eave side walls for building-wide dominant eave height
                if (Face.WallWidth > B.DominantEaveWeight)
                {
                    B.DominantEaveWeight = Face.WallWidth;
                    B.DominantEaveZ = Face.WallEaveZ;
                }
            }
        }
    }

    // 5. Finalize per-building centroid, shared horizontal floor spacing, and stable geographic seed
    // Re-pass wall faces using ONLY ground-contact walls (within 2.2m of Bldg.WallMinZ) so elevated
    // rooftop penthouses and roof dormers NEVER lift FloorZeroZ and turn lower storeys into plinth!
    for (FBuildingInfo& B : Buildings)
    {
        B.WeightedBotZSum = 0.0;
        B.WeightedBotZWeight = 0.0;
        B.MinWallBotZ = 1e30;
        B.MaxWallBotZ = -1e30;
        B.DominantEaveZ = -1e30;
        B.DominantEaveWeight = 0.0;
        B.FallbackMaxEaveZ = -1e30;
    }

    for (const FWallFaceInfo& Face : Faces)
    {
        if (Face.BldgIdx < 0 || Face.BldgIdx >= NumBuildings) continue;
        if (Face.WallWidth < 220.0 || Face.WallHeight < 210.0) continue;
        FBuildingInfo& B = Buildings[Face.BldgIdx];
        const double BldgBaseRef = (B.WallMinZ < 1e20) ? B.WallMinZ : B.MinZ;
        const bool bGroundContact = (Face.WallBotZ <= BldgBaseRef + 220.0);
        if (!bGroundContact) continue;

        B.WeightedBotZSum += Face.WallBotZ * Face.WallWidth;
        B.WeightedBotZWeight += Face.WallWidth;
        B.MinWallBotZ = FMath::Min(B.MinWallBotZ, Face.WallBotZ);
        B.MaxWallBotZ = FMath::Max(B.MaxWallBotZ, Face.WallBotZ);
        B.FallbackMaxEaveZ = FMath::Max(B.FallbackMaxEaveZ, Face.WallEaveZ);

        // Prefer wide, tall flat-eave main facades for building-wide dominant eave height
        const bool bFlatTop = (FMath::Abs(Face.SlopeL) < 0.05 && FMath::Abs(Face.SlopeR) < 0.05);
        const double Score = Face.WallWidth * (bFlatTop ? 1.5 : 0.7) * FMath::Max(1.0, (Face.WallEaveZ - BldgBaseRef) * 0.01);
        if (Score > B.DominantEaveWeight)
        {
            B.DominantEaveWeight = Score;
            B.DominantEaveZ = Face.WallEaveZ;
        }
    }

    ACesiumGeoreference* Georef = Tileset.ResolveGeoreference();
    for (int32 b = 0; b < NumBuildings; ++b)
    {
        FBuildingInfo& B = Buildings[b];
        if (B.MaxX < B.MinX) continue;

        B.CenterXY = FVector2D(0.5 * (B.MinX + B.MaxX), 0.5 * (B.MinY + B.MaxY));
        B.SpanXY = FMath::Max(B.MaxX - B.MinX, B.MaxY - B.MinY);

        const double EaveZ = (B.DominantEaveWeight > 0.0)
            ? B.DominantEaveZ
            : ((B.FallbackMaxEaveZ > -1e20) ? B.FallbackMaxEaveZ : B.MaxZ);

        // Ground-contact walls ONLY; cap uphill bias to <= 85 cm above building's lowest wall base
        // so stepped/hillside houses never hide ground-floor windows under plinth shading!
        const double LowestWallZ = (B.WallMinZ < 1e20) ? B.WallMinZ : B.MinZ;
        double RefBotZ = LowestWallZ;
        if (B.WeightedBotZWeight > 0.0)
        {
            const double AvgBotZ = B.WeightedBotZSum / B.WeightedBotZWeight;
            const double SlopeSpan = FMath::Clamp(B.MaxWallBotZ - B.MinWallBotZ, 0.0, 220.0);
            RefBotZ = (SlopeSpan > 100.0)
                ? FMath::Min(LowestWallZ + 85.0, FMath::Lerp(B.MinWallBotZ, B.MaxWallBotZ, 0.45))
                : FMath::Min(LowestWallZ + 65.0, AvgBotZ);
        }

        const double TopCeilZ = EaveZ - 34.0; // 34 cm crisp fascia band under roof eave
        const double NominalH = FMath::Max(250.0, TopCeilZ - (RefBotZ + 52.0));
        B.BldgNFloors = FMath::Clamp(FMath::RoundToInt(NominalH / 300.0), 1, 14);
        B.StoryH = FMath::Clamp(NominalH / double(B.BldgNFloors), 255.0, 345.0);
        B.FloorZeroZ = TopCeilZ - double(B.BldgNFloors) * B.StoryH;

        uint64 HashKey = 0;
        if (Georef)
        {
            const FVector LngLatH = Georef->TransformUnrealPositionToLongitudeLatitudeHeight(
                FVector(B.CenterXY.X, B.CenterXY.Y, RefBotZ));
            const int64 QLon = FMath::RoundToInt64(LngLatH.X * 40000.0);
            const int64 QLat = FMath::RoundToInt64(LngLatH.Y * 40000.0);
            HashKey = SplitMix64(uint64(QLon) * 0x517cc1b727220a95ULL ^ uint64(QLat));
        }
        else
        {
            const int64 QX = FMath::RoundToInt64(B.CenterXY.X / 200.0);
            const int64 QY = FMath::RoundToInt64(B.CenterXY.Y / 200.0);
            HashKey = SplitMix64(uint64(QX) * 0x517cc1b727220a95ULL ^ uint64(QY));
        }
        B.Seed1 = uint8(HashKey % 255ULL);
        B.Seed2 = uint8((HashKey >> 16) % 255ULL);
    }

    // 6. Compute final symmetric window bay layout & floor count for every wall face
    for (FWallFaceInfo& Face : Faces)
    {
        if (Face.BldgIdx < 0 || Face.BldgIdx >= NumBuildings) continue;
        const FBuildingInfo& B = Buildings[Face.BldgIdx];

        if (Face.WallWidth < 215.0 || Face.WallHeight < 205.0)
        {
            Face.NBays = 0;
            Face.WallNFloors = 0;
            continue;
        }

        Face.MarginCm = (Face.WallWidth < 290.0)
            ? 42.0
            : FMath::Clamp(Face.WallWidth * 0.075, 52.0, 96.0);
        const double InnerW = Face.WallWidth - 2.0 * Face.MarginCm;
        constexpr double TargetBayW = 290.0;
        int32 NBays = FMath::Clamp(FMath::RoundToInt(InnerW / TargetBayW), 1, 240);
        while (NBays > 1 && (InnerW / double(NBays)) < 185.0)
        {
            --NBays;
        }
        Face.NBays = NBays;
        Face.BayW = InnerW / double(NBays);

        // Number of full floors cleanly beneath this specific wall face's eave line
        const double FaceAboveFloorZero = (Face.WallEaveZ - 30.0) - B.FloorZeroZ;
        int32 NFloors = FMath::Clamp(FMath::FloorToInt(FaceAboveFloorZero / B.StoryH + 0.10), 0, 24);
        if (NFloors == 0 && FaceAboveFloorZero >= 210.0)
        {
            NFloors = 1;
        }
        Face.WallNFloors = NFloors;
    }

    // 7. Rebuild vertex buffers (unshared per-triangle so corners never smear UVs between adjacent wall faces!)
    const uint32 NewNumVerts = uint32(NumTris) * 3;
    TArray<FVector3f> NewPos;
    TArray<FVector3f> NewTX, NewTY, NewTZ;
    TArray<FVector2f> NewUV0, NewUV1, NewUV2;
    TArray<FColor> NewColors;

    NewPos.SetNumUninitialized(NewNumVerts);
    NewTX.SetNumUninitialized(NewNumVerts);
    NewTY.SetNumUninitialized(NewNumVerts);
    NewTZ.SetNumUninitialized(NewNumVerts);
    NewUV0.SetNumUninitialized(NewNumVerts);
    NewUV1.SetNumUninitialized(NewNumVerts);
    NewUV2.SetNumUninitialized(NewNumVerts);
    NewColors.SetNumUninitialized(NewNumVerts);

    for (int32 t = 0; t < NumTris; ++t)
    {
        const int32 b = TriBldg[t];
        const int32 f = TriFaceIdx[t];
        const FBuildingInfo* BPtr = (b >= 0 && b < NumBuildings) ? &Buildings[b] : nullptr;
        const FWallFaceInfo* FPtr = (f >= 0 && f < Faces.Num()) ? &Faces[f] : nullptr;

        for (int32 k = 0; k < 3; ++k)
        {
            const uint32 dst = uint32(t) * 3 + uint32(k);
            const uint32 src = Indices[dst];
            const uint32 safeSrc = (src < OrigNumVerts) ? src : 0;

            NewPos[dst] = PosBuf.VertexPosition(safeSrc);
            NewTX[dst] = FVector3f(VertBuf.VertexTangentX(safeSrc));
            NewTY[dst] = FVector3f(VertBuf.VertexTangentY(safeSrc));
            NewTZ[dst] = FVector3f(VertBuf.VertexTangentZ(safeSrc));

            const FVector& W = WorldVerts[safeSrc];

            if (BPtr && FPtr && FPtr->NBays > 0)
            {
                const double u = FVector::DotProduct(W, FPtr->TangentXY);
                const float uBay = float((u - (FPtr->UMin + FPtr->MarginCm)) / FPtr->BayW);
                const float vFloor = float((W.Z - BPtr->FloorZeroZ) / BPtr->StoryH);
                const float distL = float(((FPtr->SlopeL * u + FPtr->InterceptL) - W.Z) * 0.01);
                const float distR = float(((FPtr->SlopeR * u + FPtr->InterceptR) - W.Z) * 0.01);

                FVector2f CenterOff;
                if (BPtr->SpanXY <= 4800.0)
                {
                    CenterOff = FVector2f(float(BPtr->CenterXY.X - W.X), float(BPtr->CenterXY.Y - W.Y));
                }
                else
                {
                    // Huge unsplit row-house block (>48m): sample 3.5m inward along wall normal
                    CenterOff = FVector2f(float(-FPtr->NormalXY.X * 350.0), float(-FPtr->NormalXY.Y * 350.0));
                }

                NewUV0[dst] = FVector2f(uBay, vFloor);
                NewUV1[dst] = FVector2f(distL, distR);
                NewUV2[dst] = CenterOff;
                NewColors[dst] = FColor(
                    uint8(FMath::Clamp(FPtr->NBays, 0, 250)),
                    uint8(FMath::Clamp(FPtr->WallNFloors, 0, 240)),
                    BPtr->Seed1,
                    BPtr->Seed2);
            }
            else if (BPtr)
            {
                const float vFloor = float((W.Z - BPtr->FloorZeroZ) / FMath::Max(250.0, BPtr->StoryH));
                const FVector2f CenterOff = (BPtr->SpanXY <= 4800.0)
                    ? FVector2f(float(BPtr->CenterXY.X - W.X), float(BPtr->CenterXY.Y - W.Y))
                    : FVector2f(0.0f, 0.0f);

                NewUV0[dst] = FVector2f(-10.0f, vFloor);
                NewUV1[dst] = FVector2f(0.0f, 0.0f);
                NewUV2[dst] = CenterOff;
                NewColors[dst] = FColor(0, 0, BPtr->Seed1, BPtr->Seed2);
            }
            else
            {
                NewUV0[dst] = FVector2f(-10.0f, 0.0f);
                NewUV1[dst] = FVector2f(0.0f, 0.0f);
                NewUV2[dst] = FVector2f(0.0f, 0.0f);
                NewColors[dst] = FColor(0, 255, 128, 128);
            }
        }
    }

    // Write back into LODResources buffers (still pure CPU memory prior to InitResources()!)
    bool bIdentityIndices = (NewNumVerts == OrigNumVerts);
    for (uint32 i = 0; i < NewNumVerts && bIdentityIndices; ++i)
    {
        if (Indices[i] != i)
        {
            bIdentityIndices = false;
        }
    }

    if (!bIdentityIndices)
    {
        PosBuf.Init(NewNumVerts, false);
        for (uint32 i = 0; i < NewNumVerts; ++i)
        {
            PosBuf.VertexPosition(i) = NewPos[i];
        }
        TArray<uint32> LinearIndices;
        LinearIndices.SetNumUninitialized(NewNumVerts);
        for (uint32 i = 0; i < NewNumVerts; ++i) LinearIndices[i] = i;
        IdxBuf.SetIndices(
            LinearIndices,
            NewNumVerts >= 65535 ? EIndexBufferStride::Force32Bit : EIndexBufferStride::AutoDetect);
        LOD.Sections[0].MinVertexIndex = 0;
        LOD.Sections[0].MaxVertexIndex = NewNumVerts - 1;
    }

    VertBuf.SetUseFullPrecisionUVs(true);
    VertBuf.Init(NewNumVerts, 3, false);
    for (uint32 i = 0; i < NewNumVerts; ++i)
    {
        VertBuf.SetVertexTangents(i, NewTX[i], NewTY[i], NewTZ[i]);
        VertBuf.SetVertexUV(i, 0, NewUV0[i]);
        VertBuf.SetVertexUV(i, 1, NewUV1[i]);
        VertBuf.SetVertexUV(i, 2, NewUV2[i]);
    }

    LOD.VertexBuffers.ColorVertexBuffer.Init(NewNumVerts, false);
    LOD.bHasColorVertexData = true;
    for (uint32 i = 0; i < NewNumVerts; ++i)
    {
        LOD.VertexBuffers.ColorVertexBuffer.VertexColor(i) = NewColors[i];
    }
}
