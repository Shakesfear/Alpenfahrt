#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "ProceduralMeshComponent.h"
#include "CesiumGeoreference.h"
#include "Engine/GameInstance.h"
#include "EngineUtils.h"

AAlpenRideRoadBuilderActor::AAlpenRideRoadBuilderActor()
{
    PrimaryActorTick.bCanEverTick = false;
    RoadMesh = CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("RoadCorridorMesh"));
    SetRootComponent(RoadMesh);
    RoadMesh->bUseAsyncCooking = true;
}

void AAlpenRideRoadBuilderActor::BeginPlay()
{
    Super::BeginPlay();
    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideRoadBuilderActor::HandleRouteLoaded);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
        }
    }
}

ACesiumGeoreference* AAlpenRideRoadBuilderActor::FindGeoreference() const
{
    if (UWorld* World = GetWorld())
    {
        for (TActorIterator<ACesiumGeoreference> It(World); It; ++It)
        {
            return *It;
        }
    }
    return nullptr;
}

void AAlpenRideRoadBuilderActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    ACesiumGeoreference* GeoRef = FindGeoreference();
    if (!GeoRef || Route.Stations.Num() < 2) return;

    // Move CesiumGeoreference origin cleanly to the route start for sub-millimeter UE5 LWC precision
    GeoRef->SetOriginLongitudeLatitudeHeight(
        FVector(Route.OriginLon, Route.OriginLat, Route.OriginElevationM));

    RoadMesh->ClearAllMeshSections();

    const int32 N = Route.Stations.Num();
    TArray<FVector> Centers;
    Centers.Reserve(N);
    for (const FAlpenRideStation& St : Route.Stations)
    {
        // Lift road surface +18 cm above bare DTM / 3D tile undulations so asphalt never z-fights
        const FVector UePos = GeoRef->TransformLongitudeLatitudeHeightPositionToUnreal(
            FVector(St.Longitude, St.Latitude, St.ElevationM + 0.18));
        Centers.Add(UePos);
    }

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
            const FVector Fwd = (C1 - C0).GetSafeNormal();
            const FVector Right = FVector::CrossProduct(FVector::UpVector, Fwd).GetSafeNormal();
            const float HalfW0 = S0.RoadWidthM * 50.0f; // meters -> UE cm * 0.5
            const float HalfW1 = S1.RoadWidthM * 50.0f;
            const float CrownCm = 4.5f;
            const float V0 = static_cast<float>(S0.DistanceM) * 0.12f;
            const float V1 = static_cast<float>(S1.DistanceM) * 0.12f;

            const int32 Base = Verts.Num();
            Verts.Add(C0 - Right * HalfW0);
            Verts.Add(C0 + FVector(0, 0, CrownCm));
            Verts.Add(C0 + Right * HalfW0);
            Verts.Add(C1 - Right * HalfW1);
            Verts.Add(C1 + FVector(0, 0, CrownCm));
            Verts.Add(C1 + Right * HalfW1);

            for (int32 k = 0; k < 6; ++k) Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(0.0f, V0));
            UVs.Add(FVector2D(0.5f, V0));
            UVs.Add(FVector2D(1.0f, V0));
            UVs.Add(FVector2D(0.0f, V1));
            UVs.Add(FVector2D(0.5f, V1));
            UVs.Add(FVector2D(1.0f, V1));

            Tris.Add(Base + 0); Tris.Add(Base + 3); Tris.Add(Base + 1);
            Tris.Add(Base + 1); Tris.Add(Base + 3); Tris.Add(Base + 4);
            Tris.Add(Base + 1); Tris.Add(Base + 4); Tris.Add(Base + 2);
            Tris.Add(Base + 2); Tris.Add(Base + 4); Tris.Add(Base + 5);
        }

        if (Verts.Num() > 0)
        {
            RoadMesh->CreateMeshSection_LinearColor(
                SectionIdx,
                Verts,
                Tris,
                Normals,
                UVs,
                TArray<FLinearColor>(),
                TArray<FProcMeshTangent>(),
                true);
            if (Mat)
            {
                RoadMesh->SetMaterial(SectionIdx, Mat);
            }
        }
    };

    BuildSurfaceSection(0, TEXT("asphalt"), AsphaltMaterial);
    BuildSurfaceSection(1, TEXT("cobblestone"), CobblestoneMaterial);
    BuildSurfaceSection(2, TEXT("gravel"), GravelMaterial);
}
