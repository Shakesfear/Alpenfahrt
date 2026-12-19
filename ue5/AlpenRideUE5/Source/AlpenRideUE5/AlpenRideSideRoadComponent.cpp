#include "AlpenRideSideRoadComponent.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInterface.h"
#include "Engine/World.h"

UAlpenRideSideRoadComponent::UAlpenRideSideRoadComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
}

void UAlpenRideSideRoadComponent::CreateSubobjects(AActor* Owner, USceneComponent* Root)
{
    if (!Owner || !Root) return;
    SideRoadsMesh = Owner->CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissSideRoadsMesh"));
    SideRoadsMesh->SetupAttachment(Root);
    SideRoadsMesh->bUseAsyncCooking = false;
    SideRoadsMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    SideRoadsMesh->SetCastShadow(false);
}

void UAlpenRideSideRoadComponent::ResetForRoute()
{
    PendingSideRoads.Reset();
    LastSideRoadVertCount = -1;
    LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    SideRoadSettlePasses = 0;
    if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
}

void UAlpenRideSideRoadComponent::SetSideRoads(TArray<FPendingSideRoad>&& InSideRoads, ACesiumGeoreference* Georef)
{
    PendingSideRoads = MoveTemp(InSideRoads);
    ReprojectToGeoref(Georef);
}

void UAlpenRideSideRoadComponent::ReprojectToGeoref(ACesiumGeoreference* Georef)
{
    if (Georef)
    {
        for (FPendingSideRoad& SR : PendingSideRoads)
        {
            SR.CachedUnrealPts.Reset(SR.Wgs84LonLatEle.Num());
            for (const FVector& LLH : SR.Wgs84LonLatEle)
            {
                SR.CachedUnrealPts.Add(Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                    FVector(LLH.X, LLH.Y, LLH.Z + AlpenRideMath::SwissGeoidUndulationM)));
            }
            if (SR.CachedUnrealPts.Num() > 0)
            {
                SR.CachedMidUnreal = SR.CachedUnrealPts[SR.CachedUnrealPts.Num() / 2];
            }
        }
    }
    if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
    SideRoadSettlePasses = 0;
    LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    LastSideRoadVertCount = -1;
}

bool UAlpenRideSideRoadComponent::IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const
{
    const FVector2D P(WorldPt.X, WorldPt.Y);
    constexpr double SideMidCheckSq = 28000.0 * 28000.0;
    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2) continue;
        const double MDx = SR.CachedMidUnreal.X - P.X;
        const double MDy = SR.CachedMidUnreal.Y - P.Y;
        if (MDx * MDx + MDy * MDy > SideMidCheckSq) continue;

        const double SideHalfW = FMath::Max(160.0, static_cast<double>(SR.WidthM) * 48.0);
        const double MinClear = SideHalfW + static_cast<double>(ExtraClearanceCm);
        const double MinClearSq = MinClear * MinClear;
        for (int32 m = 0; m < M - 1; ++m)
        {
            const FVector& A = SR.CachedUnrealPts[m];
            const FVector& B = SR.CachedUnrealPts[m + 1];
            if (AlpenRideMath::DistSqPointToSegment2D(P, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) < MinClearSq)
            {
                return true;
            }
        }
    }
    return false;
}

void UAlpenRideSideRoadComponent::BuildGeometry(const FVector& RefPos, UMaterialInterface* AsphaltMat)
{
    UWorld* World = GetWorld();
    if (!World || !SideRoadsMesh || PendingSideRoads.Num() == 0)
    {
        if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
        LastSideRoadVertCount = 0;
        return;
    }

    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastSideRoadBuildPos) > 7500.0 * 7500.0;
    if (bMovedFar)
    {
        SideRoadSettlePasses = 0;
        LastSideRoadBuildPos = RefPos;
    }
    else if (SideRoadSettlePasses >= 4)
    {
        return; // Already grounded cleanly on refined swissALTI3D — 0 raycasts, 0.00ms game-thread overhead!
    }
    ++SideRoadSettlePasses;

    constexpr double MaxRadiusSq = 32000.0 * 32000.0; // Ground surrounding roads within 320m of rider on swissALTI3D
    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideSideRoadGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    // Now that C# ships true DTM2 tile heights per side-road vertex, tighten deviation rejection to +-18m for crisp snapping!
    const double SideMaxDevCm = 1800.0;
    int32 TraceBudget = 112;
    auto GroundPoint = [&](const FVector& ApproxPt, FVector& OutPt) -> bool
    {
        if (TraceBudget <= 0) return false;
        --TraceBudget;
        TArray<FHitResult> Hits;
        const FVector Start(ApproxPt.X, ApproxPt.Y, ApproxPt.Z + 8000.0);
        const FVector End(ApproxPt.X, ApproxPt.Y, ApproxPt.Z - 8000.0);
        if (!World->LineTraceMultiByChannel(Hits, Start, End, ECC_Visibility, QueryParams))
        {
            return false;
        }
        double BestDiff = SideMaxDevCm;
        bool bFound = false;
        double BestZ = ApproxPt.Z;
        for (const FHitResult& Hit : Hits)
        {
            if (!Hit.GetActor() || !Hit.GetActor()->IsA(ACesium3DTileset::StaticClass())) continue;
            if (Hit.ImpactNormal.Z < 0.45f) continue;
            const double Diff = FMath::Abs(Hit.Location.Z - ApproxPt.Z);
            if (Diff < BestDiff)
            {
                BestDiff = Diff;
                BestZ = Hit.Location.Z;
                bFound = true;
            }
        }
        if (!bFound) return false;
        OutPt = FVector(ApproxPt.X, ApproxPt.Y, BestZ + 12.0); // Sit slightly below main route (+36cm) so junctions blend cleanly
        return true;
    };

    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;

    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        if (TraceBudget <= 0) break;
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2) continue;

        const double MDx = SR.CachedMidUnreal.X - RefPos.X;
        const double MDy = SR.CachedMidUnreal.Y - RefPos.Y;
        if (MDx * MDx + MDy * MDy > MaxRadiusSq) continue;

        const float HalfW = FMath::Max(160.0f, SR.WidthM * 48.0f);
        float DistAcc = 0.0f;

        for (int32 i = 0; i < M - 1 && TraceBudget > 0; ++i)
        {
            const FVector A = SR.CachedUnrealPts[i];
            const FVector B = SR.CachedUnrealPts[i + 1];
            const float Span2D = FVector::Dist2D(A, B);
            if (Span2D < 60.0f) continue;

            const int32 SubSteps = FMath::Clamp(FMath::CeilToInt(Span2D / 2400.0f), 1, 8);
            FVector PrevG = FVector::ZeroVector;
            bool bHasPrev = false;

            for (int32 s = 0; s <= SubSteps; ++s)
            {
                const float Alpha = static_cast<float>(s) / static_cast<float>(SubSteps);
                const FVector SampleApprox = FMath::Lerp(A, B, Alpha);
                FVector CurG;
                if (!GroundPoint(SampleApprox, CurG))
                {
                    bHasPrev = false;
                    continue;
                }

                if (bHasPrev)
                {
                    const FVector Fwd = FVector(CurG.X - PrevG.X, CurG.Y - PrevG.Y, 0.0f);
                    const float SegLen = Fwd.Size();
                    const float Slope = FMath::Abs(CurG.Z - PrevG.Z) / FMath::Max(SegLen, 1.0f);

                    // Reject impossible ski-jump / cliff-wall ramps (>24% longitudinal grade)
                    if (SegLen >= 50.0f && Slope <= 0.24f)
                    {
                        const FVector Right = FVector::CrossProduct(FVector::UpVector, Fwd / SegLen).GetSafeNormal();
                        const int32 Base = Verts.Num();
                        Verts.Add(PrevG - Right * HalfW);
                        Verts.Add(PrevG + Right * HalfW);
                        Verts.Add(CurG - Right * HalfW);
                        Verts.Add(CurG + Right * HalfW);

                        const float V0 = DistAcc * 0.0025f;
                        DistAcc += SegLen;
                        const float V1 = DistAcc * 0.0025f;
                        UVs.Add(FVector2D(0.0f, V0));
                        UVs.Add(FVector2D(1.0f, V0));
                        UVs.Add(FVector2D(0.0f, V1));
                        UVs.Add(FVector2D(1.0f, V1));

                        AlpenRideMath::AddQuadUpward(Tris, Verts, Base + 0, Base + 2, Base + 1, Base + 3);
                    }
                }

                PrevG = CurG;
                bHasPrev = true;
            }
        }
    }

    // Track a lightweight vertex-height checksum so settle passes never drop refined terrain Z values
    double ZChecksum = 0.0;
    for (int32 i = 0; i < Verts.Num(); i += FMath::Max(1, Verts.Num() / 64))
    {
        ZChecksum += Verts[i].Z;
    }
    if (Verts.Num() == LastSideRoadVertCount && !bMovedFar && FMath::Abs(ZChecksum - LastSideRoadZChecksum) < 1.0)
    {
        return;
    }

    LastSideRoadVertCount = Verts.Num();
    LastSideRoadZChecksum = ZChecksum;
    SideRoadsMesh->ClearAllMeshSections();

    if (Verts.Num() > 0)
    {
        AlpenRideMath::ComputeSmoothNormals(Verts, Tris, Normals);
        SideRoadsMesh->CreateMeshSection_LinearColor(
            0, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (AsphaltMat) SideRoadsMesh->SetMaterial(0, AsphaltMat);
    }
}
