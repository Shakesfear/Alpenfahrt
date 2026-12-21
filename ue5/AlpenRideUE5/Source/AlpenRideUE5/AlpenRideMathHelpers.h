#pragma once

#include "CoreMinimal.h"
#include "HAL/PlatformMisc.h"
#include "Components/InstancedStaticMeshComponent.h"

namespace AlpenRideMath
{
    // Official swisstopo ch.swisstopo.terrain.3d & swissbuildings3d.3d store LN02 orthometric heights directly (+0.0m!)
    inline constexpr double SwissGeoidUndulationM = 0.0;

    inline FString GetApiBaseUrl()
    {
        FString ApiBase = FPlatformMisc::GetEnvironmentVariable(TEXT("ALPENRIDE_API_URL"));
        if (ApiBase.IsEmpty())
        {
            ApiBase = TEXT("http://127.0.0.1:3001");
        }
        while (ApiBase.EndsWith(TEXT("/")))
        {
            ApiBase.LeftChopInline(1);
        }
        return ApiBase;
    }

    inline FString UrlEncodePathSegment(const FString& Raw)
    {
        FTCHARToUTF8 Utf8(*Raw);
        const uint8* Bytes = reinterpret_cast<const uint8*>(Utf8.Get());
        const int32 Len = Utf8.Length();
        FString Out;
        Out.Reserve(Len * 3);
        for (int32 i = 0; i < Len; ++i)
        {
            const uint8 C = Bytes[i];
            const bool bUnreserved =
                (C >= 'A' && C <= 'Z') ||
                (C >= 'a' && C <= 'z') ||
                (C >= '0' && C <= '9') ||
                C == '-' || C == '_' || C == '.' || C == '~';
            if (bUnreserved)
            {
                Out.AppendChar(static_cast<TCHAR>(C));
            }
            else
            {
                Out += FString::Printf(TEXT("%%%02X"), C);
            }
        }
        return Out;
    }

    inline FVector Wgs84ToUnrealCm(
        double Lat, double Lon, double EleM,
        double OriginLat, double OriginLon, double OriginEleM)
    {
        const double CosLat = FMath::Max(0.2, FMath::Cos(FMath::DegreesToRadians(OriginLat)));
        const double EastM = (Lon - OriginLon) * 111320.0 * CosLat;
        const double NorthM = (Lat - OriginLat) * 111320.0;
        const double UpM = EleM - OriginEleM;
        return FVector(EastM * 100.0, -NorthM * 100.0, UpM * 100.0);
    }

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

    // Oriented triangle facing DesiredNormal (used for bridge decks, parapet walls, and vaulted tunnel arches)
    inline void AddOrientedTri(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 A, int32 B, int32 C,
        const FVector& DesiredNormal)
    {
        const FVector Cross = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
        if (FVector::DotProduct(Cross, DesiredNormal) >= 0.0f)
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

    inline void AddOrientedQuad(
        TArray<int32>& Tris,
        const TArray<FVector>& Verts,
        int32 V00, int32 V10, int32 V01, int32 V11,
        const FVector& DesiredNormal)
    {
        AddOrientedTri(Tris, Verts, V00, V01, V10, DesiredNormal);
        AddOrientedTri(Tris, Verts, V01, V11, V10, DesiredNormal);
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

    // Centripetal Catmull-Rom (alpha = 0.5, Barry-Goldman): mathematically cusp- and loop-free on uneven station gaps!
    inline FVector EvalCatmullRomXYLinearZ(
        const FVector& P0, const FVector& P1, const FVector& P2, const FVector& P3, double T)
    {
        const FVector2D Q0(P0.X, P0.Y);
        const FVector2D Q1(P1.X, P1.Y);
        const FVector2D Q2(P2.X, P2.Y);
        const FVector2D Q3(P3.X, P3.Y);

        const double D12 = FVector2D::Distance(Q1, Q2);
        const double Z = FMath::Lerp(P1.Z, P2.Z, T);
        if (D12 < 50.0)
        {
            return FVector(FMath::Lerp(P1.X, P2.X, T), FMath::Lerp(P1.Y, P2.Y, T), Z);
        }

        const double D01 = FMath::Max(1.0, FVector2D::Distance(Q0, Q1));
        const double D23 = FMath::Max(1.0, FVector2D::Distance(Q2, Q3));
        const double T0 = 0.0;
        const double T1 = T0 + FMath::Sqrt(D01);
        const double T2 = T1 + FMath::Sqrt(D12);
        const double T3 = T2 + FMath::Sqrt(D23);
        const double U = FMath::Lerp(T1, T2, T);

        const FVector2D A1 = Q0 * ((T1 - U) / (T1 - T0)) + Q1 * ((U - T0) / (T1 - T0));
        const FVector2D A2 = Q1 * ((T2 - U) / (T2 - T1)) + Q2 * ((U - T1) / (T2 - T1));
        const FVector2D A3 = Q2 * ((T3 - U) / (T3 - T2)) + Q3 * ((U - T2) / (T3 - T2));
        const FVector2D B1 = A1 * ((T2 - U) / (T2 - T0)) + A2 * ((U - T0) / (T2 - T0));
        const FVector2D B2 = A2 * ((T3 - U) / (T3 - T1)) + A3 * ((U - T1) / (T3 - T1));
        const FVector2D C  = B1 * ((T2 - U) / (T2 - T1)) + B2 * ((U - T1) / (T2 - T1));
        return FVector(C.X, C.Y, Z);
    }

    inline double DistSqPointToSegment2D(const FVector2D& P, const FVector2D& A, const FVector2D& B)
    {
        const FVector2D AB = B - A;
        const double LenSq = AB.SizeSquared();
        const double T = (LenSq > 1.0) ? FMath::Clamp(FVector2D::DotProduct(P - A, AB) / LenSq, 0.0, 1.0) : 0.0;
        return FVector2D::DistSquared(P, A + AB * T);
    }

    // Rejects hidden/fading Cesium tiles whose deferred Chaos QueryOnly collision hasn't drained yet (prevents sky-floating trees/roads!)
    inline bool IsVisibleTerrainHit(const FHitResult& Hit, UClass* TilesetClass)
    {
        const AActor* Actor = Hit.GetActor();
        const UPrimitiveComponent* Comp = Hit.GetComponent();
        if (!Actor || !Comp || !TilesetClass || !Actor->IsA(TilesetClass)) return false;
        if (!Comp->IsVisible()) return false;
        if (const USceneComponent* Parent = Comp->GetAttachParent())
        {
            if (!Parent->IsVisible()) return false;
        }
        return true;
    }

    inline bool TraceVisibleTerrain(
        UWorld* World,
        UClass* TilesetClass,
        const FVector& Start,
        const FVector& End,
        double ExpectedZ,
        double MaxDiffCm,
        const FCollisionQueryParams& Params,
        FHitResult& OutBestHit,
        bool bRequireGentleNormal = false,
        bool* bOutSawAnyTilesetHit = nullptr)
    {
        if (!World) return false;
        // UE5 LineTraceMultiByChannel hard-stops at the FIRST ECR_Block hit!
        // Iteratively ignore hidden/fading Cesium tiles or non-matching blockers so we always pierce through to the visible ground.
        FCollisionQueryParams StepParams = Params;
        double BestDiff = MaxDiffCm;
        bool bFound = false;
        for (int32 Step = 0; Step < 10; ++Step)
        {
            FHitResult Hit;
            if (!World->LineTraceSingleByChannel(Hit, Start, End, ECC_Visibility, StepParams))
            {
                break;
            }
            UPrimitiveComponent* Comp = Hit.GetComponent();
            if (!Comp) break;
            StepParams.AddIgnoredComponent(Comp);

            if (!IsVisibleTerrainHit(Hit, TilesetClass))
            {
                continue;
            }
            if (bOutSawAnyTilesetHit) *bOutSawAnyTilesetHit = true;
            if (bRequireGentleNormal && Hit.ImpactNormal.Z < 0.45f)
            {
                continue;
            }
            const double Diff = FMath::Abs(Hit.Location.Z - ExpectedZ);
            if (Diff < BestDiff)
            {
                BestDiff = Diff;
                OutBestHit = Hit;
                bFound = true;
            }
        }
        return bFound;
    }

    // Deeply roots tree trunks on flat ground AND steep Alpine slopes and compensates baked glTF collection XY pivot offsets!
    inline FTransform ComputeGroundedTreeTransform(
        const FVector& HitLoc,
        const FVector& HitNormal,
        float YawDeg,
        float Scale,
        float MeshMinZ,
        bool bIsBroadleaf,
        const FVector& PivotOffsetLocal)
    {
        const float SafeMinZ = FMath::Max(0.0f, MeshMinZ);
        const float Nz = FMath::Clamp(HitNormal.Z, 0.42f, 1.0f);
        const float SinSlope = FMath::Sqrt(FMath::Max(0.0f, 1.0f - Nz * Nz));
        const float SlopeRatio = SinSlope / Nz;
        const float BaseSinkCm = bIsBroadleaf
            ? FMath::Max(26.0f, 24.0f * Scale)
            : FMath::Max(58.0f, 48.0f * Scale);
        const float SlopeSinkCm = bIsBroadleaf
            ? FMath::Min(95.0f, 70.0f * Scale * SlopeRatio)
            : FMath::Min(195.0f, 120.0f * Scale * SlopeRatio);
        const float TotalSinkCm = SafeMinZ * Scale + BaseSinkCm + SlopeSinkCm;
        const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(YawDeg));
        const FVector TargetGroundPos = HitLoc - FVector(0.0, 0.0, TotalSinkCm);
        const FVector Pos = TargetGroundPos - YawQ.RotateVector(PivotOffsetLocal * Scale);
        return FTransform(YawQ, Pos, FVector(Scale));
    }

    inline bool IsTwoLaneMarkedRoad(const FString& RoadClass, int32 Lanes, float HalfWCm, const FString& Surface)
    {
        if (Surface == TEXT("cobblestone") || Surface == TEXT("gravel")) return false;
        if (Lanes < 2 || HalfWCm < 255.0f) return false;
        return RoadClass == TEXT("motorway") || RoadClass == TEXT("trunk") ||
               RoadClass == TEXT("primary") || RoadClass == TEXT("secondary") ||
               RoadClass == TEXT("tertiary");
    }

    inline bool HasEdgeLines(const FString& RoadClass, int32 Lanes, float HalfWCm, const FString& Surface)
    {
        if (Surface == TEXT("cobblestone") || Surface == TEXT("gravel")) return false;
        if (IsTwoLaneMarkedRoad(RoadClass, Lanes, HalfWCm, Surface)) return true;
        return (RoadClass == TEXT("primary") || RoadClass == TEXT("secondary") || RoadClass == TEXT("tertiary")) && HalfWCm >= 230.0f;
    }

    inline bool HasSwissBollards(const FString& RoadClass, int32 Lanes, float HalfWCm, const FString& Surface)
    {
        if (Surface == TEXT("cobblestone") || Surface == TEXT("gravel")) return false;
        return IsTwoLaneMarkedRoad(RoadClass, Lanes, HalfWCm, Surface);
    }

    inline UInstancedStaticMeshComponent* MakeFoliageISM(
        AActor* Owner, USceneComponent* Root, const TCHAR* Name, bool bCastShadow, int32 EndCullCm)
    {
        UInstancedStaticMeshComponent* Comp = Owner->CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        Comp->SetupAttachment(Root);
        Comp->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        Comp->SetCastShadow(bCastShadow);
        Comp->bAffectDistanceFieldLighting = false;
        Comp->bDisallowNanite = false; // Full UE 5.9 Nanite Foliage for 1M-6.8M tri Poly Haven trees & lush grass!
        Comp->SetCullDistances(0, EndCullCm);
        return Comp;
    }
}

struct FPendingFoliageItem
{
    double Lat = 0.0;
    double Lon = 0.0;
    double Ele = 0.0;
    FVector CachedUnrealPos = FVector::ZeroVector;
    int64 CellKey = 0;
    int32 Kind = 0; // Trees: 0=FirA, 1=FirB, 2=PineA, 3=PineB, 4=BroadleafA, 5=BroadleafB, 6=Orchard | Foliage: 0=Shrub, 1=Fern, 2=Rock, 3=GrassA, 4=Hedge, 5=GrassB
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    bool bIsTree = true;
    bool bExactDem = false;
    bool bVillageOrchard = false;
    bool bDistantTier = false;
    bool bPlaced = false;
};

struct FPendingSideRoad
{
    float WidthM = 5.0f;
    uint8 ClassCode = 5;
    bool bIsGravel = false;
    FVector CachedMidUnreal = FVector::ZeroVector;
    FBox2D CachedBounds2D = FBox2D(ForceInit);
    TArray<FVector> CachedUnrealPts;
    TArray<FVector> Wgs84LonLatEle; // X=Lon, Y=Lat, Z=EleM
};

struct FPendingWaterPoly
{
    FString Kind;
    TArray<FVector> Wgs84LonLatEle;
    TArray<TArray<FVector>> HolesWgs84;
    TArray<FVector> CachedUnrealRing;
    TArray<TArray<FVector>> CachedUnrealHoles;
    FVector2D FlowDir = FVector2D::ZeroVector; // Normalized (East, North) downstream tangent for rivers/streams
    FBox2D CachedBounds2D = FBox2D(ForceInit);
    FVector CachedCenter = FVector::ZeroVector;
};

struct FGroundedFoliageRef
{
    UInstancedStaticMeshComponent* Comp = nullptr;
    int32 InstanceIdx = -1;
    FVector WorldXY = FVector::ZeroVector;
    double CurrentZ = 0.0;
    float CurrentNormalZ = 1.0f;
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    float SinkCm = 12.0f;
    float MeshMinZ = 0.0f;
    float NormalBlend = 0.35f;
    bool bIsTree = false;
    bool bIsBroadleaf = false;
    bool bNearVerified = false;
};

struct FRoadsideGrassSlot
{
    uint8 VariantIdx = 0; // 0=GrassA, 1=GrassB(tall), 2=MeadowC, 3=TallD, 4=Dandelion, 5=Celandine
    int32 InstanceIdx = -1;
    double StationDistM = -1e9;
    FVector WorldPos = FVector::ZeroVector;
    float Scale = 1.0f;
    float YawDeg = 0.0f;
    bool bActive = false;
};
