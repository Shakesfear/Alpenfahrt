#include "AlpenRideWaterComponent.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInterface.h"
#include "Engine/World.h"
#include "GameFramework/PlayerController.h"
#include "GameFramework/Pawn.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Async/Async.h"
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

void UAlpenRideWaterComponent::ResetForRoute(const FString& RouteId)
{
    ActiveRouteId = RouteId;
    ++WaterGeneration;
    bWaterFetchInFlight = false;
    LastWaterFetchDistM = -1e9;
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
            WP.CachedBounds2D.Init();
            FVector Sum = FVector::ZeroVector;
            for (const FVector& LLH : WP.Wgs84LonLatEle)
            {
                const FVector P = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                    FVector(LLH.X, LLH.Y, LLH.Z + AlpenRideMath::SwissGeoidUndulationM));
                WP.CachedUnrealRing.Add(P);
                WP.CachedBounds2D += FVector2D(P.X, P.Y);
                Sum += P;
            }
            if (WP.CachedUnrealRing.Num() > 0)
            {
                WP.CachedCenter = Sum / static_cast<double>(WP.CachedUnrealRing.Num());
            }
            WP.CachedUnrealHoles.Reset(WP.HolesWgs84.Num());
            for (const TArray<FVector>& HoleWgs : WP.HolesWgs84)
            {
                TArray<FVector> HoleU;
                HoleU.Reserve(HoleWgs.Num());
                for (const FVector& LLH : HoleWgs)
                {
                    HoleU.Add(Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                        FVector(LLH.X, LLH.Y, LLH.Z + AlpenRideMath::SwissGeoidUndulationM)));
                }
                if (HoleU.Num() >= 3)
                {
                    WP.CachedUnrealHoles.Add(MoveTemp(HoleU));
                }
            }
        }
    }
    if (WaterMesh) WaterMesh->ClearAllMeshSections();
    InvalidateSettle();
}

bool UAlpenRideWaterComponent::IsPointInOrNearWater(const FVector& WorldPt, float MarginCm) const
{
    if (PendingWaterPolys.Num() == 0) return false;

    const FVector2D P(WorldPt.X, WorldPt.Y);
    const double MarginSq = static_cast<double>(MarginCm) * static_cast<double>(MarginCm);

    auto PointInRing2D = [](const FVector2D& Pt, const TArray<FVector>& Ring) -> bool
    {
        const int32 N = Ring.Num();
        if (N < 3) return false;
        bool bInside = false;
        for (int32 i = 0, j = N - 1; i < N; j = i++)
        {
            const double Yi = Ring[i].Y;
            const double Yj = Ring[j].Y;
            if ((Yi > Pt.Y) != (Yj > Pt.Y))
            {
                const double InterX = Ring[j].X + (Pt.Y - Yj) * (Ring[i].X - Ring[j].X) / (Yi - Yj);
                if (Pt.X < InterX) bInside = !bInside;
            }
        }
        return bInside;
    };

    auto NearRingEdge2D = [](const FVector2D& Pt, const TArray<FVector>& Ring, double MaxDistSq) -> bool
    {
        const int32 N = Ring.Num();
        if (N < 2 || MaxDistSq <= 0.0) return false;
        for (int32 i = 0, j = N - 1; i < N; j = i++)
        {
            if (AlpenRideMath::DistSqPointToSegment2D(
                    Pt, FVector2D(Ring[j].X, Ring[j].Y), FVector2D(Ring[i].X, Ring[i].Y)) < MaxDistSq)
            {
                return true;
            }
        }
        return false;
    };

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        if (WP.CachedUnrealRing.Num() < 3 || !WP.CachedBounds2D.bIsValid) continue;
        if (WP.CachedBounds2D.ComputeSquaredDistanceToPoint(P) > MarginSq) continue;

        if (PointInRing2D(P, WP.CachedUnrealRing))
        {
            // Inside an island hole = dry land unless right at the island's shoreline
            bool bOnIsland = false;
            for (const TArray<FVector>& Hole : WP.CachedUnrealHoles)
            {
                if (PointInRing2D(P, Hole))
                {
                    bOnIsland = !NearRingEdge2D(P, Hole, MarginSq);
                    break;
                }
            }
            if (!bOnIsland) return true;
        }
        else if (NearRingEdge2D(P, WP.CachedUnrealRing, MarginSq))
        {
            return true;
        }
    }
    return false;
}

bool UAlpenRideWaterComponent::IsPointInOpenLake(const FVector& WorldPt, float ShoreClearanceCm) const
{
    if (PendingWaterPolys.Num() == 0) return false;
    const FVector2D P(WorldPt.X, WorldPt.Y);
    const double ClearSq = static_cast<double>(ShoreClearanceCm) * static_cast<double>(ShoreClearanceCm);

    auto PointInRing = [](const FVector2D& Pt, const TArray<FVector>& Ring) -> bool
    {
        const int32 N = Ring.Num();
        if (N < 3) return false;
        bool bInside = false;
        for (int32 i = 0, j = N - 1; i < N; j = i++)
        {
            const double Yi = Ring[i].Y;
            const double Yj = Ring[j].Y;
            if ((Yi > Pt.Y) != (Yj > Pt.Y))
            {
                const double InterX = Ring[j].X + (Pt.Y - Yj) * (Ring[i].X - Ring[j].X) / (Yi - Yj);
                if (Pt.X < InterX) bInside = !bInside;
            }
        }
        return bInside;
    };

    auto NearEdge = [](const FVector2D& Pt, const TArray<FVector>& Ring, double MaxDistSq) -> bool
    {
        const int32 N = Ring.Num();
        if (N < 2) return false;
        for (int32 i = 0, j = N - 1; i < N; j = i++)
        {
            if (AlpenRideMath::DistSqPointToSegment2D(Pt, FVector2D(Ring[j].X, Ring[j].Y), FVector2D(Ring[i].X, Ring[i].Y)) < MaxDistSq)
            {
                return true;
            }
        }
        return false;
    };

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        if (WP.Kind == TEXT("river") || WP.Kind == TEXT("canal") || WP.Kind == TEXT("stream")) continue;
        if (WP.CachedUnrealRing.Num() < 3 || !WP.CachedBounds2D.bIsValid) continue;
        const FVector2D Size = WP.CachedBounds2D.GetSize();
        if (Size.X < 14000.0 || Size.Y < 14000.0) continue; // Only lakes >= 140 m across
        if (!WP.CachedBounds2D.IsInside(P)) continue;
        if (!PointInRing(P, WP.CachedUnrealRing)) continue;
        if (NearEdge(P, WP.CachedUnrealRing, ClearSq)) continue;

        bool bHitIsland = false;
        for (const TArray<FVector>& Hole : WP.CachedUnrealHoles)
        {
            if (PointInRing(P, Hole) || NearEdge(P, Hole, ClearSq))
            {
                bHitIsland = true;
                break;
            }
        }
        if (!bHitIsland) return true;
    }
    return false;
}

void UAlpenRideWaterComponent::FindOpenLakeSpawnPoints(
    const FVector& RefPos,
    float MaxDistCm,
    float ShoreClearanceCm,
    TArray<FVector>& OutPoints) const
{
    OutPoints.Reset();
    if (PendingWaterPolys.Num() == 0) return;

    const double MaxDistSq = static_cast<double>(MaxDistCm) * static_cast<double>(MaxDistCm);
    const FVector2D Ref2D(RefPos.X, RefPos.Y);

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        if (OutPoints.Num() >= 18) break;
        if (WP.Kind == TEXT("river") || WP.Kind == TEXT("canal") || WP.Kind == TEXT("stream")) continue;
        if (WP.CachedUnrealRing.Num() < 3 || !WP.CachedBounds2D.bIsValid) continue;
        const FVector2D Size = WP.CachedBounds2D.GetSize();
        if (Size.X < 16000.0 || Size.Y < 16000.0) continue;
        if (WP.CachedBounds2D.ComputeSquaredDistanceToPoint(Ref2D) > MaxDistSq) continue;

        // Probe a deterministic grid clipped to the lake's bounds around the rider (120 m .. MaxDistCm)
        const double MinX = FMath::Max(WP.CachedBounds2D.Min.X + ShoreClearanceCm, RefPos.X - MaxDistCm);
        const double MaxX = FMath::Min(WP.CachedBounds2D.Max.X - ShoreClearanceCm, RefPos.X + MaxDistCm);
        const double MinY = FMath::Max(WP.CachedBounds2D.Min.Y + ShoreClearanceCm, RefPos.Y - MaxDistCm);
        const double MaxY = FMath::Min(WP.CachedBounds2D.Max.Y - ShoreClearanceCm, RefPos.Y + MaxDistCm);
        if (MaxX <= MinX || MaxY <= MinY) continue;

        const double WaterZ = WP.CachedCenter.Z + 12.0;
        const double StepCm = FMath::Clamp(FMath::Min(MaxX - MinX, MaxY - MinY) / 5.0, 14000.0, 38000.0);
        for (double X = MinX + StepCm * 0.35; X < MaxX && OutPoints.Num() < 18; X += StepCm)
        {
            for (double Y = MinY + StepCm * 0.35; Y < MaxY && OutPoints.Num() < 18; Y += StepCm)
            {
                const FVector Cand(X, Y, WaterZ);
                const double D2 = FVector::DistSquared2D(Cand, RefPos);
                if (D2 < 7500.0 * 7500.0 || D2 > MaxDistSq) continue;
                if (IsPointInOpenLake(Cand, ShoreClearanceCm))
                {
                    OutPoints.Add(Cand);
                }
            }
        }
    }
}

void UAlpenRideWaterComponent::MaybeTriggerWaterFetch(const FString& RouteId, double RiderDistM, UMaterialInterface* WaterMat)
{
    if (!RouteId.IsEmpty() && !bWaterFetchInFlight && FMath::Abs(RiderDistM - LastWaterFetchDistM) > 2200.0)
    {
        FetchWaterChunk(RouteId, RiderDistM, WaterMat);
    }
}

void UAlpenRideWaterComponent::HandleJumpOrRebase(
    const FString& RouteId,
    double NewRiderDistM,
    ACesiumGeoreference* Georef,
    UMaterialInterface* WaterMat)
{
    ReprojectToGeoref(Georef);
    if (!RouteId.IsEmpty() && FMath::Abs(NewRiderDistM - LastWaterFetchDistM) > 1500.0)
    {
        ++WaterGeneration;
        bWaterFetchInFlight = false;
        LastWaterFetchDistM = -1e9;
        FetchWaterChunk(RouteId, NewRiderDistM, WaterMat);
    }
}

void UAlpenRideWaterComponent::FetchWaterChunk(const FString& RouteId, double CenterDistM, UMaterialInterface* WaterMat)
{
    if (RouteId.IsEmpty() || bWaterFetchInFlight) return;
    ActiveRouteId = RouteId;
    bWaterFetchInFlight = true;
    LastWaterFetchDistM = CenterDistM;
    const uint32 ReqGen = WaterGeneration;

    const FString Url = FString::Printf(
        TEXT("%s/api/routes/%s/ue5-water?distM=%.1f"),
        *AlpenRideMath::GetApiBaseUrl(),
        *AlpenRideMath::UrlEncodePathSegment(RouteId),
        CenterDistM);

    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(25.0f);

    TWeakObjectPtr<UAlpenRideWaterComponent> WeakSelf(this);
    TWeakObjectPtr<UMaterialInterface> WeakMat(WaterMat);

    Req->OnProcessRequestComplete().BindLambda(
        [WeakSelf, WeakMat, RouteId, CenterDistM, ReqGen](FHttpRequestPtr, FHttpResponsePtr Resp, bool bOk)
        {
            if (!bOk || !Resp.IsValid() || Resp->GetResponseCode() != 200)
            {
                AsyncTask(ENamedThreads::GameThread, [WeakSelf, ReqGen]()
                {
                    if (UAlpenRideWaterComponent* Self = WeakSelf.Get())
                    {
                        if (Self->WaterGeneration == ReqGen)
                        {
                            Self->bWaterFetchInFlight = false;
                            Self->LastWaterFetchDistM = -1e9;
                        }
                    }
                });
                return;
            }

            FString Body = Resp->GetContentAsString();
            AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask,
                [WeakSelf, WeakMat, RouteId, CenterDistM, ReqGen, JsonBody = MoveTemp(Body)]() mutable
                {
                    TSharedPtr<FJsonObject> Root;
                    TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonBody);
                    TArray<FPendingWaterPoly> ParsedWater;

                    if (FJsonSerializer::Deserialize(Reader, Root) && Root.IsValid())
                    {
                        const TArray<TSharedPtr<FJsonValue>>* WaterArr = nullptr;
                        if (Root->TryGetArrayField(TEXT("waterPolygons"), WaterArr) && WaterArr)
                        {
                            ParsedWater.Reserve(WaterArr->Num());
                            for (const TSharedPtr<FJsonValue>& Val : *WaterArr)
                            {
                                const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                                if (!Obj.IsValid()) continue;
                                FPendingWaterPoly WP;
                                Obj->TryGetStringField(TEXT("kind"), WP.Kind);
                                double FlowE = 0.0, FlowN = 0.0;
                                Obj->TryGetNumberField(TEXT("flowEast"), FlowE);
                                Obj->TryGetNumberField(TEXT("flowNorth"), FlowN);
                                WP.FlowDir = FVector2D(FlowE, FlowN);
                                const TArray<TSharedPtr<FJsonValue>>* RingArr = nullptr;
                                if (Obj->TryGetArrayField(TEXT("ring"), RingArr) && RingArr)
                                {
                                    WP.Wgs84LonLatEle.Reserve(RingArr->Num());
                                    for (const TSharedPtr<FJsonValue>& PVal : *RingArr)
                                    {
                                        const TArray<TSharedPtr<FJsonValue>>* Coords = nullptr;
                                        if (PVal->TryGetArray(Coords) && Coords && Coords->Num() >= 3)
                                        {
                                            WP.Wgs84LonLatEle.Add(FVector(
                                                (*Coords)[1]->AsNumber(),
                                                (*Coords)[0]->AsNumber(),
                                                (*Coords)[2]->AsNumber()));
                                        }
                                    }
                                }
                                const TArray<TSharedPtr<FJsonValue>>* HolesArr = nullptr;
                                if (Obj->TryGetArrayField(TEXT("holes"), HolesArr) && HolesArr)
                                {
                                    WP.HolesWgs84.Reserve(HolesArr->Num());
                                    for (const TSharedPtr<FJsonValue>& HVal : *HolesArr)
                                    {
                                        const TArray<TSharedPtr<FJsonValue>>* HRing = nullptr;
                                        if (!HVal->TryGetArray(HRing) || !HRing) continue;
                                        TArray<FVector> HolePts;
                                        HolePts.Reserve(HRing->Num());
                                        for (const TSharedPtr<FJsonValue>& PVal : *HRing)
                                        {
                                            const TArray<TSharedPtr<FJsonValue>>* Coords = nullptr;
                                            if (PVal->TryGetArray(Coords) && Coords && Coords->Num() >= 3)
                                            {
                                                HolePts.Add(FVector(
                                                    (*Coords)[1]->AsNumber(),
                                                    (*Coords)[0]->AsNumber(),
                                                    (*Coords)[2]->AsNumber()));
                                            }
                                        }
                                        if (HolePts.Num() >= 3) WP.HolesWgs84.Add(MoveTemp(HolePts));
                                    }
                                }
                                if (WP.Wgs84LonLatEle.Num() >= 3)
                                {
                                    ParsedWater.Add(MoveTemp(WP));
                                }
                            }
                        }
                    }

                    AsyncTask(ENamedThreads::GameThread,
                        [WeakSelf, WeakMat, RouteId, CenterDistM, ReqGen, Water = MoveTemp(ParsedWater)]() mutable
                        {
                            UAlpenRideWaterComponent* Self = WeakSelf.Get();
                            if (!Self || Self->ActiveRouteId != RouteId || Self->WaterGeneration != ReqGen) return;
                            Self->bWaterFetchInFlight = false;

                            ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(Self->GetWorld());
                            const int32 Count = Water.Num();
                            Self->SetWaterPolys(MoveTemp(Water), Georef);
                            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Loaded /ue5-water chunk off-thread @ %.1f km: %d exact-DTM2 lake/river polygons"),
                                CenterDistM / 1000.0, Count);

                            FVector RefPos = FVector::ZeroVector;
                            if (UWorld* W = Self->GetWorld())
                            {
                                if (APlayerController* PC = W->GetFirstPlayerController())
                                {
                                    if (APawn* P = PC->GetPawn()) RefPos = P->GetActorLocation();
                                }
                            }
                            Self->BuildGeometry(RefPos, WeakMat.Get());
                        });
                });
        });

    Req->ProcessRequest();
}

void UAlpenRideWaterComponent::BuildGeometry(const FVector& RefPos, UMaterialInterface* WaterMat)
{
    UWorld* World = GetWorld();
    if (!World || !WaterMesh || PendingWaterPolys.Num() == 0)
    {
        if (WaterMesh) WaterMesh->ClearAllMeshSections();
        return;
    }

    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastWaterBuildPos) > 60000.0 * 60000.0;
    if (bMovedFar)
    {
        WaterSettlePasses = 0;
        LastWaterBuildPos = RefPos;
    }
    else if (WaterSettlePasses >= 1)
    {
        return;
    }
    ++WaterSettlePasses;

    // 7.5 km radius covers the ENTIRE width of Lake Zurich / Obersee / Lake Lucerne / Lake Geneva!
    constexpr double MaxWaterRadSq = 750000.0 * 750000.0;
    constexpr double NearTraceRadSq = 120000.0 * 120000.0;
    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideWaterGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector> Normals;
    TArray<FVector2D> UVs;
    TArray<FLinearColor> Colors; // RG = flow dir encoded [0..1] (UE X=East, Y=-North), B = isRiver (0 lake, 1 river)

    auto Cross2D = [](const FVector2D& A, const FVector2D& B, const FVector2D& C) -> double
    {
        return (B.X - A.X) * (C.Y - A.Y) - (B.Y - A.Y) * (C.X - A.X);
    };
    // Strict interior test for a CCW triangle (A, B, C) with Cross2D(A,B,C) > 0:
    // ignores vertices coincident with A/B/C or collinear along tile boundaries so ears never falsely stall!
    auto PtInTriCCW = [&](const FVector2D& P, const FVector2D& A, const FVector2D& B, const FVector2D& C) -> bool
    {
        // Fast AABB reject skips >95% of vertices before cross products in 200+ vertex lake ear-clipping
        const double MinX = FMath::Min3(A.X, B.X, C.X);
        const double MaxX = FMath::Max3(A.X, B.X, C.X);
        if (P.X < MinX - 1.0 || P.X > MaxX + 1.0) return false;
        const double MinY = FMath::Min3(A.Y, B.Y, C.Y);
        const double MaxY = FMath::Max3(A.Y, B.Y, C.Y);
        if (P.Y < MinY - 1.0 || P.Y > MaxY + 1.0) return false;
        if (FVector2D::DistSquared(P, A) < 1.0 || FVector2D::DistSquared(P, B) < 1.0 || FVector2D::DistSquared(P, C) < 1.0)
            return false;
        const double C1 = Cross2D(A, B, P);
        const double C2 = Cross2D(B, C, P);
        const double C3 = Cross2D(C, A, P);
        return (C1 >= -1e-2) && (C2 >= -1e-2) && (C3 >= -1e-2);
    };

    for (const FPendingWaterPoly& WP : PendingWaterPolys)
    {
        const int32 M = WP.CachedUnrealRing.Num();
        if (M < 3) continue;
        const double Dx = WP.CachedCenter.X - RefPos.X;
        const double Dy = WP.CachedCenter.Y - RefPos.Y;
        const double DistSq = Dx * Dx + Dy * Dy;
        if (DistSq > MaxWaterRadSq) continue;

        // Deduplicate ring while keeping each vertex's exact curved WGS84 DTM2 Z!
        TArray<FVector> Ring3D;
        Ring3D.Reserve(M);
        for (int32 i = 0; i < M; ++i)
        {
            const FVector& P = WP.CachedUnrealRing[i];
            if (Ring3D.Num() > 0 && FVector::DistSquared2D(Ring3D.Last(), P) < 400.0) continue;
            Ring3D.Add(P);
        }
        if (Ring3D.Num() > 2 && FVector::DistSquared2D(Ring3D[0], Ring3D.Last()) < 400.0) Ring3D.Pop();

        // Strip collinear consecutive vertices along MVT tile borders so ear-clipping stays razor-clean
        bool bStrippedCollinear = true;
        int32 StripPasses = 0;
        while (bStrippedCollinear && Ring3D.Num() > 3 && StripPasses++ < 4)
        {
            bStrippedCollinear = false;
            TArray<FVector> Cleaned;
            Cleaned.Reserve(Ring3D.Num());
            const int32 RN = Ring3D.Num();
            for (int32 i = 0; i < RN; ++i)
            {
                const FVector& Prev = Ring3D[(i + RN - 1) % RN];
                const FVector& Cur  = Ring3D[i];
                const FVector& Next = Ring3D[(i + 1) % RN];
                const FVector2D V1(Cur.X - Prev.X, Cur.Y - Prev.Y);
                const FVector2D V2(Next.X - Cur.X, Next.Y - Cur.Y);
                const double L1 = V1.Size();
                const double L2 = V2.Size();
                if (L1 < 1.0 || L2 < 1.0)
                {
                    bStrippedCollinear = true;
                    continue;
                }
                const double SinTheta = FMath::Abs(V1.X * V2.Y - V1.Y * V2.X) / (L1 * L2);
                const double CosTheta = (V1.X * V2.X + V1.Y * V2.Y) / (L1 * L2);
                if (SinTheta < 1e-4 && CosTheta > 0.0)
                {
                    bStrippedCollinear = true;
                    continue;
                }
                Cleaned.Add(Cur);
            }
            if (Cleaned.Num() >= 3) Ring3D = MoveTemp(Cleaned);
            else break;
        }

        const int32 PCount = Ring3D.Num();
        if (PCount < 3) continue;

        double Area2 = 0.0;
        for (int32 i = 0; i < PCount; ++i)
        {
            const FVector& A = Ring3D[i];
            const FVector& B = Ring3D[(i + 1) % PCount];
            Area2 += (A.X * B.Y - B.X * A.Y);
        }
        const double AreaCm2 = FMath::Abs(Area2) * 0.5;
        if (AreaCm2 < 500.0) continue;
        if (Area2 < 0.0) Algo::Reverse(Ring3D);

        // Large lakes (>= 80,000 m^2 = 8e8 cm^2, e.g., Lake Zurich/Obersee) sit on exact curved WGS84 DTM2 + 70cm
        // so adjacent z=14 lake tiles stitch with 0.0mm vertical seam and coarse distant Cesium LOD NEVER pokes through!
        // Smaller near ponds/streams gently refine against Cesium swissALTI3D within +-120cm.
        double DeltaZCm = 70.0;
        if (DistSq < NearTraceRadSq && AreaCm2 < 8.0e8)
        {
            TArray<double> ZDiffs;
            auto SamplePt = [&](const FVector& P)
            {
                FHitResult Hit;
                if (AlpenRideMath::TraceVisibleTerrain(World, ACesium3DTileset::StaticClass(), P + FVector(0, 0, 5000.0), P - FVector(0, 0, 5000.0), P.Z, 220.0, QueryParams, Hit))
                {
                    const double Diff = Hit.Location.Z - P.Z;
                    ZDiffs.Add(Diff);
                }
            };
            SamplePt(WP.CachedCenter);
            const int32 Step = FMath::Max(1, PCount / 4);
            for (int32 i = 0; i < PCount; i += Step) SamplePt(Ring3D[i]);
            if (ZDiffs.Num() > 0)
            {
                ZDiffs.Sort();
                const double BestDiff = ZDiffs[FMath::Clamp(ZDiffs.Num() / 5, 0, ZDiffs.Num() - 1)];
                DeltaZCm = FMath::Clamp(BestDiff + 32.0, -100.0, 140.0);
            }
        }

        // Bridge island inner rings (e.g. Ufenau, Lützelau) into the outer CCW ring via Eberly rightmost-vertex horizontal ray bridge
        if (WP.CachedUnrealHoles.Num() > 0)
        {
            struct FHoleInfo
            {
                TArray<FVector> Pts;
                int32 RightIdx = 0;
                double MaxX = -1e30;
            };
            TArray<FHoleInfo> SortedHoles;
            for (const TArray<FVector>& RawHole : WP.CachedUnrealHoles)
            {
                TArray<FVector> H;
                for (const FVector& P : RawHole)
                {
                    if (H.Num() > 0 && FVector::DistSquared2D(H.Last(), P) < 400.0) continue;
                    H.Add(P);
                }
                if (H.Num() > 2 && FVector::DistSquared2D(H[0], H.Last()) < 400.0) H.Pop();
                if (H.Num() < 3) continue;
                double HArea2 = 0.0;
                for (int32 i = 0; i < H.Num(); ++i)
                {
                    const FVector& A = H[i];
                    const FVector& B = H[(i + 1) % H.Num()];
                    HArea2 += (A.X * B.Y - B.X * A.Y);
                }
                if (FMath::Abs(HArea2) * 0.5 < 500.0) continue;
                // Holes must be CW (negative signed area) inside a CCW outer ring.
                if (HArea2 > 0.0) Algo::Reverse(H);
                int32 BestR = 0;
                for (int32 i = 1; i < H.Num(); ++i)
                {
                    if (H[i].X > H[BestR].X || (H[i].X == H[BestR].X && H[i].Y < H[BestR].Y)) BestR = i;
                }
                FHoleInfo Info;
                Info.MaxX = H[BestR].X;
                Info.RightIdx = BestR;
                Info.Pts = MoveTemp(H);
                SortedHoles.Add(MoveTemp(Info));
            }
            SortedHoles.Sort([](const FHoleInfo& A, const FHoleInfo& B) { return A.MaxX > B.MaxX; });

            for (const FHoleInfo& Hole : SortedHoles)
            {
                const FVector HoleM = Hole.Pts[Hole.RightIdx];
                const int32 ON = Ring3D.Num();
                double BestT = 1e30;
                int32 BestOuterIdx = -1;
                FVector2D RayIsect(0.0, HoleM.Y);
                int32 SegStart = -1;

                for (int32 i = 0; i < ON; ++i)
                {
                    const FVector& A = Ring3D[i];
                    const FVector& B = Ring3D[(i + 1) % ON];
                    if ((A.Y <= HoleM.Y && B.Y > HoleM.Y) || (B.Y <= HoleM.Y && A.Y > HoleM.Y))
                    {
                        const double Frac = (HoleM.Y - A.Y) / (B.Y - A.Y);
                        const double IX = A.X + Frac * (B.X - A.X);
                        if (IX >= HoleM.X - 1e-3 && IX - HoleM.X < BestT)
                        {
                            BestT = IX - HoleM.X;
                            RayIsect = FVector2D(IX, HoleM.Y);
                            SegStart = i;
                        }
                    }
                }
                if (SegStart < 0) continue;

                const FVector& SA = Ring3D[SegStart];
                const FVector& SB = Ring3D[(SegStart + 1) % ON];
                int32 CandidateP = (SA.X >= SB.X) ? SegStart : ((SegStart + 1) % ON);
                BestOuterIdx = CandidateP;

                // Ensure no reflex vertex lies inside triangle (HoleM, RayIsect, Ring3D[CandidateP]).
                const FVector2D M2(HoleM.X, HoleM.Y);
                const FVector2D P2(Ring3D[CandidateP].X, Ring3D[CandidateP].Y);
                double TriArea = Cross2D(M2, RayIsect, P2);
                double BestCosSq = -1.0;
                for (int32 i = 0; i < ON; ++i)
                {
                    if (i == CandidateP) continue;
                    const FVector& V = Ring3D[i];
                    if (V.X < HoleM.X - 1e-3) continue;
                    const FVector2D V2(V.X, V.Y);
                    const bool bInTri = (TriArea >= 0.0)
                        ? PtInTriCCW(V2, M2, RayIsect, P2)
                        : PtInTriCCW(V2, M2, P2, RayIsect);
                    if (bInTri)
                    {
                        const double DX = V.X - HoleM.X;
                        const double DY = V.Y - HoleM.Y;
                        const double LenSq = DX * DX + DY * DY;
                        if (LenSq > 1.0)
                        {
                            const double CosSq = (DX * DX) / LenSq;
                            if (CosSq > BestCosSq)
                            {
                                BestCosSq = CosSq;
                                BestOuterIdx = i;
                            }
                        }
                    }
                }

                // Splice bridge: Outer[0..BestOuterIdx] -> Hole[RightIdx..wrap..RightIdx] -> Outer[BestOuterIdx..end]
                TArray<FVector> Merged;
                Merged.Reserve(ON + Hole.Pts.Num() + 2);
                for (int32 i = 0; i <= BestOuterIdx; ++i) Merged.Add(Ring3D[i]);
                for (int32 k = 0; k <= Hole.Pts.Num(); ++k)
                {
                    Merged.Add(Hole.Pts[(Hole.RightIdx + k) % Hole.Pts.Num()]);
                }
                for (int32 i = BestOuterIdx; i < ON; ++i) Merged.Add(Ring3D[i]);
                Ring3D = MoveTemp(Merged);
            }
        }

        const int32 FinalCount = Ring3D.Num();
        const bool bIsRiver = (WP.Kind == TEXT("river") || WP.Kind == TEXT("canal") || WP.Kind == TEXT("stream"));
        // UE Y = -North, X = East; encode unit flow dir in RG [0..1], bIsRiver in B.
        FVector2D UeFlow(WP.FlowDir.X, -WP.FlowDir.Y);
        if (!UeFlow.IsNearlyZero()) UeFlow.Normalize();
        const FLinearColor FlowCol(
            static_cast<float>(UeFlow.X * 0.5 + 0.5),
            static_cast<float>(UeFlow.Y * 0.5 + 0.5),
            bIsRiver ? 1.0f : 0.0f,
            1.0f);

        const int32 BaseV = Verts.Num();
        TArray<FVector2D> Poly2D;
        Poly2D.SetNumUninitialized(FinalCount);
        for (int32 i = 0; i < FinalCount; ++i)
        {
            Poly2D[i] = FVector2D(Ring3D[i].X, Ring3D[i].Y);
            Verts.Add(FVector(Ring3D[i].X, Ring3D[i].Y, Ring3D[i].Z + DeltaZCm));
            Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(Ring3D[i].X * 0.0005f, Ring3D[i].Y * 0.0005f));
            Colors.Add(FlowCol);
        }

        TArray<int32> Rem;
        Rem.SetNumUninitialized(FinalCount);
        for (int32 i = 0; i < FinalCount; ++i) Rem[i] = i;

        int32 Guard = FinalCount * FinalCount;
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
                    if (PtInTriCCW(Poly2D[IJ], Poly2D[IA], Poly2D[IB], Poly2D[IC]))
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
            if (!bClipped)
            {
                // Relaxed fallback for slightly self-touching harbor/pier rings: clip the convex corner with
                // fewest interior vertices (breaking ties by shortest diagonal) instead of abandoning the lake!
                int32 BestIdx = -1;
                int32 BestInsideCount = TNumericLimits<int32>::Max();
                double BestDiagSq = TNumericLimits<double>::Max();
                for (int32 i = 0; i < RNum; ++i)
                {
                    const int32 IA = Rem[(i + RNum - 1) % RNum];
                    const int32 IB = Rem[i];
                    const int32 IC = Rem[(i + 1) % RNum];
                    if (Cross2D(Poly2D[IA], Poly2D[IB], Poly2D[IC]) <= 0.0) continue;
                    int32 InsideCount = 0;
                    for (int32 j = 0; j < RNum; ++j)
                    {
                        const int32 IJ = Rem[j];
                        if (IJ == IA || IJ == IB || IJ == IC) continue;
                        if (PtInTriCCW(Poly2D[IJ], Poly2D[IA], Poly2D[IB], Poly2D[IC])) ++InsideCount;
                    }
                    const double DiagSq = FVector2D::DistSquared(Poly2D[IA], Poly2D[IC]);
                    if (InsideCount < BestInsideCount || (InsideCount == BestInsideCount && DiagSq < BestDiagSq))
                    {
                        BestInsideCount = InsideCount;
                        BestDiagSq = DiagSq;
                        BestIdx = i;
                    }
                }
                if (BestIdx < 0)
                {
                    // Drop any zero-area collinear spike so remaining vertices finish cleanly
                    Rem.RemoveAt(0);
                    continue;
                }
                const int32 IA = Rem[(BestIdx + RNum - 1) % RNum];
                const int32 IB = Rem[BestIdx];
                const int32 IC = Rem[(BestIdx + 1) % RNum];
                AlpenRideMath::AddUpwardTri(Tris, Verts, BaseV + IA, BaseV + IB, BaseV + IC);
                Rem.RemoveAt(BestIdx);
            }
        }
        if (Rem.Num() == 3)
        {
            AlpenRideMath::AddUpwardTri(Tris, Verts, BaseV + Rem[0], BaseV + Rem[1], BaseV + Rem[2]);
        }
    }

    WaterMesh->ClearAllMeshSections();
    if (Verts.Num() > 0 && Tris.Num() > 0)
    {
        TArray<FProcMeshTangent> Tangents;
        WaterMesh->CreateMeshSection_LinearColor(0, Verts, Tris, Normals, UVs, Colors, Tangents, false);
        if (WaterMat) WaterMesh->SetMaterial(0, WaterMat);
    }
}
