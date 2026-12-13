#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "ProceduralMeshComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/GameInstance.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"

namespace
{
    // In UE5 Left-Handed Z-Up, CCW front-face (viewed from +Z) satisfies Cross(C - A, B - A).Z > 0
    inline void AddUpwardTri(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 A, int32 B, int32 C)
    {
        const FVector Cross = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
        if (Cross.Z >= 0.0f)
        {
            Tris.Add(A);
            Tris.Add(B);
            Tris.Add(C);
        }
        else
        {
            Tris.Add(A);
            Tris.Add(C);
            Tris.Add(B);
        }
    }

    inline void AddQuadUpward(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 V00, int32 V10, int32 V01, int32 V11)
    {
        AddUpwardTri(Tris, Verts, V00, V01, V10);
        AddUpwardTri(Tris, Verts, V01, V11, V10);
    }

    inline void ComputeSmoothNormals(
        const TArray<FVector>& Verts,
        const TArray<int32>& Tris,
        TArray<FVector>& OutNormals)
    {
        OutNormals.Init(FVector::ZeroVector, Verts.Num());
        for (int32 i = 0; i + 2 < Tris.Num(); i += 3)
        {
            const int32 A = Tris[i];
            const int32 B = Tris[i + 1];
            const int32 C = Tris[i + 2];
            const FVector N = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
            OutNormals[A] += N;
            OutNormals[B] += N;
            OutNormals[C] += N;
        }
        for (FVector& N : OutNormals)
        {
            N = N.IsNearlyZero() ? FVector::UpVector : N.GetSafeNormal();
        }
    }

    inline float SmoothStep01(float Edge0, float Edge1, float X)
    {
        const float T = FMath::Clamp((X - Edge0) / FMath::Max(1e-4f, Edge1 - Edge0), 0.0f, 1.0f);
        return T * T * (3.0f - 2.0f * T);
    }

    // Positive-biased dramatic Swiss Alpine peaks & ridges (always rises cleanly into mountains away from road)
    inline float AlpinePeaksM(double Xm, double Ym)
    {
        const double N1 = 0.5 + 0.5 * FMath::Sin(Xm * 0.0018 + 0.4) * FMath::Cos(Ym * 0.0016 - 0.7);
        const double N2 = 0.5 + 0.5 * FMath::Sin((Xm + Ym) * 0.0043 + 1.2) * FMath::Cos((Xm - Ym) * 0.0039);
        const double Ridge = 1.0 - FMath::Abs(FMath::Sin(Xm * 0.0024 - Ym * 0.0021 + 0.5));
        const double Micro = FMath::Sin(Xm * 0.015 - Ym * 0.013) * 6.0;
        return static_cast<float>(N1 * 140.0 + N2 * 65.0 + Ridge * Ridge * 220.0 + Micro - 35.0);
    }
}

AAlpenRideRoadBuilderActor::AAlpenRideRoadBuilderActor()
{
    PrimaryActorTick.bCanEverTick = false;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
    SetRootComponent(Root);

    RoadMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("RoadCorridorMesh"));
    RoadMesh->SetupAttachment(Root);
    RoadMesh->bUseAsyncCooking = true;

    RoadMarkingsMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissRoadMarkingsMesh"));
    RoadMarkingsMesh->SetupAttachment(Root);
    RoadMarkingsMesh->bUseAsyncCooking = false;
    RoadMarkingsMesh->SetCastShadow(false);

    TerrainMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("AlpineValleyTerrainMesh"));
    TerrainMesh->SetupAttachment(Root);
    TerrainMesh->bUseAsyncCooking = true;

    PineTrunks = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpinePineTrunks"));
    PineTrunks->SetupAttachment(Root);

    PineCanopies = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpinePineCanopies"));
    PineCanopies->SetupAttachment(Root);

    AlpineRocks = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpineGraniteRocks"));
    AlpineRocks->SetupAttachment(Root);

    RoadsideBollards = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("SwissBollards"));
    RoadsideBollards->SetupAttachment(Root);

    GuardrailPosts = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("GuardrailPosts"));
    GuardrailPosts->SetupAttachment(Root);

    GuardrailBeams = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("GuardrailBeams"));
    GuardrailBeams->SetupAttachment(Root);
}

FVector AAlpenRideRoadBuilderActor::Wgs84ToUnrealCm(
    double Lat, double Lon, double EleM,
    double OriginLat, double OriginLon, double OriginEleM)
{
    const double CosLat = FMath::Max(0.2, FMath::Cos(FMath::DegreesToRadians(OriginLat)));
    const double EastM = (Lon - OriginLon) * 111320.0 * CosLat;
    const double NorthM = (Lat - OriginLat) * 111320.0;
    const double UpM = EleM - OriginEleM;
    // UE5 Left-Handed Z-Up (cm): +X = East, +Y = South (-North), +Z = Up
    return FVector(EastM * 100.0, -NorthM * 100.0, UpM * 100.0);
}

UMaterialInstanceDynamic* AAlpenRideRoadBuilderActor::MakeTintedMaterial(const FLinearColor& Color)
{
    UMaterialInterface* Base = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Base) return nullptr;
    UMaterialInstanceDynamic* Dyn = UMaterialInstanceDynamic::Create(Base, this);
    if (Dyn)
    {
        Dyn->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return Dyn;
}

void AAlpenRideRoadBuilderActor::EnsureMaterials()
{
    // Calibrated linear PBR albedos for UE 5.9 ACES Filmic Tone Mapping
    if (!AsphaltMaterial) AsphaltMaterial = MakeTintedMaterial(FLinearColor(0.22f, 0.23f, 0.25f));
    if (!CobblestoneMaterial) CobblestoneMaterial = MakeTintedMaterial(FLinearColor(0.36f, 0.34f, 0.31f));
    if (!GravelMaterial) GravelMaterial = MakeTintedMaterial(FLinearColor(0.46f, 0.43f, 0.37f));
    if (!RetainingWallMaterial) RetainingWallMaterial = MakeTintedMaterial(FLinearColor(0.34f, 0.33f, 0.30f));
    if (!WhitePaintMaterial) WhitePaintMaterial = MakeTintedMaterial(FLinearColor(0.96f, 0.97f, 0.98f));
    if (!YellowPaintMaterial) YellowPaintMaterial = MakeTintedMaterial(FLinearColor(0.98f, 0.76f, 0.08f));
    if (!MeadowTerrainMaterial) MeadowTerrainMaterial = MakeTintedMaterial(FLinearColor(0.18f, 0.31f, 0.11f));
    if (!GraniteTerrainMaterial) GraniteTerrainMaterial = MakeTintedMaterial(FLinearColor(0.32f, 0.33f, 0.34f));
    if (!SnowTerrainMaterial) SnowTerrainMaterial = MakeTintedMaterial(FLinearColor(0.88f, 0.92f, 0.97f));

    if (UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")))
    {
        PineTrunks->SetStaticMesh(Cyl);
        PineTrunks->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.18f, 0.11f, 0.06f)));
    }
    if (UStaticMesh* Cone = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cone.Cone")))
    {
        PineCanopies->SetStaticMesh(Cone);
        PineCanopies->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.07f, 0.20f, 0.08f)));
    }
    if (UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")))
    {
        AlpineRocks->SetStaticMesh(Sphere);
        AlpineRocks->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.35f, 0.36f, 0.35f)));
    }
    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        RoadsideBollards->SetStaticMesh(Cube);
        RoadsideBollards->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.94f, 0.95f, 0.97f)));

        GuardrailPosts->SetStaticMesh(Cube);
        GuardrailPosts->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.48f, 0.51f, 0.55f)));

        GuardrailBeams->SetStaticMesh(Cube);
        GuardrailBeams->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.66f, 0.70f, 0.74f)));
    }
}

void AAlpenRideRoadBuilderActor::BeginPlay()
{
    Super::BeginPlay();
    EnsureMaterials();

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideRoadBuilderActor::HandleRouteLoaded);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
                return;
            }
        }
    }
    BuildFallbackRouteIfEmpty();
}

void AAlpenRideRoadBuilderActor::BuildFallbackRouteIfEmpty()
{
    FAlpenRideRouteData Fallback;
    Fallback.RouteId = TEXT("preview-gotthard");
    Fallback.Name = TEXT("St. Gotthard Pass Preview");
    Fallback.OriginLat = 46.5284;
    Fallback.OriginLon = 8.6092;
    Fallback.OriginElevationM = 1175.0;

    for (int32 i = 0; i <= 160; ++i)
    {
        FAlpenRideStation St;
        St.DistanceM = i * 10.0;
        const double Curve = FMath::Sin(i * 0.035) * 0.0007;
        St.Latitude = Fallback.OriginLat + (i * 10.0) / 111320.0;
        St.Longitude = Fallback.OriginLon + Curve;
        St.ElevationM = Fallback.OriginElevationM + i * 0.65;
        St.RoadWidthM = 6.6f;
        St.Surface = (i > 60) ? TEXT("cobblestone") : TEXT("asphalt");
        Fallback.Stations.Add(St);
    }
    HandleRouteLoaded(Fallback);
}

void AAlpenRideRoadBuilderActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    EnsureMaterials();
    if (Route.Stations.Num() < 2) return;

    RoadMesh->ClearAllMeshSections();
    RoadMarkingsMesh->ClearAllMeshSections();
    TerrainMesh->ClearAllMeshSections();

    const int32 N = Route.Stations.Num();
    TArray<FVector> Centers;
    TArray<FVector> Rights;
    Centers.Reserve(N);
    Rights.Reserve(N);

    FVector MinBounds(FLT_MAX, FLT_MAX, FLT_MAX);
    FVector MaxBounds(-FLT_MAX, -FLT_MAX, -FLT_MAX);

    for (const FAlpenRideStation& St : Route.Stations)
    {
        const FVector P = Wgs84ToUnrealCm(
            St.Latitude, St.Longitude, St.ElevationM,
            Route.OriginLat, Route.OriginLon, Route.OriginElevationM);
        Centers.Add(P);
        MinBounds = MinBounds.ComponentMin(P);
        MaxBounds = MaxBounds.ComponentMax(P);
    }
    for (int32 i = 0; i < N; ++i)
    {
        const FVector Prev = Centers[FMath::Max(0, i - 1)];
        const FVector Next = Centers[FMath::Min(N - 1, i + 1)];
        const FVector FlatFwd = FVector(Next.X - Prev.X, Next.Y - Prev.Y, 0.0f).GetSafeNormal();
        Rights.Add(FVector::CrossProduct(FVector::UpVector, FlatFwd).GetSafeNormal());
    }

    // 1. Road Surface Sections (Asphalt, Cobblestone, Gravel)
    int32 TotalRoadVerts = 0;
    auto BuildSurfaceSection = [&](int32 SectionIdx, const FString& TargetSurf, UMaterialInterface* Mat)
    {
        TArray<FVector> Verts;
        TArray<int32> Tris;
        TArray<FVector> Normals;
        TArray<FVector2D> UVs;

        for (int32 i = 0; i < N - 1; ++i)
        {
            const FAlpenRideStation& S0 = Route.Stations[i];
            const FAlpenRideStation& S1 = Route.Stations[i + 1];
            const bool bMatches = (TargetSurf == TEXT("asphalt"))
                ? (S0.Surface != TEXT("cobblestone") && S0.Surface != TEXT("gravel"))
                : (S0.Surface == TargetSurf);
            if (!bMatches) continue;

            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(300.0f, S0.RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(300.0f, S1.RoadWidthM * 50.0f);
            const float CrownCm = 5.0f;
            const float V0 = static_cast<float>(S0.DistanceM) * 0.14f;
            const float V1 = static_cast<float>(S1.DistanceM) * 0.14f;

            const int32 Base = Verts.Num();
            Verts.Add(C0 - R0 * HalfW0);
            Verts.Add(C0 + FVector(0, 0, CrownCm));
            Verts.Add(C0 + R0 * HalfW0);
            Verts.Add(C1 - R1 * HalfW1);
            Verts.Add(C1 + FVector(0, 0, CrownCm));
            Verts.Add(C1 + R1 * HalfW1);

            UVs.Add(FVector2D(0.0f, V0));
            UVs.Add(FVector2D(0.5f, V0));
            UVs.Add(FVector2D(1.0f, V0));
            UVs.Add(FVector2D(0.0f, V1));
            UVs.Add(FVector2D(0.5f, V1));
            UVs.Add(FVector2D(1.0f, V1));

            AddQuadUpward(Tris, Verts, Base + 0, Base + 3, Base + 1, Base + 4);
            AddQuadUpward(Tris, Verts, Base + 1, Base + 4, Base + 2, Base + 5);
        }

        if (Verts.Num() > 0)
        {
            ComputeSmoothNormals(Verts, Tris, Normals);
            RoadMesh->CreateMeshSection_LinearColor(
                SectionIdx, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), true);
            if (Mat) RoadMesh->SetMaterial(SectionIdx, Mat);
            TotalRoadVerts += Verts.Num();
        }
    };

    BuildSurfaceSection(0, TEXT("asphalt"), AsphaltMaterial);
    BuildSurfaceSection(1, TEXT("cobblestone"), CobblestoneMaterial);
    BuildSurfaceSection(2, TEXT("gravel"), GravelMaterial);

    // 1b. High-Resolution Road-Attached Stone Curbs & Meadow Embankment Skirts (Section 3 & 4)
    // Seamlessly descends from the exact road edge into the carved valley floor -> ZERO air gaps or clipping!
    {
        TArray<FVector> StoneVerts, GrassVerts;
        TArray<int32> StoneTris, GrassTris;
        TArray<FVector> StoneNormals, GrassNormals;
        TArray<FVector2D> StoneUVs, GrassUVs;

        for (int32 i = 0; i < N - 1; ++i)
        {
            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(300.0f, Route.Stations[i].RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(300.0f, Route.Stations[i + 1].RoadWidthM * 50.0f);

            for (const float Side : { -1.0f, 1.0f })
            {
                // 1.2m gravel/stone shoulder descending -14 cm
                const FVector SIn0 = C0 + R0 * (Side * HalfW0);
                const FVector SOut0 = C0 + R0 * (Side * (HalfW0 + 130.0f)) - FVector(0, 0, 16.0f);
                const FVector SIn1 = C1 + R1 * (Side * HalfW1);
                const FVector SOut1 = C1 + R1 * (Side * (HalfW1 + 130.0f)) - FVector(0, 0, 16.0f);

                const int32 SB = StoneVerts.Num();
                StoneVerts.Add(SIn0); StoneVerts.Add(SOut0);
                StoneVerts.Add(SIn1); StoneVerts.Add(SOut1);
                StoneUVs.Add(FVector2D(0, 0)); StoneUVs.Add(FVector2D(1, 0));
                StoneUVs.Add(FVector2D(0, 1)); StoneUVs.Add(FVector2D(1, 1));
                AddQuadUpward(StoneTris, StoneVerts, SB + 0, SB + 2, SB + 1, SB + 3);

                // Wide 28m green alpine verge skirt sloping smoothly down (-5.5 m) into the valley floor
                const FVector GOut0 = C0 + R0 * (Side * (HalfW0 + 2800.0f)) - FVector(0, 0, 560.0f);
                const FVector GOut1 = C1 + R1 * (Side * (HalfW1 + 2800.0f)) - FVector(0, 0, 560.0f);

                const int32 GB = GrassVerts.Num();
                GrassVerts.Add(SOut0); GrassVerts.Add(GOut0);
                GrassVerts.Add(SOut1); GrassVerts.Add(GOut1);
                GrassUVs.Add(FVector2D(0, 0)); GrassUVs.Add(FVector2D(1, 0));
                GrassUVs.Add(FVector2D(0, 1)); GrassUVs.Add(FVector2D(1, 1));
                AddQuadUpward(GrassTris, GrassVerts, GB + 0, GB + 2, GB + 1, GB + 3);
            }
        }
        if (StoneVerts.Num() > 0)
        {
            ComputeSmoothNormals(StoneVerts, StoneTris, StoneNormals);
            RoadMesh->CreateMeshSection_LinearColor(
                3, StoneVerts, StoneTris, StoneNormals, StoneUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (RetainingWallMaterial) RoadMesh->SetMaterial(3, RetainingWallMaterial);
        }
        if (GrassVerts.Num() > 0)
        {
            ComputeSmoothNormals(GrassVerts, GrassTris, GrassNormals);
            RoadMesh->CreateMeshSection_LinearColor(
                4, GrassVerts, GrassTris, GrassNormals, GrassUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (MeadowTerrainMaterial) RoadMesh->SetMaterial(4, MeadowTerrainMaterial);
        }
    }

    // 2. Crisp Swiss Road Markings (White edge lines, dashed white centerline, yellow Swiss cycling lane)
    {
        TArray<FVector> WhiteVerts, YellowVerts;
        TArray<int32> WhiteTris, YellowTris;
        TArray<FVector> WhiteNormals, YellowNormals;
        TArray<FVector2D> WhiteUVs, YellowUVs;

        auto AppendStripe = [](
            TArray<FVector>& V, TArray<int32>& T, TArray<FVector2D>& UV,
            const FVector& P0, const FVector& P1, const FVector& R0, const FVector& R1,
            float HalfStripeW)
        {
            const int32 B = V.Num();
            V.Add(P0 - R0 * HalfStripeW);
            V.Add(P0 + R0 * HalfStripeW);
            V.Add(P1 - R1 * HalfStripeW);
            V.Add(P1 + R1 * HalfStripeW);
            UV.Add(FVector2D(0, 0)); UV.Add(FVector2D(1, 0));
            UV.Add(FVector2D(0, 1)); UV.Add(FVector2D(1, 1));
            AddQuadUpward(T, V, B + 0, B + 2, B + 1, B + 3);
        };

        for (int32 i = 0; i < N - 1; ++i)
        {
            const FAlpenRideStation& S0 = Route.Stations[i];
            if (S0.Surface == TEXT("cobblestone") || S0.Surface == TEXT("gravel")) continue;

            const FVector C0 = Centers[i];
            const FVector C1 = Centers[i + 1];
            const FVector R0 = Rights[i];
            const FVector R1 = Rights[i + 1];
            const float HalfW0 = FMath::Max(300.0f, S0.RoadWidthM * 50.0f);
            const float HalfW1 = FMath::Max(300.0f, Route.Stations[i + 1].RoadWidthM * 50.0f);

            // Solid left & right white edge lines (+2.5 cm above edge)
            AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                C0 - R0 * (HalfW0 - 24.0f) + FVector(0, 0, 2.5f),
                C1 - R1 * (HalfW1 - 24.0f) + FVector(0, 0, 2.5f),
                R0, R1, 7.0f);
            AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                C0 + R0 * (HalfW0 - 24.0f) + FVector(0, 0, 2.5f),
                C1 + R1 * (HalfW1 - 24.0f) + FVector(0, 0, 2.5f),
                R0, R1, 7.0f);

            // Dashed Swiss white centerline (+7.5 cm above crown)
            const double PhaseCenter = FMath::Fmod(S0.DistanceM, 8.0);
            if (PhaseCenter < 4.0)
            {
                AppendStripe(WhiteVerts, WhiteTris, WhiteUVs,
                    C0 + FVector(0, 0, 7.5f),
                    C1 + FVector(0, 0, 7.5f),
                    R0, R1, 6.5f);
            }

            // Dashed Swiss yellow cycling lane (Radstreifen) on right side
            const double PhaseBike = FMath::Fmod(S0.DistanceM, 4.0);
            if (PhaseBike < 2.2)
            {
                AppendStripe(YellowVerts, YellowTris, YellowUVs,
                    C0 + R0 * (HalfW0 - 125.0f) + FVector(0, 0, 5.5f),
                    C1 + R1 * (HalfW1 - 125.0f) + FVector(0, 0, 5.5f),
                    R0, R1, 7.5f);
            }
        }

        if (WhiteVerts.Num() > 0)
        {
            ComputeSmoothNormals(WhiteVerts, WhiteTris, WhiteNormals);
            RoadMarkingsMesh->CreateMeshSection_LinearColor(
                0, WhiteVerts, WhiteTris, WhiteNormals, WhiteUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (WhitePaintMaterial) RoadMarkingsMesh->SetMaterial(0, WhitePaintMaterial);
        }
        if (YellowVerts.Num() > 0)
        {
            ComputeSmoothNormals(YellowVerts, YellowTris, YellowNormals);
            RoadMarkingsMesh->CreateMeshSection_LinearColor(
                1, YellowVerts, YellowTris, YellowNormals, YellowUVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (YellowPaintMaterial) RoadMarkingsMesh->SetMaterial(1, YellowPaintMaterial);
        }
    }

    // 3. Panoramic Single-Valued Alpine Mountain & Valley Heightfield
    // Strictly stays >= 4.5 m BELOW the road corridor within 120 m so coarse triangles can NEVER clip the road!
    TArray<FVector> GuideCenters;
    const int32 GuideStep = FMath::Max(1, N / 350);
    for (int32 i = 0; i < N; i += GuideStep)
    {
        GuideCenters.Add(Centers[i]);
    }
    if (GuideCenters.Last() != Centers.Last())
    {
        GuideCenters.Add(Centers.Last());
    }

    const float MarginCm = 140000.0f; // 1.4 km alpine panorama around entire pass
    const float GridMinX = MinBounds.X - MarginCm;
    const float GridMaxX = MaxBounds.X + MarginCm;
    const float GridMinY = MinBounds.Y - MarginCm;
    const float GridMaxY = MaxBounds.Y + MarginCm;
    const int32 GridCols = 148;
    const int32 GridRows = 148;
    const float StepX = (GridMaxX - GridMinX) / static_cast<float>(GridCols - 1);
    const float StepY = (GridMaxY - GridMinY) / static_cast<float>(GridRows - 1);

    TArray<FVector> GridVerts;
    GridVerts.SetNumUninitialized(GridCols * GridRows);

    auto EvalPanoramicZCm = [&](float Xcm, float Ycm, float& OutDistCm) -> float
    {
        float BestDistSq = FLT_MAX;
        float MinNearbyRoadZ = FLT_MAX;
        int32 BestIdx = 0;
        const float SafetyRadiusSq = 14000.0f * 14000.0f; // 140 m clearance check

        for (int32 g = 0; g < GuideCenters.Num(); ++g)
        {
            const float Dx = Xcm - GuideCenters[g].X;
            const float Dy = Ycm - GuideCenters[g].Y;
            const float D2 = Dx * Dx + Dy * Dy;
            if (D2 < BestDistSq)
            {
                BestDistSq = D2;
                BestIdx = g;
            }
            if (D2 < SafetyRadiusSq && GuideCenters[g].Z < MinNearbyRoadZ)
            {
                MinNearbyRoadZ = GuideCenters[g].Z;
            }
        }

        const float DistCm = FMath::Sqrt(BestDistSq);
        OutDistCm = DistCm;
        const float RoadZ = (MinNearbyRoadZ < FLT_MAX * 0.5f) ? MinNearbyRoadZ : GuideCenters[BestIdx].Z;

        // Stay cleanly -4.5m below lowest nearby road within 110m; rise smoothly into dramatic Swiss peaks beyond 120m!
        const float MountainBlend = SmoothStep01(11000.0f, 38000.0f, DistCm);
        const float FarAlpsLift = SmoothStep01(28000.0f, 130000.0f, DistCm) * 42000.0f;
        const double Xm = static_cast<double>(Xcm) * 0.01;
        const double Ym = static_cast<double>(Ycm) * 0.01;
        const float PeakReliefCm = AlpinePeaksM(Xm, Ym) * 100.0f + FarAlpsLift;

        return (RoadZ - 450.0f) + MountainBlend * PeakReliefCm;
    };

    for (int32 r = 0; r < GridRows; ++r)
    {
        const float Ycm = GridMinY + r * StepY;
        for (int32 c = 0; c < GridCols; ++c)
        {
            const float Xcm = GridMinX + c * StepX;
            float DistCm = 0.0f;
            GridVerts[r * GridCols + c] = FVector(Xcm, Ycm, EvalPanoramicZCm(Xcm, Ycm, DistCm));
        }
    }

    TArray<int32> AllTerrainTris;
    AllTerrainTris.Reserve((GridCols - 1) * (GridRows - 1) * 6);
    for (int32 r = 0; r < GridRows - 1; ++r)
    {
        for (int32 c = 0; c < GridCols - 1; ++c)
        {
            const int32 I00 = r * GridCols + c;
            const int32 I10 = (r + 1) * GridCols + c;
            const int32 I01 = r * GridCols + (c + 1);
            const int32 I11 = (r + 1) * GridCols + (c + 1);
            AddQuadUpward(AllTerrainTris, GridVerts, I00, I10, I01, I11);
        }
    }

    TArray<FVector> GridNormals;
    ComputeSmoothNormals(GridVerts, AllTerrainTris, GridNormals);

    TArray<FVector> BiomeVerts[3];
    TArray<int32> BiomeTris[3];
    TArray<FVector> BiomeNormals[3];
    TArray<FVector2D> BiomeUVs[3];

    for (int32 t = 0; t + 2 < AllTerrainTris.Num(); t += 3)
    {
        const int32 A = AllTerrainTris[t];
        const int32 B = AllTerrainTris[t + 1];
        const int32 C = AllTerrainTris[t + 2];

        const float AvgZCm = (GridVerts[A].Z + GridVerts[B].Z + GridVerts[C].Z) / 3.0f;
        const float AbsEleM = static_cast<float>(Route.OriginElevationM) + AvgZCm * 0.01f;
        const FVector AvgNorm = (GridNormals[A] + GridNormals[B] + GridNormals[C]).GetSafeNormal();

        int32 Biome = 0; // Alpine Meadow
        if (AbsEleM > 1980.0f)
        {
            Biome = 2; // High Alpine Snow Cap
        }
        else if (AbsEleM > 1650.0f || AvgNorm.Z < 0.88f)
        {
            Biome = 1; // Swiss Granite Cliff
        }

        const int32 Base = BiomeVerts[Biome].Num();
        for (const int32 Idx : { A, B, C })
        {
            BiomeVerts[Biome].Add(GridVerts[Idx]);
            BiomeNormals[Biome].Add(GridNormals[Idx]);
            BiomeUVs[Biome].Add(FVector2D(GridVerts[Idx].X * 0.0005f, GridVerts[Idx].Y * 0.0005f));
        }
        BiomeTris[Biome].Add(Base + 0);
        BiomeTris[Biome].Add(Base + 1);
        BiomeTris[Biome].Add(Base + 2);
    }

    UMaterialInterface* BiomeMats[3] = { MeadowTerrainMaterial, GraniteTerrainMaterial, SnowTerrainMaterial };
    for (int32 b = 0; b < 3; ++b)
    {
        if (BiomeVerts[b].Num() > 0)
        {
            TerrainMesh->CreateMeshSection_LinearColor(
                b, BiomeVerts[b], BiomeTris[b], BiomeNormals[b], BiomeUVs[b],
                TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
            if (BiomeMats[b]) TerrainMesh->SetMaterial(b, BiomeMats[b]);
        }
    }

    // 4. Swiss Roadside Bollards, Metallic W-Beam Guardrails, Boulders, and Grounded 5-Tier Spruce Forest
    PineTrunks->ClearInstances();
    PineCanopies->ClearInstances();
    AlpineRocks->ClearInstances();
    RoadsideBollards->ClearInstances();
    GuardrailPosts->ClearInstances();
    GuardrailBeams->ClearInstances();

    const int32 Step = FMath::Max(1, N / 450);
    int32 TreeCount = 0;

    for (int32 i = 0; i < N - 1; i += Step)
    {
        const FVector C = Centers[i];
        const FVector CNext = Centers[FMath::Min(N - 1, i + Step)];
        const FVector R = Rights[i];
        const double EleM = Route.Stations[i].ElevationM;
        const float HalfW = FMath::Max(300.0f, Route.Stations[i].RoadWidthM * 50.0f);

        // White Swiss roadside bollards every ~25m on both shoulders
        if (i % (Step * 2) == 0)
        {
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector BPos = C + R * ((HalfW + 58.0f) * Side) + FVector(0, 0, 44.0f);
                RoadsideBollards->AddInstance(FTransform(FRotator::ZeroRotator, BPos, FVector(0.11f, 0.11f, 0.90f)));
            }
        }

        // Swiss metallic W-beam guardrail along left valley drop-off
        const FVector RailStart = C - R * (HalfW + 38.0f);
        const FVector RailEnd = CNext - Rights[FMath::Min(N - 1, i + Step)] * (HalfW + 38.0f);
        const FVector SegVec = RailEnd - RailStart;
        const float SegLen = SegVec.Size();
        if (SegLen > 40.0f && SegLen < 4000.0f)
        {
            const FRotator SegRot = SegVec.Rotation();
            GuardrailPosts->AddInstance(FTransform(
                SegRot,
                RailStart + FVector(0, 0, 34.0f),
                FVector(0.10f, 0.10f, 0.72f)));
            GuardrailBeams->AddInstance(FTransform(
                SegRot,
                (RailStart + RailEnd) * 0.5f + FVector(0, 0, 62.0f),
                FVector(SegLen / 100.0f, 0.08f, 0.26f)));
        }

        // Grounded roadside spruce trees (placed accurately on the verge skirt!) & alpine boulders
        for (int32 t = 0; t < 4; ++t)
        {
            const float Side = ((i + t) % 2 == 0) ? 1.0f : -1.0f;
            const float LatM = 6.0f + static_cast<float>((i * 19 + t * 29) % 22);
            const FVector ProbeXY = C + R * ((HalfW + LatM * 100.0f) * Side);

            // Check distance to ALL guide road stations so no tree ever lands on an adjacent hairpin!
            float MinDistSq = FLT_MAX;
            for (int32 g = 0; g < GuideCenters.Num(); ++g)
            {
                const float Dx = ProbeXY.X - GuideCenters[g].X;
                const float Dy = ProbeXY.Y - GuideCenters[g].Y;
                const float D2 = Dx * Dx + Dy * Dy;
                if (D2 < MinDistSq) MinDistSq = D2;
            }
            if (MinDistSq < (HalfW + 450.0f) * (HalfW + 450.0f)) continue;

            // Exact Z matching the road verge skirt slope (-16 cm at +1.3 m down to -560 cm at +28 m)
            const float SkirtFrac = FMath::Clamp((LatM - 1.3f) / 26.7f, 0.0f, 1.0f);
            const float GroundZ = C.Z - (16.0f + SkirtFrac * 544.0f);
            const FVector Base(ProbeXY.X, ProbeXY.Y, GroundZ - 20.0f);
            const float YawRand = static_cast<float>((i * 37 + t * 91) % 360);

            if (EleM < 1920.0 && t < 3)
            {
                const float TreeScale = 0.85f + static_cast<float>((i * 13 + t * 7) % 11) * 0.09f;
                PineTrunks->AddInstance(FTransform(
                    FRotator(0.0f, YawRand, 0.0f),
                    Base + FVector(0, 0, 145.0f * TreeScale),
                    FVector(0.28f * TreeScale, 0.28f * TreeScale, 3.1f * TreeScale)));

                for (int32 tier = 0; tier < 5; ++tier)
                {
                    const float TierZ = (240.0f + tier * 145.0f) * TreeScale;
                    const float TierR = (3.0f - tier * 0.48f) * TreeScale;
                    const float TierH = (2.8f - tier * 0.24f) * TreeScale;
                    PineCanopies->AddInstance(FTransform(
                        FRotator(0.0f, YawRand + tier * 29.0f, 0.0f),
                        Base + FVector(0, 0, TierZ),
                        FVector(TierR, TierR, TierH)));
                }
                ++TreeCount;
            }
            else
            {
                const float RockS = 1.0f + static_cast<float>((i * 19 + t * 11) % 8) * 0.30f;
                AlpineRocks->AddInstance(FTransform(
                    FRotator(10.0f, YawRand, 15.0f),
                    Base + FVector(0, 0, RockS * 25.0f),
                    FVector(RockS * 1.3f, RockS * 0.95f, RockS * 0.65f)));
            }
        }
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Built Swiss world '%s': %d stations, %d road verts, %d terrain verts, %d spruce trees"),
        *Route.Name, N, TotalRoadVerts, GridVerts.Num(), TreeCount);
}
