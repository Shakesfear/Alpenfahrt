#include "AlpenRideWaterComponent.h"
#include "CesiumGeoreference.h"
#include "Cesium3DTileset.h"
#include "ProceduralMeshComponent.h"
#include "Materials/MaterialInterface.h"
#include "Engine/World.h"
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

    const FString Url = FString::Printf(TEXT("http://127.0.0.1:3001/api/routes/%s/ue5-water?distM=%.1f"), *RouteId, CenterDistM);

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
                        if (Self->WaterGeneration == ReqGen) Self->bWaterFetchInFlight = false;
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

                            Self->BuildGeometry(FVector::ZeroVector, WeakMat.Get());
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

    const bool bMovedFar = FVector::DistSquared2D(RefPos, LastWaterBuildPos) > 25000.0 * 25000.0;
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

    // 7.5 km radius covers the ENTIRE width of Lake Zurich / Obersee / Lake Lucerne / Lake Geneva!
    constexpr double MaxWaterRadSq = 750000.0 * 750000.0;
    constexpr double NearTraceRadSq = 120000.0 * 120000.0;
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
    // Strict interior test for a CCW triangle (A, B, C) with Cross2D(A,B,C) > 0:
    // ignores vertices coincident with A/B/C or collinear along tile boundaries so ears never falsely stall!
    auto PtInTriCCW = [&](const FVector2D& P, const FVector2D& A, const FVector2D& B, const FVector2D& C) -> bool
    {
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

        // Large lakes (>= 80,000 m^2 = 8e8 cm^2, e.g., Lake Zurich/Obersee) sit directly on exact curved WGS84 DTM2 + 45cm
        // so adjacent z=14 lake tiles stitch with 0.0mm vertical seam and coarse distant Cesium LOD NEVER pokes through!
        // Smaller near ponds/streams gently refine against Cesium swissALTI3D within +-120cm.
        double DeltaZCm = 45.0;
        if (DistSq < NearTraceRadSq && AreaCm2 < 8.0e8)
        {
            TArray<double> ZDiffs;
            auto SamplePt = [&](const FVector& P)
            {
                FHitResult Hit;
                if (World->LineTraceSingleByChannel(Hit, P + FVector(0, 0, 5000.0), P - FVector(0, 0, 5000.0), ECC_Visibility, QueryParams) &&
                    Hit.GetActor() && Hit.GetActor()->IsA(ACesium3DTileset::StaticClass()))
                {
                    const double Diff = Hit.Location.Z - P.Z;
                    if (FMath::Abs(Diff) <= 220.0) ZDiffs.Add(Diff);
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

        const int32 BaseV = Verts.Num();
        TArray<FVector2D> Poly2D;
        Poly2D.SetNumUninitialized(PCount);
        for (int32 i = 0; i < PCount; ++i)
        {
            Poly2D[i] = FVector2D(Ring3D[i].X, Ring3D[i].Y);
            Verts.Add(FVector(Ring3D[i].X, Ring3D[i].Y, Ring3D[i].Z + DeltaZCm));
            Normals.Add(FVector::UpVector);
            UVs.Add(FVector2D(Ring3D[i].X * 0.0005f, Ring3D[i].Y * 0.0005f));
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
        TArray<FLinearColor> Colors;
        TArray<FProcMeshTangent> Tangents;
        WaterMesh->CreateMeshSection_LinearColor(0, Verts, Tris, Normals, UVs, Colors, Tangents, false);
        if (WaterMat) WaterMesh->SetMaterial(0, WaterMat);
    }
}
