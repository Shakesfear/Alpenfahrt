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
    int32 TraceBudget = 160;
    auto GroundPoint = [&](const FVector& ApproxPt, float DeckLiftCm, FVector& OutPt) -> bool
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
        return true;
    };

    TArray<FVector> VertsA, VertsG;
    TArray<int32> TrisA, TrisG;
    TArray<FVector2D> UVsA, UVsG;

    auto EmitRoadQuadWithSkirts = [](
        TArray<FVector>& Verts,
        TArray<int32>& Tris,
        TArray<FVector2D>& UVs,
        const FVector& PrevG,
        const FVector& CurG,
        const FVector& Right,
        float HalfW,
        float V0,
        float V1)
    {
        const int32 Base = Verts.Num();
        const FVector PL = PrevG - Right * HalfW;
        const FVector PR = PrevG + Right * HalfW;
        const FVector CL = CurG - Right * HalfW;
        const FVector CR = CurG + Right * HalfW;
        // Deck top (4 verts)
        Verts.Add(PL); Verts.Add(PR); Verts.Add(CL); Verts.Add(CR);
        UVs.Add(FVector2D(0.0f, V0)); UVs.Add(FVector2D(1.0f, V0));
        UVs.Add(FVector2D(0.0f, V1)); UVs.Add(FVector2D(1.0f, V1));
        AlpenRideMath::AddQuadUpward(Tris, Verts, Base + 0, Base + 2, Base + 1, Base + 3);

        // Crisp embankment edge skirts (-65cm down, +/-28cm out) so parallel roads never appear paper-thin or buried!
        const FVector PLSk = PL - Right * 28.0f - FVector(0.0, 0.0, 65.0);
        const FVector CLSk = CL - Right * 28.0f - FVector(0.0, 0.0, 65.0);
        const FVector PRSk = PR + Right * 28.0f - FVector(0.0, 0.0, 65.0);
        const FVector CRSk = CR + Right * 28.0f - FVector(0.0, 0.0, 65.0);

        Verts.Add(PLSk); Verts.Add(CLSk);
        UVs.Add(FVector2D(-0.12f, V0)); UVs.Add(FVector2D(-0.12f, V1));
        AlpenRideMath::AddOrientedQuad(Tris, Verts, Base + 4, Base + 5, Base + 0, Base + 2, (-Right + FVector::UpVector * 0.4f).GetSafeNormal());

        Verts.Add(PRSk); Verts.Add(CRSk);
        UVs.Add(FVector2D(1.12f, V0)); UVs.Add(FVector2D(1.12f, V1));
        AlpenRideMath::AddOrientedQuad(Tris, Verts, Base + 1, Base + 3, Base + 6, Base + 7, (Right + FVector::UpVector * 0.4f).GetSafeNormal());
    };

    const AAlpenRideRoadBuilderActor* OwnerRB = Cast<AAlpenRideRoadBuilderActor>(GetOwner());
    for (const FActiveRoadRef& AR : ActiveRoads)
    {
        if (TraceBudget <= 0) break;
        const FPendingSideRoad& SR = PendingSideRoads[AR.Index];
        const int32 M = SR.CachedUnrealPts.Num();
        const float HalfW = FMath::Max(150.0f, SR.WidthM * 50.0f);
        // Paved asphalt sits at +12cm (clearly above Cesium ground, well below main cycleway's +36cm deck).
        const float DeckLiftCm = SR.bIsGravel ? 10.0f : 12.0f;
        const float StepCm = (AR.DistSq < 14000.0 * 14000.0) ? 1200.0f : 2400.0f;

        TArray<FVector>& Verts = SR.bIsGravel ? VertsG : VertsA;
        TArray<int32>& Tris = SR.bIsGravel ? TrisG : TrisA;
        TArray<FVector2D>& UVs = SR.bIsGravel ? UVsG : UVsA;

        float DistAcc = 0.0f;
        for (int32 i = 0; i < M - 1 && TraceBudget > 0; ++i)
        {
            const FVector A = SR.CachedUnrealPts[i];
            const FVector B = SR.CachedUnrealPts[i + 1];
            // Skip far-away sub-segments of long cross-tile roads so TraceBudget focuses on the rider's view!
            if (AlpenRideMath::DistSqPointToSegment2D(Ref2D, FVector2D(A.X, A.Y), FVector2D(B.X, B.Y)) > SegCullSq)
            {
                continue;
            }
            const float Span2D = FVector::Dist2D(A, B);
            if (Span2D < 60.0f) continue;

            const int32 SubSteps = FMath::Clamp(FMath::CeilToInt(Span2D / StepCm), 1, 14);
            FVector PrevG = FVector::ZeroVector;
            bool bHasPrev = false;

            for (int32 s = 0; s <= SubSteps; ++s)
            {
                const float Alpha = static_cast<float>(s) / static_cast<float>(SubSteps);
                const FVector SampleApprox = FMath::Lerp(A, B, Alpha);
                if (FVector::DistSquared2D(SampleApprox, RefPos) > SegCullSq)
                {
                    bHasPrev = false;
                    continue;
                }
                FVector CurG;
                if (!GroundPoint(SampleApprox, DeckLiftCm, CurG))
                {
                    bHasPrev = false;
                    continue;
                }

                if (bHasPrev)
                {
                    const FVector Fwd = FVector(CurG.X - PrevG.X, CurG.Y - PrevG.Y, 0.0f);
                    const float SegLen = Fwd.Size();
                    const float Slope = FMath::Abs(CurG.Z - PrevG.Z) / FMath::Max(SegLen, 1.0f);
                    if (SegLen >= 50.0f && Slope <= 0.24f)
                    {
                        const FVector MidPt = 0.5 * (PrevG + CurG);
                        // Skip quads buried inside the main cycleway so junction overlaps don't poke through or throw skirts across the road!
                        if (!OwnerRB || !OwnerRB->IsTooCloseToMainRoad(MidPt, -25.0f))
                        {
                            const FVector Right = FVector::CrossProduct(FVector::UpVector, Fwd / SegLen).GetSafeNormal();
                            const float V0 = DistAcc * 0.0025f;
                            DistAcc += SegLen;
                            const float V1 = DistAcc * 0.0025f;
                            EmitRoadQuadWithSkirts(Verts, Tris, UVs, PrevG, CurG, Right, HalfW, V0, V1);
                        }
                        else
                        {
                            DistAcc += SegLen;
                        }
                    }
                }

                PrevG = CurG;
                bHasPrev = true;
            }
        }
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
