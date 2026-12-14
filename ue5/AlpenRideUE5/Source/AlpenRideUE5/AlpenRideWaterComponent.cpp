#include "AlpenRideWaterComponent.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInterface.h"
#include "Engine/World.h"
#include "Algo/Reverse.h"

UAlpenRideWaterComponent::UAlpenRideWaterComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
}

void UAlpenRideWaterComponent::CreateSubobjects(AActor* Owner, USceneComponent* Root)
{
    if (!Owner || !Root) return;
    WaterMesh = Owner->CreateDefaultSubobject<UProceduralMeshComponent>(TEXT("SwissAlpineWaterMesh"));
    WaterMesh->SetupAttachment(Root);
    WaterMesh->bUseAsyncCooking = false;
    WaterMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    WaterMesh->SetCastShadow(false);
}

void UAlpenRideWaterComponent::ResetForRoute()
{
    PendingWaterPolys.Reset();
    InvalidateSettle();
    if (WaterMesh) WaterMesh->ClearAllMeshSections();
}

void UAlpenRideWaterComponent::InvalidateSettle()
{
    WaterSettlePasses = 0;
    LastWaterBuildPos = FVector(1e9, 1e9, 0.0);
}

void UAlpenRideWaterComponent::SetWaterPolys(TArray<FPendingWaterPoly>&& InWaterPolys, ACesiumGeoreference* Georef)
{
    PendingWaterPolys = MoveTemp(InWaterPolys);
    ReprojectToGeoref(Georef);
}

void UAlpenRideWaterComponent::ReprojectToGeoref(ACesiumGeoreference* Georef)
{
    if (Georef)
    {
        for (FPendingWaterPoly& WP : PendingWaterPolys)
        {
            WP.CachedUnrealRing.Reset(WP.Wgs84LonLatEle.Num());
            FVector Sum = FVector::ZeroVector;
            for (const FVector& LLH : WP.Wgs84LonLatEle)
            {
                const FVector P = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                    FVector(LLH.X, LLH.Y, LLH.Z + AlpenRideMath::SwissGeoidUndulationM));
                WP.CachedUnrealRing.Add(P);
                Sum += P;
            }
            if (WP.CachedUnrealRing.Num() > 0)
            {
                WP.CachedCenter = Sum / static_cast<double>(WP.CachedUnrealRing.Num());
            }
        }
    }
    if (WaterMesh) WaterMesh->ClearAllMeshSections();
    InvalidateSettle();
}

void UAlpenRideWaterComponent::BuildGeometry(const FVector& RefPos, UMaterialInterface* WaterMat)
{
    UWorld* World = GetWorld();
    if (!World || !WaterMesh || PendingWaterPolys.Num() == 0)
    {
        if (WaterMesh) WaterMesh->ClearAllMeshSections();
        return;
    }

    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastWaterBuildPos) > 15000.0 * 15000.0;
    if (bMovedFar)
    {
        WaterSettlePasses = 0;
        LastWaterBuildPos = RefPos;
    }
    else if (WaterSettlePasses >= 2)
    {
        return;
    }
    ++WaterSettlePasses;

    constexpr double MaxWaterRadSq = 120000.0 * 120000.0; // Reflective Swiss lakes & rivers within 1.2 km!
    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideWaterGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;

    auto Cross2D = [](const FVector2D& A, const FVector2D& B, const FVector2D& C) -> double
    {
        return (B.X - A.X) * (C.Y - A.Y) - (B.Y - A.Y) * (C.X - A.X);
    };
    auto PtInTri2D = [&](const FVector2D& P, const FVector2D& A, const FVector2D& B, const FVector2D& C) -> bool
    {
        const double C1 = Cross2D(A, B, P);
        const double C2 = Cross2D(B, C, P);
        const double C3 = Cross2D(C, A, P);
        const bool HasNeg = (C1 < 0.0) || (C2 < 0.0) || (C3 < 0.0);
        const bool HasPos = (C1 > 0.0) || (C2 > 0.0) || (C3 > 0.0);
        return !(HasNeg && HasPos);
    };

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        const int32 M = WP.CachedUnrealRing.Num();
        if (M < 3) continue;
        const double Dx = WP.CachedCenter.X - RefPos.X;
        const double Dy = WP.CachedCenter.Y - RefPos.Y;
        if (Dx * Dx + Dy * Dy > MaxWaterRadSq) continue;

        TArray<double> ZSamples;
        auto SamplePt = [&](const FVector& P)
        {
            FHitResult Hit;
            if (World->LineTraceSingleByChannel(Hit, P + FVector(0, 0, 25000.0), P - FVector(0, 0, 25000.0), ECC_Visibility, QueryParams) &&
                Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()))
            {
                ZSamples.Add(Hit.Location.Z);
            }
        };
        SamplePt(WP.CachedCenter);
        const int32 Step = FMath::Max(1, M / 6);
        for (int32 i = 0; i < M; i += Step) SamplePt(WP.CachedUnrealRing[i]);
        if (ZSamples.Num() == 0) continue;
        ZSamples.Sort();
        const double WaterZ = ZSamples[FMath::Clamp(ZSamples.Num() / 3, 0, ZSamples.Num() - 1)] + 32.0;

        TArray<FVector2D> Poly2D;
        Poly2D.Reserve(M);
        for (int32 i = 0; i < M; ++i)
        {
            const FVector2D P2(WP.CachedUnrealRing[i].X, WP.CachedUnrealRing[i].Y);
            if (Poly2D.Num() > 0 && FVector2D::DistSquared(Poly2D.Last(), P2) < 400.0) continue;
            Poly2D.Add(P2);
        }
        if (Poly2D.Num() > 2 && FVector2D::DistSquared(Poly2D[0], Poly2D.Last()) < 400.0) Poly2D.Pop();
        const int32 PCount = Poly2D.Num();
        if (PCount < 3) continue;

        double Area2 = 0.0;
        for (int32 i = 0; i < PCount; ++i)
        {
            const FVector2D& A = Poly2D[i];
            const FVector2D& B = Poly2D[(i + 1) % PCount];
            Area2 += (A.X * B.Y - B.X * A.Y);
        }
        if (FMath::Abs(Area2) < 1000.0) continue;
        if (Area2 < 0.0) Algo::Reverse(Poly2D);

        const int32 BaseV = Verts.Num();
        for (int32 i = 0; i < PCount; ++i)
        {
            Verts.Add(FVector(Poly2D[i].X, Poly2D[i].Y, WaterZ));
            Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(Poly2D[i].X * 0.0005f, Poly2D[i].Y * 0.0005f));
        }

        TArray<int32> Rem;
        Rem.SetNumUninitialized(PCount);
        for (int32 i = 0; i < PCount; ++i) Rem[i] = i;

        int32 Guard = PCount * PCount;
        while (Rem.Num() > 3 && Guard-- > 0)
        {
            bool bClipped = false;
            const int32 RNum = Rem.Num();
            for (int32 i = 0; i < RNum; ++i)
            {
                const int32 IA = Rem[(i + RNum - 1) % RNum];
                const int32 IB = Rem[i];
                const int32 IC = Rem[(i + 1) % RNum];
                if (Cross2D(Poly2D[IA], Poly2D[IB], Poly2D[IC]) <= 1e-4) continue;

                bool bInside = false;
                for (int32 j = 0; j < RNum; ++j)
                {
                    const int32 IJ = Rem[j];
                    if (IJ == IA || IJ == IB || IJ == IC) continue;
                    if (PtInTri2D(Poly2D[IJ], Poly2D[IA], Poly2D[IB], Poly2D[IC]))
                    {
                        bInside = true;
                        break;
                    }
                }
                if (!bInside)
                {
                    AlpenRideMath::AddUpwardTri(Tris, Verts, BaseV + IA, BaseV + IB, BaseV + IC);
                    Rem.RemoveAt(i);
                    bClipped = true;
                    break;
                }
            }
            if (!bClipped) break;
        }
        if (Rem.Num() == 3)
        {
            AlpenRideMath::AddUpwardTri(Tris, Verts, BaseV + Rem[0], BaseV + Rem[1], BaseV + Rem[2]);
        }
    }

    WaterMesh->ClearAllMeshSections();
    if (Verts.Num() > 0 && Tris.Num() > 0)
    {
        WaterMesh->CreateMeshSection_LinearColor(
            0, Verts, Tris, Normals, UVs, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (WaterMat) WaterMesh->SetMaterial(0, WaterMat);
    }
}
