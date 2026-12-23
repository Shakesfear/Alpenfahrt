#include "AlpenRideSideRoadComponent.h"
#include "AlpenRideRoadBuilderActor.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInterface.h"
#include "Engine/World.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Async/Async.h"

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

void UAlpenRideSideRoadComponent::ResetForRoute(const FString& RouteId)
{
    ActiveRouteId = RouteId;
    ++SideRoadGeneration;
    bFetchInFlight = false;
    LastFetchDistM = -1e9;
    PendingSideRoads.Reset();
    LastSideRoadVertCount = -1;
    LastSideRoadZChecksum = 0.0;
    LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    SideRoadSettlePasses = 0;
    if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
}

void UAlpenRideSideRoadComponent::SetSideRoads(TArray<FPendingSideRoad>&& InSideRoads, ACesiumGeoreference* Georef)
{
    PendingSideRoads = MoveTemp(InSideRoads);
    ReprojectToGeoref(Georef);
    ++SideRoadVersion;
}

void UAlpenRideSideRoadComponent::ReprojectToGeoref(ACesiumGeoreference* Georef)
{
    for (FPendingSideRoad& SR : PendingSideRoads)
    {
        SR.CachedBounds2D.Init();
        if (Georef)
        {
            SR.CachedUnrealPts.Reset(SR.Wgs84LonLatEle.Num());
            for (const FVector& LLH : SR.Wgs84LonLatEle)
            {
                const FVector P = Georef->TransformLongitudeLatitudeHeightPositionToUnreal(
                    FVector(LLH.X, LLH.Y, LLH.Z + AlpenRideMath::SwissGeoidUndulationM));
                SR.CachedUnrealPts.Add(P);
                SR.CachedBounds2D += FVector2D(P.X, P.Y);
            }
        }
        else
        {
            for (const FVector& P : SR.CachedUnrealPts)
            {
                SR.CachedBounds2D += FVector2D(P.X, P.Y);
            }
        }
        if (SR.CachedUnrealPts.Num() > 0)
        {
            SR.CachedMidUnreal = SR.CachedUnrealPts[SR.CachedUnrealPts.Num() / 2];
        }
    }
    if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
    SideRoadSettlePasses = 0;
    LastSideRoadBuildPos = FVector(1e9, 1e9, 0.0);
    LastSideRoadVertCount = -1;
    LastSideRoadZChecksum = 0.0;
}

void UAlpenRideSideRoadComponent::MaybeTriggerSideRoadFetch(
    const FString& RouteId,
    double RiderDistM,
    UMaterialInterface* AsphaltMat,
    UMaterialInterface* GravelMat)
{
    if (!RouteId.IsEmpty() && !bFetchInFlight && FMath::Abs(RiderDistM - LastFetchDistM) > 450.0)
    {
        FetchSideRoadChunk(RouteId, RiderDistM, AsphaltMat, GravelMat);
    }
}

void UAlpenRideSideRoadComponent::HandleJumpOrRebase(
    const FString& RouteId,
    double NewRiderDistM,
    ACesiumGeoreference* Georef,
    UMaterialInterface* AsphaltMat,
    UMaterialInterface* GravelMat)
{
    ReprojectToGeoref(Georef);
    if (!RouteId.IsEmpty() && FMath::Abs(NewRiderDistM - LastFetchDistM) > 260.0)
    {
        ++SideRoadGeneration;
        bFetchInFlight = false;
        LastFetchDistM = -1e9;
        FetchSideRoadChunk(RouteId, NewRiderDistM, AsphaltMat, GravelMat);
    }
}

void UAlpenRideSideRoadComponent::FetchSideRoadChunk(
    const FString& RouteId,
    double CenterDistM,
    UMaterialInterface* AsphaltMat,
    UMaterialInterface* GravelMat)
{
    if (RouteId.IsEmpty() || bFetchInFlight) return;
    ActiveRouteId = RouteId;
    bFetchInFlight = true;
    LastFetchDistM = CenterDistM;
    const uint32 ReqGen = SideRoadGeneration;

    const FString Url = FString::Printf(
        TEXT("%s/api/routes/%s/ue5-side-roads?distM=%.1f"),
        *AlpenRideMath::GetApiBaseUrl(),
        *AlpenRideMath::UrlEncodePathSegment(RouteId),
        CenterDistM);

    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(20.0f);

    TWeakObjectPtr<UAlpenRideSideRoadComponent> WeakSelf(this);
    TWeakObjectPtr<UMaterialInterface> WeakAsphalt(AsphaltMat);
    TWeakObjectPtr<UMaterialInterface> WeakGravel(GravelMat);

    Req->OnProcessRequestComplete().BindLambda(
        [WeakSelf, WeakAsphalt, WeakGravel, RouteId, CenterDistM, ReqGen](FHttpRequestPtr, FHttpResponsePtr Resp, bool bOk)
        {
            if (!bOk || !Resp.IsValid() || Resp->GetResponseCode() != 200)
            {
                AsyncTask(ENamedThreads::GameThread, [WeakSelf, RouteId, CenterDistM, ReqGen]()
                {
                    if (UAlpenRideSideRoadComponent* Self = WeakSelf.Get())
                    {
                        if (Self->SideRoadGeneration == ReqGen)
                        {
                            Self->bFetchInFlight = false;
                            Self->LastFetchDistM = -1e9;
                            UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed to fetch /ue5-side-roads for %s @ %.0fm"), *RouteId, CenterDistM);
                        }
                    }
                });
                return;
            }

            FString Body = Resp->GetContentAsString();
            AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask,
                [WeakSelf, WeakAsphalt, WeakGravel, RouteId, CenterDistM, ReqGen, Json = MoveTemp(Body)]() mutable
                {
                    TSharedPtr<FJsonObject> Root;
                    TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(Json);
                    if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid())
                    {
                        AsyncTask(ENamedThreads::GameThread, [WeakSelf, ReqGen]()
                        {
                            if (UAlpenRideSideRoadComponent* Self = WeakSelf.Get())
                            {
                                if (Self->SideRoadGeneration == ReqGen)
                                {
                                    Self->bFetchInFlight = false;
                                    Self->LastFetchDistM = -1e9;
                                }
                            }
                        });
                        return;
                    }

                    TArray<FPendingSideRoad> Parsed;
                    const TArray<TSharedPtr<FJsonValue>>* SideArr = nullptr;
                    if (Root->TryGetArrayField(TEXT("sideRoads"), SideArr) && SideArr)
                    {
                        Parsed.Reserve(SideArr->Num());
                        for (const TSharedPtr<FJsonValue>& Val : *SideArr)
                        {
                            const TSharedPtr<FJsonObject> Obj = Val->AsObject();
                            if (!Obj.IsValid()) continue;
                            FPendingSideRoad SR;
                            SR.WidthM = static_cast<float>(Obj->GetNumberField(TEXT("w")));
                            double ClsVal = 5.0;
                            if (Obj->TryGetNumberField(TEXT("cls"), ClsVal))
                            {
                                SR.ClassCode = static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(ClsVal), 0, 15));
                            }
                            SR.bIsGravel = (SR.ClassCode == 9);

                            const TArray<TSharedPtr<FJsonValue>>* PtsArr = nullptr;
                            if (Obj->TryGetArrayField(TEXT("pts"), PtsArr) && PtsArr)
                            {
                                for (const TSharedPtr<FJsonValue>& PVal : *PtsArr)
                                {
                                    const TArray<TSharedPtr<FJsonValue>>* Coords = nullptr;
                                    if (PVal->TryGetArray(Coords) && Coords && Coords->Num() >= 3)
                                    {
                                        SR.Wgs84LonLatEle.Add(FVector(
                                            (*Coords)[1]->AsNumber(),
                                            (*Coords)[0]->AsNumber(),
                                            (*Coords)[2]->AsNumber()));
                                    }
                                }
                            }
                            if (SR.Wgs84LonLatEle.Num() >= 2)
                            {
                                Parsed.Add(MoveTemp(SR));
                            }
                        }
                    }

                    AsyncTask(ENamedThreads::GameThread,
                        [WeakSelf, WeakAsphalt, WeakGravel, RouteId, CenterDistM, ReqGen, Roads = MoveTemp(Parsed)]() mutable
                        {
                            UAlpenRideSideRoadComponent* Self = WeakSelf.Get();
                            if (!Self || Self->SideRoadGeneration != ReqGen || Self->ActiveRouteId != RouteId) return;
                            Self->bFetchInFlight = false;
                            const int32 Count = Roads.Num();
                            ACesiumGeoreference* Georef = ACesiumGeoreference::GetDefaultGeoreference(Self->GetWorld());
                            Self->SetSideRoads(MoveTemp(Roads), Georef);
                            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Streamed /ue5-side-roads @ %.1f km: %d nearby roads & tracks"),
                                CenterDistM * 0.001, Count);
                            Self->BuildGeometry(Self->LastSideRoadBuildPos.X < 1e8 ? Self->LastSideRoadBuildPos : FVector::ZeroVector, WeakAsphalt.Get(), WeakGravel.Get());
                        });
                });
        });
    Req->ProcessRequest();
}

bool UAlpenRideSideRoadComponent::IsNearAnySideRoad(const FVector& WorldPt, float ExtraClearanceCm) const
{
    const FVector2D P(WorldPt.X, WorldPt.Y);
    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2 || !SR.CachedBounds2D.bIsValid) continue;

        const double SideHalfW = FMath::Max(150.0, static_cast<double>(SR.WidthM) * 50.0);
        const double MinClear = SideHalfW + static_cast<double>(ExtraClearanceCm);
        const double MinClearSq = MinClear * MinClear;

        // Exact AABB reject — catches long parallel roads even when their midpoint is >500m away!
        if (SR.CachedBounds2D.ComputeSquaredDistanceToPoint(P) > MinClearSq) continue;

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

bool UAlpenRideSideRoadComponent::IsCrossJunctionAt(const FVector& WorldPt, const FVector& RoadFwd2D, float ExtraClearanceCm) const
{
    const FVector2D P(WorldPt.X, WorldPt.Y);
    const FVector2D RF = FVector2D(RoadFwd2D.X, RoadFwd2D.Y).GetSafeNormal();
    for (const FPendingSideRoad& SR : PendingSideRoads)
    {
        const int32 M = SR.CachedUnrealPts.Num();
        if (M < 2 || !SR.CachedBounds2D.bIsValid) continue;

        const double SideHalfW = FMath::Max(150.0, static_cast<double>(SR.WidthM) * 50.0);
        const double MinClear = SideHalfW + static_cast<double>(ExtraClearanceCm);
        const double MinClearSq = MinClear * MinClear;
        if (SR.CachedBounds2D.ComputeSquaredDistanceToPoint(P) > MinClearSq) continue;

        for (int32 m = 0; m < M - 1; ++m)
        {
            const FVector2D A(SR.CachedUnrealPts[m].X, SR.CachedUnrealPts[m].Y);
            const FVector2D B(SR.CachedUnrealPts[m + 1].X, SR.CachedUnrealPts[m + 1].Y);
            if (AlpenRideMath::DistSqPointToSegment2D(P, A, B) < MinClearSq)
            {
                const FVector2D SegDir = (B - A).GetSafeNormal();
                if (RF.IsNearlyZero() || SegDir.IsNearlyZero() || FMath::Abs(FVector2D::DotProduct(SegDir, RF)) < 0.72)
                {
                    return true;
                }
            }
        }
    }
    return false;
}

void UAlpenRideSideRoadComponent::BuildGeometry(
    const FVector& RefPos,
    UMaterialInterface* AsphaltMat,
    UMaterialInterface* GravelMat)
{
    UWorld* World = GetWorld();
    if (!World || !SideRoadsMesh || PendingSideRoads.Num() == 0)
    {
        if (SideRoadsMesh) SideRoadsMesh->ClearAllMeshSections();
        LastSideRoadVertCount = 0;
        return;
    }

    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastSideRoadBuildPos) > 6500.0 * 6500.0;
    if (bMovedFar)
    {
        SideRoadSettlePasses = 0;
        LastSideRoadBuildPos = RefPos;
    }
    else if (SideRoadSettlePasses >= 4)
    {
        return;
    }
    ++SideRoadSettlePasses;

    const FVector2D Ref2D(RefPos.X, RefPos.Y);
    constexpr double MaxRadiusCm = 36000.0;
    constexpr double MaxRadiusSq = MaxRadiusCm * MaxRadiusCm;
    constexpr double SegCullSq = 38500.0 * 38500.0;

    // Collect & sort active nearby roads nearest-first by exact AABB distance so roads next to the rider ALWAYS build!
    struct FActiveRoadRef
    {
        int32 Index;
        double DistSq;
    };
    TArray<FActiveRoadRef> ActiveRoads;
    ActiveRoads.Reserve(128);
    for (int32 idx = 0; idx < PendingSideRoads.Num(); ++idx)
    {
        const FPendingSideRoad& SR = PendingSideRoads[idx];
        if (SR.CachedUnrealPts.Num() < 2 || !SR.CachedBounds2D.bIsValid) continue;
        const double D2 = SR.CachedBounds2D.ComputeSquaredDistanceToPoint(Ref2D);
        if (D2 <= MaxRadiusSq)
        {
            ActiveRoads.Add({ idx, D2 });
        }
    }
    ActiveRoads.Sort([](const FActiveRoadRef& A, const FActiveRoadRef& B) { return A.DistSq < B.DistSq; });

    FCollisionQueryParams QueryParams(SCENE_QUERY_STAT(AlpenRideSideRoadGround), true, GetOwner());
    QueryParams.bReturnPhysicalMaterial = false;

    const double SideMaxDevCm = 2000.0;
    int32 TraceBudget = 280;
    auto GroundPoint = [&](const FVector& ApproxPt, float DeckLiftCm, FVector& OutPt, FVector& OutNormal) -> bool
    {
        if (TraceBudget <= 0) return false;
        --TraceBudget;
        const FVector Start(ApproxPt.X, ApproxPt.Y, ApproxPt.Z + 8000.0);
        const FVector End(ApproxPt.X, ApproxPt.Y, ApproxPt.Z - 8000.0);
        FHitResult BestHit;
        if (!AlpenRideMath::TraceVisibleTerrain(
                World, ACesium3DTileset::StaticClass(), Start, End, ApproxPt.Z, SideMaxDevCm, QueryParams, BestHit, true))
        {
            return false;
        }
        OutPt = FVector(ApproxPt.X, ApproxPt.Y, BestHit.Location.Z + DeckLiftCm);
        OutNormal = BestHit.ImpactNormal.GetSafeNormal();
        if (OutNormal.Z < 0.35f) OutNormal = FVector::UpVector;
        return true;
    };

    TArray<FVector> VertsA, VertsG;
    TArray<int32> TrisA, TrisG;
    TArray<FVector2D> UVsA, UVsG;

    struct FSideRoadNode
    {
        FVector Pos = FVector::ZeroVector;
        FVector Normal = FVector::UpVector;
        float CumDist = 0.0f;
        bool bEmit = false;
    };

    // Emit a continuous mitered, terrain-conforming 4-point cross-section ribbon (LeftSkirt -> LeftEdge -> RightEdge -> RightSkirt)
    // with smoothly grounded end tapers so adjacent segments share vertices cleanly (zero sawtooth gaps or dark floating walls!).
    auto EmitStitchedChain = [&](
        TArray<FVector>& Verts,
        TArray<int32>& Tris,
        TArray<FVector2D>& UVs,
        const TArray<FSideRoadNode>& Chain,
        float HalfW)
    {
        const int32 CN = Chain.Num();
        if (CN < 2) return;

        // Precompute smooth mitered horizontal Right vectors & terrain-matched cross-slope at every vertex
        TArray<FVector> MiterRights;
        TArray<float> CrossSlopes;
        MiterRights.SetNum(CN);
        CrossSlopes.SetNum(CN);

        for (int32 k = 0; k < CN; ++k)
        {
            FVector FwdPrev = FVector::ZeroVector;
            FVector FwdNext = FVector::ZeroVector;
            if (k > 0)
            {
                const FVector D = Chain[k].Pos - Chain[k - 1].Pos;
                FwdPrev = FVector(D.X, D.Y, 0.0).GetSafeNormal();
            }
            if (k + 1 < CN)
            {
                const FVector D = Chain[k + 1].Pos - Chain[k].Pos;
                FwdNext = FVector(D.X, D.Y, 0.0).GetSafeNormal();
            }
            FVector Tangent = (FwdPrev + FwdNext).GetSafeNormal();
            if (Tangent.IsNearlyZero())
            {
                Tangent = !FwdNext.IsNearlyZero() ? FwdNext : (!FwdPrev.IsNearlyZero() ? FwdPrev : FVector::ForwardVector);
            }
            const FVector Right2D = FVector::CrossProduct(FVector::UpVector, Tangent).GetSafeNormal();

            // Clamp miter expansion on tight hairpins to avoid spiky self-intersections
            float MiterScale = 1.0f;
            if (!FwdPrev.IsNearlyZero() && !FwdNext.IsNearlyZero())
            {
                const FVector RPrev = FVector::CrossProduct(FVector::UpVector, FwdPrev).GetSafeNormal();
                const float CosHalf = FMath::Abs(FVector::DotProduct(Right2D, RPrev));
                MiterScale = FMath::Clamp(1.0f / FMath::Max(CosHalf, 0.58f), 1.0f, 1.45f);
            }
            MiterRights[k] = Right2D * MiterScale;

            // Match natural hillside cross-slope from terrain impact normal (clamped +-28%) so edges never float or clip
            const FVector& Nrm = Chain[k].Normal;
            const float Slope = -(Nrm.X * Right2D.X + Nrm.Y * Right2D.Y) / FMath::Max(0.45f, static_cast<float>(Nrm.Z));
            CrossSlopes[k] = FMath::Clamp(Slope, -0.28f, 0.28f);
        }

        // Smooth cross-slope along chain so transitions never step abruptly
        TArray<float> SmoothSlopes = CrossSlopes;
        for (int32 k = 1; k < CN - 1; ++k)
        {
            SmoothSlopes[k] = CrossSlopes[k - 1] * 0.25f + CrossSlopes[k] * 0.50f + CrossSlopes[k + 1] * 0.25f;
        }

        // Split into contiguous runs of valid segments and emit smoothly stitched rings (4 verts per ring)
        int32 RunStart = 0;
        while (RunStart < CN - 1)
        {
            if (!Chain[RunStart].bEmit)
            {
                ++RunStart;
                continue;
            }
            int32 RunEnd = RunStart;
            while (RunEnd + 1 < CN && Chain[RunEnd].bEmit)
            {
                ++RunEnd;
            }
            if (RunEnd > RunStart)
            {
                int32 PrevRing = INDEX_NONE;
                for (int32 k = RunStart; k <= RunEnd; ++k)
                {
                    const bool bIsCap = (k == RunStart || k == RunEnd);
                    // Gently tuck run start/end caps into ground (-10cm) so ends never show dark step ledges
                    const float EndSink = bIsCap ? -10.0f : 0.0f;
                    const FVector& P = Chain[k].Pos;
                    const FVector& R = MiterRights[k];
                    const float Cam = SmoothSlopes[k];
                    const float V = Chain[k].CumDist * 0.0025f;

                    const FVector LEdge = P - R * HalfW + FVector(0.0, 0.0, -HalfW * Cam + EndSink);
                    const FVector REdge = P + R * HalfW + FVector(0.0, 0.0, +HalfW * Cam + EndSink);
                    // Gentle grounded verge apron (+46cm out, -22cm down) instead of harsh -65cm cliff wall!
                    const FVector LSkirt = P - R * (HalfW + 46.0f) + FVector(0.0, 0.0, -(HalfW + 46.0f) * Cam - 22.0f + EndSink);
                    const FVector RSkirt = P + R * (HalfW + 46.0f) + FVector(0.0, 0.0, +(HalfW + 46.0f) * Cam - 22.0f + EndSink);

                    const int32 Ring = Verts.Num();
                    Verts.Add(LSkirt); // 0
                    Verts.Add(LEdge);  // 1
                    Verts.Add(REdge);  // 2
                    Verts.Add(RSkirt); // 3
                    UVs.Add(FVector2D(-0.15f, V));
                    UVs.Add(FVector2D(0.00f, V));
                    UVs.Add(FVector2D(1.00f, V));
                    UVs.Add(FVector2D(1.15f, V));

                    if (PrevRing != INDEX_NONE)
                    {
                        AlpenRideMath::AddQuadUpward(Tris, Verts, PrevRing + 0, Ring + 0, PrevRing + 1, Ring + 1);
                        AlpenRideMath::AddQuadUpward(Tris, Verts, PrevRing + 1, Ring + 1, PrevRing + 2, Ring + 2);
                        AlpenRideMath::AddQuadUpward(Tris, Verts, PrevRing + 2, Ring + 2, PrevRing + 3, Ring + 3);
                    }
                    PrevRing = Ring;
                }
            }
            RunStart = RunEnd + 1;
        }
    };

    const AAlpenRideRoadBuilderActor* OwnerRB = Cast<AAlpenRideRoadBuilderActor>(GetOwner());
    for (const FActiveRoadRef& AR : ActiveRoads)
    {
        if (TraceBudget <= 0) break;
        const FPendingSideRoad& SR = PendingSideRoads[AR.Index];
        const int32 M = SR.CachedUnrealPts.Num();
        const float HalfW = FMath::Max(150.0f, SR.WidthM * 50.0f);
        // Sit snugly above Cesium terrain (+8cm asphalt / +6cm gravel) while staying cleanly below main road (+36cm)
        const float DeckLiftCm = SR.bIsGravel ? 6.0f : 8.0f;
        const float StepCm = (AR.DistSq < 16000.0 * 16000.0) ? 850.0f : 1800.0f;

        TArray<FVector>& Verts = SR.bIsGravel ? VertsG : VertsA;
        TArray<int32>& Tris = SR.bIsGravel ? TrisG : TrisA;
        TArray<FVector2D>& UVs = SR.bIsGravel ? UVsG : UVsA;

        TArray<FSideRoadNode> Chain;
        Chain.Reserve(M * 3);
        float DistAcc = 0.0f;

        auto FlushChain = [&]()
        {
            if (Chain.Num() >= 2)
            {
                // Mark which segments are valid & clear of the main cycleway
                for (int32 k = 0; k < Chain.Num() - 1; ++k)
                {
                    const FVector D = Chain[k + 1].Pos - Chain[k].Pos;
                    const float SegLen = FVector2D(D.X, D.Y).Size();
                    const float Slope = FMath::Abs(D.Z) / FMath::Max(SegLen, 1.0f);
                    const FVector MidPt = 0.5 * (Chain[k].Pos + Chain[k + 1].Pos);
                    Chain[k].bEmit = (SegLen >= 40.0f && Slope <= 0.28f)
                        && (!OwnerRB || !OwnerRB->IsTooCloseToMainRoad(MidPt, 40.0f));
                }
                Chain.Last().bEmit = false;
                EmitStitchedChain(Verts, Tris, UVs, Chain, HalfW);
            }
            Chain.Reset();
        };

        for (int32 i = 0; i < M - 1 && TraceBudget > 0; ++i)
        {
            const FVector A = SR.CachedUnrealPts[i];
            const FVector B = SR.CachedUnrealPts[i + 1];
            if (AlpenRideMath::DistSqPointToSegment2D(Ref2D, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) > SegCullSq)
            {
                FlushChain();
                continue;
            }
            const float Span2D = FVector::Dist2D(A, B);
            if (Span2D < 50.0f) continue;

            const int32 SubSteps = FMath::Clamp(FMath::CeilToInt(Span2D / StepCm), 1, 14);
            // Avoid duplicating the shared vertex A when continuing directly from the previous segment!
            const int32 StartStep = (Chain.Num() > 0 && FVector::DistSquared2D(Chain.Last().Pos, A) < 80.0 * 80.0) ? 1 : 0;

            for (int32 s = StartStep; s <= SubSteps; ++s)
            {
                const float Alpha = static_cast<float>(s) / static_cast<float>(SubSteps);
                const FVector SampleApprox = FMath::Lerp(A, B, Alpha);
                if (FVector::DistSquared2D(SampleApprox, RefPos) > SegCullSq)
                {
                    FlushChain();
                    continue;
                }
                FVector CurG, CurN;
                if (!GroundPoint(SampleApprox, DeckLiftCm, CurG, CurN))
                {
                    FlushChain();
                    continue;
                }
                if (Chain.Num() > 0)
                {
                    DistAcc += FVector::Dist2D(Chain.Last().Pos, CurG);
                }
                FSideRoadNode Node;
                Node.Pos = CurG;
                Node.Normal = CurN;
                Node.CumDist = DistAcc;
                Chain.Add(Node);
            }
        }
        FlushChain();
    }

    const int32 TotalVerts = VertsA.Num() + VertsG.Num();
    double ZChecksum = 0.0;
    for (int32 i = 0; i < VertsA.Num(); i += FMath::Max(1, VertsA.Num() / 64)) ZChecksum += VertsA[i].Z;
    for (int32 i = 0; i < VertsG.Num(); i += FMath::Max(1, VertsG.Num() / 32)) ZChecksum += VertsG[i].Z;
    if (TotalVerts == LastSideRoadVertCount && !bMovedFar && FMath::Abs(ZChecksum - LastSideRoadZChecksum) < 1.0)
    {
        return;
    }

    LastSideRoadVertCount = TotalVerts;
    LastSideRoadZChecksum = ZChecksum;
    SideRoadsMesh->ClearAllMeshSections();

    if (VertsA.Num() > 0)
    {
        TArray<FVector> NormalsA;
        AlpenRideMath::ComputeSmoothNormals(VertsA, TrisA, NormalsA);
        SideRoadsMesh->CreateMeshSection_LinearColor(
            0, VertsA, TrisA, NormalsA, UVsA, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (AsphaltMat) SideRoadsMesh->SetMaterial(0, AsphaltMat);
    }
    if (VertsG.Num() > 0)
    {
        TArray<FVector> NormalsG;
        AlpenRideMath::ComputeSmoothNormals(VertsG, TrisG, NormalsG);
        SideRoadsMesh->CreateMeshSection_LinearColor(
            1, VertsG, TrisG, NormalsG, UVsG, TArray<FLinearColor>(), TArray<FProcMeshTangent>(), false);
        if (GravelMat) SideRoadsMesh->SetMaterial(1, GravelMat);
        else if (AsphaltMat) SideRoadsMesh->SetMaterial(1, AsphaltMat);
    }
}
