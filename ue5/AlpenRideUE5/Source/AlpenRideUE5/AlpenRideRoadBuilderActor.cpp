#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "ProceduralMeshComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Engine/GameInstance.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "UObject/ConstructorHelpers.h"

AAlpenRideRoadBuilderActor::AAlpenRideRoadBuilderActor()
{
    PrimaryActorTick.bCanEverTick = false;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("Root"));
    SetRootComponent(Root);

    RoadMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("RoadCorridorMesh"));
    RoadMesh->SetupAttachment(Root);
    RoadMesh->bUseAsyncCooking = true;

    TerrainMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("AlpineValleyTerrainMesh"));
    TerrainMesh->SetupAttachment(Root);
    TerrainMesh->bUseAsyncCooking = true;

    PineTrunks = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpinePineTrunks"));
    PineTrunks->SetupAttachment(Root);

    PineCanopies = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("AlpinePineCanopies"));
    PineCanopies->SetupAttachment(Root);

    RoadsideBollards = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("SwissBollards"));
    RoadsideBollards->SetupAttachment(Root);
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
    if (!AsphaltMaterial) AsphaltMaterial = MakeTintedMaterial(FLinearColor(0.14f, 0.15f, 0.16f));
    if (!CobblestoneMaterial) CobblestoneMaterial = MakeTintedMaterial(FLinearColor(0.32f, 0.30f, 0.27f));
    if (!GravelMaterial) GravelMaterial = MakeTintedMaterial(FLinearColor(0.46f, 0.43f, 0.37f));
    if (!RetainingWallMaterial) RetainingWallMaterial = MakeTintedMaterial(FLinearColor(0.38f, 0.37f, 0.35f));
    if (!AlpineTerrainMaterial) AlpineTerrainMaterial = MakeTintedMaterial(FLinearColor(0.16f, 0.28f, 0.11f));

    if (UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cylinder.Cylinder")))
    {
        PineTrunks->SetStaticMesh(Cyl);
        PineTrunks->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.18f, 0.11f, 0.06f)));
    }
    if (UStaticMesh* Cone = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cone.Cone")))
    {
        PineCanopies->SetStaticMesh(Cone);
        PineCanopies->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.06f, 0.17f, 0.07f)));
    }
    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        RoadsideBollards->SetStaticMesh(Cube);
        RoadsideBollards->SetMaterial(0, MakeTintedMaterial(FLinearColor(0.88f, 0.90f, 0.92f)));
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
    // Build a scenic default Swiss pass segment immediately on startup so Pixel Streaming
    // never displays an empty void before the laptop sends its first route_loaded message!
    FAlpenRideRouteData Fallback;
    Fallback.RouteId = TEXT("preview-gotthard");
    Fallback.Name = TEXT("St. Gotthard Pass Preview");
    Fallback.OriginLat = 46.5284;
    Fallback.OriginLon = 8.6092;
    Fallback.OriginElevationM = 1175.0;

    for (int32 i = 0; i <= 120; ++i)
    {
        FAlpenRideStation St;
        St.DistanceM = i * 10.0;
        const double Curve = FMath::Sin(i * 0.045) * 0.0005;
        St.Latitude = Fallback.OriginLat + (i * 10.0) / 111320.0;
        St.Longitude = Fallback.OriginLon + Curve;
        St.ElevationM = Fallback.OriginElevationM + i * 0.65;
        St.RoadWidthM = 6.6f;
        St.Surface = (i > 40) ? TEXT("cobblestone") : TEXT("asphalt");
        Fallback.Stations.Add(St);
    }
    HandleRouteLoaded(Fallback);
}

void AAlpenRideRoadBuilderActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    EnsureMaterials();
    if (Route.Stations.Num() < 2) return;

    RoadMesh->ClearAllMeshSections();
    TerrainMesh->ClearAllMeshSections();

    const int32 N = Route.Stations.Num();
    TArray<FVector> Centers;
    TArray<FVector> Rights;
    Centers.Reserve(N);
    Rights.Reserve(N);

    for (const FAlpenRideStation& St : Route.Stations)
    {
        Centers.Add(Wgs84ToUnrealCm(
            St.Latitude, St.Longitude, St.ElevationM,
            Route.OriginLat, Route.OriginLon, Route.OriginElevationM));
    }
    for (int32 i = 0; i < N; ++i)
    {
        const FVector Prev = Centers[FMath::Max(0, i - 1)];
        const FVector Next = Centers[FMath::Min(N - 1, i + 1)];
        const FVector Fwd = (Next - Prev).GetSafeNormal();
        Rights.Add(FVector::CrossProduct(FVector::UpVector, Fwd).GetSafeNormal());
    }

    auto BuildSurfaceSection = [&](
        int32 SectionIdx,
        const FString& TargetSurf,
        UMaterialInterface* Mat,
        const FLinearColor& EdgeColor,
        const FLinearColor& CenterColor)
    {
        TArray<FVector> Verts;
        TArray<int32> Tris;
        TArray<FVector> Normals;
        TArray<FVector2D> UVs;
        TArray<FLinearColor> Colors;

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
            const float HalfW0 = S0.RoadWidthM * 50.0f;
            const float HalfW1 = S1.RoadWidthM * 50.0f;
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

            for (int32 k = 0; k < 6; ++k) Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(0.0f, V0));
            UVs.Add(FVector2D(0.5f, V0));
            UVs.Add(FVector2D(1.0f, V0));
            UVs.Add(FVector2D(0.0f, V1));
            UVs.Add(FVector2D(0.5f, V1));
            UVs.Add(FVector2D(1.0f, V1));

            Colors.Add(EdgeColor);
            Colors.Add(CenterColor);
            Colors.Add(EdgeColor);
            Colors.Add(EdgeColor);
            Colors.Add(CenterColor);
            Colors.Add(EdgeColor);

            Tris.Add(Base + 0); Tris.Add(Base + 3); Tris.Add(Base + 1);
            Tris.Add(Base + 1); Tris.Add(Base + 3); Tris.Add(Base + 4);
            Tris.Add(Base + 1); Tris.Add(Base + 4); Tris.Add(Base + 2);
            Tris.Add(Base + 2); Tris.Add(Base + 4); Tris.Add(Base + 5);
        }

        if (Verts.Num() > 0)
        {
            RoadMesh->CreateMeshSection_LinearColor(
                SectionIdx, Verts, Tris, Normals, UVs, Colors, TArray<FProcMeshTangent>(), true);
            if (Mat) RoadMesh->SetMaterial(SectionIdx, Mat);
        }
    };

    BuildSurfaceSection(0, TEXT("asphalt"), AsphaltMaterial, FLinearColor(0.20f, 0.21f, 0.22f), FLinearColor(0.15f, 0.16f, 0.17f));
    BuildSurfaceSection(1, TEXT("cobblestone"), CobblestoneMaterial, FLinearColor(0.32f, 0.31f, 0.29f), FLinearColor(0.28f, 0.27f, 0.25f));
    BuildSurfaceSection(2, TEXT("gravel"), GravelMaterial, FLinearColor(0.45f, 0.42f, 0.36f), FLinearColor(0.40f, 0.38f, 0.32f));

    // Build sculpted Swiss alpine valley walls & mountain flanks on both sides of the corridor
    TArray<FVector> TVerts;
    TArray<int32> TTris;
    TArray<FVector> TNormals;
    TArray<FVector2D> TUVs;
    TArray<FLinearColor> TColors;

    const float LateralOffsetsM[] = { -320.0f, -110.0f, -24.0f, -4.2f, 4.2f, 24.0f, 110.0f, 320.0f };
    const int32 NumCols = UE_ARRAY_COUNT(LateralOffsetsM);

    for (int32 i = 0; i < N; ++i)
    {
        const FVector C = Centers[i];
        const FVector R = Rights[i];
        const double AbsEleM = Route.Stations[i].ElevationM;
        const double DistM = Route.Stations[i].DistanceM;

        for (int32 c = 0; c < NumCols; ++c)
        {
            const float OffM = LateralOffsetsM[c];
            const float AbsOff = FMath::Abs(OffM);
            const double Noise = FMath::Sin(DistM * 0.008 + OffM * 0.013) * 0.5
                               + FMath::Cos(DistM * 0.021 - OffM * 0.027) * 0.5;
            // Uphill mountain cliff on right, alpine valley drop + opposite peaks on left
            float DeltaZM = -0.35f;
            if (OffM > 4.5f)
            {
                DeltaZM = FMath::Pow(AbsOff - 4.0f, 1.15f) * 0.36f + static_cast<float>(Noise) * AbsOff * 0.09f;
            }
            else if (OffM < -4.5f)
            {
                DeltaZM = (AbsOff < 120.0f)
                    ? -(AbsOff - 4.0f) * 0.22f + static_cast<float>(Noise) * 6.0f
                    : (AbsOff - 120.0f) * 0.42f - 24.0f + static_cast<float>(Noise) * 18.0f;
            }

            const FVector Pos = C + R * (OffM * 100.0f) + FVector(0, 0, DeltaZM * 100.0f);
            TVerts.Add(Pos);
            TNormals.Add(FVector::UpVector);
            TUVs.Add(FVector2D(OffM * 0.05f, static_cast<float>(DistM) * 0.05f));

            const float VertexEleM = static_cast<float>(AbsEleM) + DeltaZM;
            FLinearColor Col = FLinearColor(0.14f, 0.26f, 0.10f); // Lush Swiss alpine meadow
            if (VertexEleM > 2100.0f)
            {
                Col = FLinearColor(0.86f, 0.90f, 0.95f); // High alpine snow
            }
            else if (VertexEleM > 1700.0f || AbsOff > 100.0f)
            {
                Col = FLinearColor(0.30f, 0.31f, 0.30f); // Swiss granite cliffs
            }
            TColors.Add(Col);
        }
    }

    for (int32 i = 0; i < N - 1; ++i)
    {
        for (int32 c = 0; c < NumCols - 1; ++c)
        {
            if (c == 3) continue; // Leave exact roadbed carved cleanly open!
            const int32 I00 = i * NumCols + c;
            const int32 I10 = (i + 1) * NumCols + c;
            const int32 I01 = i * NumCols + (c + 1);
            const int32 I11 = (i + 1) * NumCols + (c + 1);
            TTris.Add(I00); TTris.Add(I10); TTris.Add(I01);
            TTris.Add(I01); TTris.Add(I10); TTris.Add(I11);
        }
    }

    if (TVerts.Num() > 0)
    {
        TerrainMesh->CreateMeshSection_LinearColor(
            0, TVerts, TTris, TNormals, TUVs, TColors, TArray<FProcMeshTangent>(), false);
        if (AlpineTerrainMaterial) TerrainMesh->SetMaterial(0, AlpineTerrainMaterial);
    }

    // Populate instanced Swiss roadside bollards & alpine spruce forest tiers along the valley slopes
    PineTrunks->ClearInstances();
    PineCanopies->ClearInstances();
    RoadsideBollards->ClearInstances();

    const int32 Step = FMath::Max(1, N / 450);
    for (int32 i = 0; i < N; i += Step)
    {
        const FVector C = Centers[i];
        const FVector R = Rights[i];
        const double EleM = Route.Stations[i].ElevationM;
        const float HalfW = Route.Stations[i].RoadWidthM * 50.0f;

        // Crisp white Swiss roadside bollards every ~30m
        if (i % (Step * 3) == 0)
        {
            for (const float Side : { -1.0f, 1.0f })
            {
                const FVector BPos = C + R * ((HalfW + 58.0f) * Side) + FVector(0, 0, 46.0f);
                RoadsideBollards->AddInstance(FTransform(FRotator::ZeroRotator, BPos, FVector(0.14f, 0.14f, 0.92f)));
            }
        }

        // Swiss Alpine Spruce Pines below treeline (1950m)
        if (EleM < 1950.0)
        {
            for (int32 t = 0; t < 3; ++t)
            {
                const float Side = ((i + t) % 2 == 0) ? 1.0f : -1.0f;
                const float LatM = 9.0f + ((i * 17 + t * 31) % 75);
                const float NoiseZ = (Side > 0.0f) ? FMath::Pow(LatM - 4.0f, 1.15f) * 0.36f : -(LatM - 4.0f) * 0.22f;
                const FVector Base = C + R * (LatM * 100.0f * Side) + FVector(0, 0, NoiseZ * 100.0f);
                const float TreeScale = 0.85f + static_cast<float>((i * 13 + t * 7) % 10) * 0.09f;

                PineTrunks->AddInstance(FTransform(
                    FRotator::ZeroRotator,
                    Base + FVector(0, 0, 140.0f * TreeScale),
                    FVector(0.28f * TreeScale, 0.28f * TreeScale, 3.0f * TreeScale)));

                // 3-tiered Swiss spruce crown
                for (int32 tier = 0; tier < 3; ++tier)
                {
                    const float TierZ = (290.0f + tier * 210.0f) * TreeScale;
                    const float TierR = (2.6f - tier * 0.55f) * TreeScale;
                    const float TierH = (3.4f - tier * 0.45f) * TreeScale;
                    PineCanopies->AddInstance(FTransform(
                        FRotator::ZeroRotator,
                        Base + FVector(0, 0, TierZ),
                        FVector(TierR, TierR, TierH)));
                }
            }
        }
    }
}
