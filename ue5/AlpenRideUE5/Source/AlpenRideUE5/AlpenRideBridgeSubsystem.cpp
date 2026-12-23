#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideMathHelpers.h"
#include "IWebSocket.h"
#include "WebSocketsModule.h"
#include "HttpModule.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Async/Async.h"
#include "RHI.h"
#include "TimerManager.h"
#include "Engine/World.h"
#include "Engine/Engine.h"
#include "Engine/GameViewportClient.h"
#include "HAL/IConsoleManager.h"

namespace
{
bool ParseCompactRouteJson(const TSharedPtr<FJsonObject>& Root, FAlpenRideRouteData& OutRoute)
{
    if (!Root.IsValid()) return false;
    OutRoute.RouteId = Root->GetStringField(TEXT("routeId"));
    OutRoute.Name = Root->GetStringField(TEXT("name"));
    Root->TryGetBoolField(TEXT("isSwiss"), OutRoute.bIsSwiss);
    OutRoute.TotalDistanceM = Root->GetNumberField(TEXT("totalDistanceM"));
    OutRoute.OriginLat = Root->GetNumberField(TEXT("originLat"));
    OutRoute.OriginLon = Root->GetNumberField(TEXT("originLon"));
    OutRoute.OriginElevationM = Root->GetNumberField(TEXT("originElevationM"));

    const TArray<TSharedPtr<FJsonValue>>* StationsArr = nullptr;
    if (Root->TryGetArrayField(TEXT("stations"), StationsArr) && StationsArr)
    {
        OutRoute.Stations.Reserve(StationsArr->Num());
        for (const TSharedPtr<FJsonValue>& Val : *StationsArr)
        {
            const TSharedPtr<FJsonObject> SObj = Val->AsObject();
            if (!SObj.IsValid()) continue;
            FAlpenRideStation St;
            St.DistanceM = SObj->GetNumberField(TEXT("d"));
            St.Latitude = SObj->GetNumberField(TEXT("lat"));
            St.Longitude = SObj->GetNumberField(TEXT("lon"));
            St.ElevationM = SObj->GetNumberField(TEXT("ele"));
            St.HeadingRad = static_cast<float>(SObj->GetNumberField(TEXT("hdg")));
            St.RoadWidthM = static_cast<float>(SObj->GetNumberField(TEXT("w")));
            SObj->TryGetStringField(TEXT("surf"), St.Surface);
            SObj->TryGetStringField(TEXT("str"), St.Structure);
            if (!SObj->TryGetStringField(TEXT("cls"), St.RoadClass) || St.RoadClass.IsEmpty())
            {
                St.RoadClass = (St.RoadWidthM >= 5.3f) ? TEXT("secondary") : TEXT("minor");
            }
            double LanesVal = 0.0;
            if (SObj->TryGetNumberField(TEXT("lanes"), LanesVal) && LanesVal >= 1.0)
            {
                St.Lanes = FMath::RoundToInt(LanesVal);
            }
            else
            {
                const bool bMajor =
                    St.RoadClass == TEXT("motorway") || St.RoadClass == TEXT("trunk") ||
                    St.RoadClass == TEXT("primary") || St.RoadClass == TEXT("secondary") ||
                    St.RoadClass == TEXT("tertiary");
                St.Lanes = (bMajor && St.RoadWidthM >= 5.2f) ? 2 : 1;
            }
            double LcVal = 0.0;
            if (SObj->TryGetNumberField(TEXT("lcL"), LcVal)) St.LandcoverLeft = static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(LcVal), 0, 255));
            if (SObj->TryGetNumberField(TEXT("lcR"), LcVal)) St.LandcoverRight = static_cast<uint8>(FMath::Clamp(FMath::RoundToInt(LcVal), 0, 255));
            OutRoute.Stations.Add(St);
        }
    }
    return OutRoute.Stations.Num() >= 2;
}
}

void UAlpenRideBridgeSubsystem::Initialize(FSubsystemCollectionBase& Collection)
{
    Super::Initialize(Collection);
    FModuleManager::Get().LoadModuleChecked<FWebSocketsModule>(TEXT("WebSockets"));
    ConnectWebSocket();
}

void UAlpenRideBridgeSubsystem::Deinitialize()
{
    if (UWorld* World = GetWorld())
    {
        World->GetTimerManager().ClearTimer(ReconnectTimerHandle);
        World->GetTimerManager().ClearTimer(StatusTimerHandle);
    }
    if (Socket.IsValid())
    {
        Socket->OnConnected().Clear();
        Socket->OnConnectionError().Clear();
        Socket->OnClosed().Clear();
        Socket->OnMessage().Clear();
        Socket->Close();
        Socket.Reset();
    }
    Super::Deinitialize();
}

void UAlpenRideBridgeSubsystem::ConnectWebSocket()
{
    FString BridgeUrl = TEXT("ws://127.0.0.1:3001/ws/sim?role=ue5");
    FString EnvUrl = FPlatformMisc::GetEnvironmentVariable(TEXT("ALPENRIDE_WS_URL"));
    if (!EnvUrl.IsEmpty())
    {
        BridgeUrl = EnvUrl;
    }

    Socket = FWebSocketsModule::Get().CreateWebSocket(BridgeUrl, TEXT(""));

    Socket->OnConnected().AddWeakLambda(this, [this]()
    {
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Connected to C# AlpenRide.Api simulation bridge"));
        SendUe5Status();
        if (UWorld* World = GetWorld())
        {
            World->GetTimerManager().SetTimer(
                StatusTimerHandle,
                this,
                &UAlpenRideBridgeSubsystem::SendUe5Status,
                3.0f,
                true);
        }
    });

    Socket->OnConnectionError().AddWeakLambda(this, [this](const FString& Error)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Bridge connection error: %s"), *Error);
        ScheduleReconnect();
    });

    Socket->OnClosed().AddWeakLambda(this, [this](int32 StatusCode, const FString& Reason, bool bWasClean)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Bridge socket closed (code=%d clean=%d reason=%s)"),
            StatusCode, bWasClean ? 1 : 0, *Reason);
        ScheduleReconnect();
    });

    Socket->OnMessage().AddWeakLambda(this, [this](const FString& Message)
    {
        HandleMessage(Message);
    });

    Socket->Connect();
}

void UAlpenRideBridgeSubsystem::ScheduleReconnect()
{
    if (UWorld* World = GetWorld())
    {
        World->GetTimerManager().ClearTimer(StatusTimerHandle);
        if (!World->GetTimerManager().IsTimerActive(ReconnectTimerHandle))
        {
            World->GetTimerManager().SetTimer(
                ReconnectTimerHandle,
                this,
                &UAlpenRideBridgeSubsystem::ConnectWebSocket,
                2.5f,
                false);
        }
    }
}

void UAlpenRideBridgeSubsystem::SendUe5Status()
{
    if (!Socket.IsValid() || !Socket->IsConnected()) return;

    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("type"), TEXT("ue5_status"));
    Obj->SetStringField(TEXT("gpuName"), GRHIAdapterName);

    FString OutJson;
    TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&OutJson);
    FJsonSerializer::Serialize(Obj, Writer);
    Socket->Send(OutJson);
}

void UAlpenRideBridgeSubsystem::SendLoadProgress(
    const FString& RouteId,
    float TerrainPct,
    float BuildingsPct,
    float WaterPct,
    int32 TreesPlaced,
    int32 TreesPending,
    bool bForestFetching,
    bool bReady)
{
    if (!Socket.IsValid() || !Socket->IsConnected()) return;

    TSharedRef<FJsonObject> Obj = MakeShared<FJsonObject>();
    Obj->SetStringField(TEXT("type"), TEXT("ue5_load_progress"));
    Obj->SetStringField(TEXT("routeId"), RouteId);
    Obj->SetNumberField(TEXT("terrainPct"), FMath::Clamp(TerrainPct, 0.0f, 100.0f));
    Obj->SetNumberField(TEXT("buildingsPct"), FMath::Clamp(BuildingsPct, 0.0f, 100.0f));
    Obj->SetNumberField(TEXT("waterPct"), FMath::Clamp(WaterPct, 0.0f, 100.0f));
    Obj->SetNumberField(TEXT("treesPlaced"), FMath::Max(0, TreesPlaced));
    Obj->SetNumberField(TEXT("treesTotal"), FMath::Max(0, TreesPlaced + TreesPending));
    Obj->SetBoolField(TEXT("forestFetching"), bForestFetching);
    Obj->SetBoolField(TEXT("ready"), bReady);

    FString OutJson;
    TSharedRef<TJsonWriter<>> Writer = TJsonWriterFactory<>::Create(&OutJson);
    FJsonSerializer::Serialize(Obj, Writer);
    Socket->Send(OutJson);
}

void UAlpenRideBridgeSubsystem::HandleMessage(const FString& JsonText)
{
    TSharedPtr<FJsonObject> Root;
    TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonText);
    if (!FJsonSerializer::Deserialize(Reader, Root) || !Root.IsValid()) return;

    const FString MsgType = Root->GetStringField(TEXT("type"));

    if (MsgType == TEXT("rider_pose"))
    {
        LatestPose.Latitude = Root->GetNumberField(TEXT("lat"));
        LatestPose.Longitude = Root->GetNumberField(TEXT("lon"));
        LatestPose.ElevationM = Root->GetNumberField(TEXT("elevationM"));
        LatestPose.DistanceM = Root->GetNumberField(TEXT("distanceM"));
        LatestPose.HeadingRad = static_cast<float>(Root->GetNumberField(TEXT("headingRad")));
        LatestPose.Grade = static_cast<float>(Root->GetNumberField(TEXT("grade")));
        LatestPose.SpeedMs = static_cast<float>(Root->GetNumberField(TEXT("speedMs")));
        LatestPose.PowerW = static_cast<float>(Root->GetNumberField(TEXT("powerW")));
        LatestPose.CadenceRpm = static_cast<float>(Root->GetNumberField(TEXT("cadenceRpm")));
        LatestPose.HeartRateBpm = -1;
        LatestPose.bErgActive = false;
        LatestPose.AvgPowerW = -1.0f;
        LatestPose.AvgCadenceRpm = -1.0f;
        LatestPose.AvgSpeedKmh = -1.0f;
        LatestPose.TotalElapsedSec = 0;
        double OptNum = 0.0;
        if (Root->TryGetNumberField(TEXT("heartRateBpm"), OptNum) && FMath::IsFinite(OptNum) && OptNum > 0.0)
            LatestPose.HeartRateBpm = FMath::RoundToInt(OptNum);
        FString GearStr;
        if (Root->TryGetStringField(TEXT("gearLabel"), GearStr) && !GearStr.IsEmpty())
            LatestPose.GearLabel = GearStr;
        Root->TryGetBoolField(TEXT("ergActive"), LatestPose.bErgActive);
        if (Root->TryGetNumberField(TEXT("avgPowerW"), OptNum) && FMath::IsFinite(OptNum) && OptNum >= 0.0)
            LatestPose.AvgPowerW = static_cast<float>(OptNum);
        if (Root->TryGetNumberField(TEXT("avgCadenceRpm"), OptNum) && FMath::IsFinite(OptNum) && OptNum >= 0.0)
            LatestPose.AvgCadenceRpm = static_cast<float>(OptNum);
        if (Root->TryGetNumberField(TEXT("avgSpeedKmh"), OptNum) && FMath::IsFinite(OptNum) && OptNum >= 0.0)
            LatestPose.AvgSpeedKmh = static_cast<float>(OptNum);
        if (Root->TryGetNumberField(TEXT("totalElapsedSec"), OptNum) && FMath::IsFinite(OptNum) && OptNum >= 0.0)
            LatestPose.TotalElapsedSec = FMath::RoundToInt(OptNum);
        LatestPose.LeanAngleRad = static_cast<float>(Root->GetNumberField(TEXT("leanAngleRad")));
        Root->TryGetStringField(TEXT("posture"), LatestPose.Posture);
        Root->TryGetStringField(TEXT("cameraMode"), LatestPose.CameraMode);
        Root->TryGetBoolField(TEXT("showCockpit"), LatestPose.bShowCockpit);
        Root->TryGetStringField(TEXT("surface"), LatestPose.Surface);
        Root->TryGetStringField(TEXT("structure"), LatestPose.Structure);

        LatestPose.bWorkoutActive = false;
        LatestPose.WorkoutTargetW = 0.0f;
        LatestPose.WorkoutBlockRemainingSec = 0;
        LatestPose.WorkoutTotalRemainingSec = 0;
        LatestPose.WorkoutNextZone = 0;
        LatestPose.WorkoutArchDistM = -1.0;
        Root->TryGetBoolField(TEXT("workoutActive"), LatestPose.bWorkoutActive);
        double WkNum = 0.0;
        if (Root->TryGetNumberField(TEXT("workoutTargetW"), WkNum))
            LatestPose.WorkoutTargetW = static_cast<float>(WkNum);
        if (Root->TryGetNumberField(TEXT("workoutBlockRemainingSec"), WkNum))
            LatestPose.WorkoutBlockRemainingSec = FMath::RoundToInt(WkNum);
        if (Root->TryGetNumberField(TEXT("workoutTotalRemainingSec"), WkNum))
            LatestPose.WorkoutTotalRemainingSec = FMath::RoundToInt(WkNum);
        if (Root->TryGetNumberField(TEXT("workoutNextZone"), WkNum))
            LatestPose.WorkoutNextZone = FMath::RoundToInt(WkNum);
        if (Root->TryGetNumberField(TEXT("workoutArchDistM"), WkNum))
            LatestPose.WorkoutArchDistM = WkNum;

        LatestPose.bShowTraffic = true;
        LatestPose.bShowOtherRiders = true;
        LatestPose.bShowPrGhost = false;
        LatestPose.bShowCows = true;
        LatestPose.PrGhostDistM = -1.0;
        LatestPose.PrGhostSpeedMs = 0.0f;
        Root->TryGetBoolField(TEXT("showTraffic"), LatestPose.bShowTraffic);
        Root->TryGetBoolField(TEXT("showOtherRiders"), LatestPose.bShowOtherRiders);
        Root->TryGetBoolField(TEXT("showPrGhost"), LatestPose.bShowPrGhost);
        Root->TryGetBoolField(TEXT("showCows"), LatestPose.bShowCows);
        if (Root->TryGetNumberField(TEXT("prGhostDistM"), WkNum))
            LatestPose.PrGhostDistM = WkNum;
        if (Root->TryGetNumberField(TEXT("prGhostSpeedMs"), WkNum))
            LatestPose.PrGhostSpeedMs = static_cast<float>(WkNum);

        OnRiderPoseUpdated.Broadcast(LatestPose);
    }
    else if (MsgType == TEXT("route_ref"))
    {
        const FString RouteId = Root->GetStringField(TEXT("routeId"));
        FetchRouteByIdHttp(RouteId);
    }
    else if (MsgType == TEXT("route_loaded"))
    {
        FAlpenRideRouteData NewRoute;
        if (ParseCompactRouteJson(Root, NewRoute))
        {
            ++RouteFetchGeneration;
            InFlightRouteId.Empty();
            ActiveRoute = MoveTemp(NewRoute);
            OnRouteLoaded.Broadcast(ActiveRoute);
        }
    }
    else if (MsgType == TEXT("viewport_resize"))
    {
        int32 ReqW = FMath::RoundToInt(Root->GetNumberField(TEXT("width")));
        int32 ReqH = FMath::RoundToInt(Root->GetNumberField(TEXT("height")));
        // Respect NVENC hardware max width (H.264 caps at 4096px; AV1/H.265 support up to 5120px) and allow 4K height (2160px).
        int32 MaxWidth = 5120;
        if (IConsoleVariable* CodecVar = IConsoleManager::Get().FindConsoleVariable(TEXT("PixelStreaming2.Encoder.Codec")))
        {
            if (CodecVar->GetString().Equals(TEXT("H264"), ESearchCase::IgnoreCase))
            {
                MaxWidth = 4096;
            }
        }
        const int32 MaxHeight = 2160;
        if (ReqW > MaxWidth)
        {
            const double Scale = static_cast<double>(MaxWidth) / static_cast<double>(FMath::Max(1, ReqW));
            ReqW = MaxWidth;
            ReqH = FMath::RoundToInt(static_cast<double>(ReqH) * Scale);
        }
        if (ReqH > MaxHeight)
        {
            const double Scale = static_cast<double>(MaxHeight) / static_cast<double>(FMath::Max(1, ReqH));
            ReqH = MaxHeight;
            ReqW = FMath::RoundToInt(static_cast<double>(ReqW) * Scale);
        }
        // Align to 16px macroblocks for NVENC H.264/AV1 stability
        ReqW = FMath::Clamp(ReqW, 1280, MaxWidth) & ~15;
        ReqH = FMath::Clamp(ReqH, 720, MaxHeight) & ~15;
        if (ReqW >= 1280 && ReqH >= 720 && (ReqW != LastViewportWidth || ReqH != LastViewportHeight))
        {
            if (GEngine && GEngine->GameViewport)
            {
                FVector2D CurSize(0.0, 0.0);
                GEngine->GameViewport->GetViewportSize(CurSize);
                if (FMath::Abs(CurSize.X - ReqW) <= 16.0 && FMath::Abs(CurSize.Y - ReqH) <= 16.0)
                {
                    LastViewportWidth = ReqW;
                    LastViewportHeight = ReqH;
                    UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Stream viewport already matches %dx%d — skipping r.SetRes"),
                        ReqW, ReqH);
                    return;
                }
            }
            LastViewportWidth = ReqW;
            LastViewportHeight = ReqH;
            if (GEngine)
            {
                const FString Cmd = FString::Printf(TEXT("r.SetRes %dx%d"), ReqW, ReqH);
                GEngine->Exec(GetWorld(), *Cmd);
                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Resized stream viewport to %dx%d (aspect %.2f:1, maxW=%d)"),
                    ReqW, ReqH, static_cast<float>(ReqW) / static_cast<float>(ReqH), MaxWidth);
            }
        }
    }
    else if (MsgType == TEXT("weather_update"))
    {
        const TSharedPtr<FJsonObject>* WObj = nullptr;
        if (Root->TryGetObjectField(TEXT("weather"), WObj) && WObj && WObj->IsValid())
        {
            (*WObj)->TryGetStringField(TEXT("preset"), LatestWeather.Preset);
            LatestWeather.TimeOfDayHours = static_cast<float>((*WObj)->GetNumberField(TEXT("timeOfDayHours")));
            LatestWeather.CloudCover = static_cast<float>((*WObj)->GetNumberField(TEXT("cloudCover")));
            LatestWeather.FogDensity = static_cast<float>((*WObj)->GetNumberField(TEXT("fogDensity")));
            LatestWeather.FogTopElevationM = static_cast<float>((*WObj)->GetNumberField(TEXT("fogTopElevationM")));
            LatestWeather.PrecipitationMmH = static_cast<float>((*WObj)->GetNumberField(TEXT("precipitationMmH")));
            LatestWeather.FreezingLevelM = static_cast<float>((*WObj)->GetNumberField(TEXT("freezingLevelM")));
            LatestWeather.WindSpeedMs = static_cast<float>((*WObj)->GetNumberField(TEXT("windSpeedMs")));
            LatestWeather.WindFromDeg = static_cast<float>((*WObj)->GetNumberField(TEXT("windFromDeg")));
            LatestWeather.Wetness = static_cast<float>((*WObj)->GetNumberField(TEXT("wetness")));
            double NumVal = 0.0;
            LatestWeather.TemperatureC = (*WObj)->TryGetNumberField(TEXT("temperatureC"), NumVal) ? static_cast<float>(NumVal) : 15.0f;
            LatestWeather.HumidityPct = (*WObj)->TryGetNumberField(TEXT("humidityPct"), NumVal) ? static_cast<float>(NumVal) : 55.0f;
            LatestWeather.SnowDepthM = (*WObj)->TryGetNumberField(TEXT("snowDepthM"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 5.0f) : 0.0f;
            LatestWeather.SnowfallCmH = (*WObj)->TryGetNumberField(TEXT("snowfallCmH"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 50.0f) : 0.0f;
            LatestWeather.SnowAgeHours = (*WObj)->TryGetNumberField(TEXT("snowAgeHours"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 720.0f) : 12.0f;
            LatestWeather.LakeIceFraction = (*WObj)->TryGetNumberField(TEXT("lakeIceFraction"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 1.0f) : 0.0f;
            FString ClearState;
            LatestWeather.RoadClearState = (*WObj)->TryGetStringField(TEXT("roadClearState"), ClearState) && !ClearState.IsEmpty()
                ? ClearState
                : TEXT("dry");
            LatestWeather.WindGustsMs = (*WObj)->TryGetNumberField(TEXT("windGustsMs"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 50.0f) : LatestWeather.WindSpeedMs * 1.4f;
            LatestWeather.CapeJkg = (*WObj)->TryGetNumberField(TEXT("capeJkg"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 5000.0f) : 0.0f;
            LatestWeather.VisibilityM = (*WObj)->TryGetNumberField(TEXT("visibilityM"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 50.0f, 80000.0f) : 24000.0f;
            LatestWeather.ShortwaveWm2 = (*WObj)->TryGetNumberField(TEXT("shortwaveWm2"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 1400.0f) : 450.0f;
            LatestWeather.SoilMoisture = (*WObj)->TryGetNumberField(TEXT("soilMoisture"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 1.0f) : 0.25f;
            FString SeasonStr;
            LatestWeather.SeasonPhase = (*WObj)->TryGetStringField(TEXT("seasonPhase"), SeasonStr) && !SeasonStr.IsEmpty()
                ? SeasonStr
                : (AlpenRideIsWinterPreset(LatestWeather.Preset) ? TEXT("winter") : TEXT("summer"));
            LatestWeather.RainbowIntensity = (*WObj)->TryGetNumberField(TEXT("rainbowIntensity"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 1.0f) : 0.0f;
            LatestWeather.LightningRate = (*WObj)->TryGetNumberField(TEXT("lightningRate"), NumVal) ? FMath::Clamp(static_cast<float>(NumVal), 0.0f, 1.0f) : 0.0f;
            if (AlpenRideIsWinterPreset(LatestWeather.Preset) && LatestWeather.SnowDepthM < 0.05f)
            {
                LatestWeather.SnowDepthM = AlpenRideDefaultWinterSnowDepthM(LatestWeather.Preset);
                if (LatestWeather.Preset == TEXT("high_pass_snow"))
                {
                    LatestWeather.SnowfallCmH = FMath::Max(LatestWeather.SnowfallCmH, 4.5f);
                    LatestWeather.RoadClearState = TEXT("slush");
                    if (LatestWeather.TemperatureC > 0.0f) LatestWeather.TemperatureC = -1.5f;
                }
                else if (LatestWeather.Preset == TEXT("winter_blizzard"))
                {
                    LatestWeather.SnowfallCmH = FMath::Max(LatestWeather.SnowfallCmH, 12.0f);
                    LatestWeather.RoadClearState = TEXT("packed_snow");
                    LatestWeather.WindSpeedMs = FMath::Max(LatestWeather.WindSpeedMs, 14.5f);
                }
                else if (LatestWeather.Preset == TEXT("winter_bluebird"))
                {
                    LatestWeather.RoadClearState = TEXT("packed_snow");
                }
                else if (LatestWeather.Preset == TEXT("march_thaw"))
                {
                    LatestWeather.RoadClearState = TEXT("slush");
                }
                else if (LatestWeather.Preset == TEXT("winter_alpenglow"))
                {
                    LatestWeather.RoadClearState = TEXT("damp_salt");
                }
            }
            OnWeatherUpdated.Broadcast(LatestWeather);
        }
    }
    else if (MsgType == TEXT("rider_profile"))
    {
        const TSharedPtr<FJsonObject>* PObj = nullptr;
        if (Root->TryGetObjectField(TEXT("profile"), PObj) && PObj && PObj->IsValid())
        {
            double Val = 0.0;
            if ((*PObj)->TryGetNumberField(TEXT("weightKg"), Val))
                LatestProfile.WeightKg = FMath::Clamp(static_cast<float>(Val), 35.0f, 160.0f);
            if ((*PObj)->TryGetNumberField(TEXT("heightCm"), Val))
                LatestProfile.HeightCm = FMath::Clamp(static_cast<float>(Val), 135.0f, 220.0f);
            if ((*PObj)->TryGetNumberField(TEXT("bikeWeightKg"), Val))
                LatestProfile.BikeWeightKg = FMath::Clamp(static_cast<float>(Val), 5.5f, 22.0f);
            if ((*PObj)->TryGetNumberField(TEXT("ftpW"), Val))
                LatestProfile.FtpW = FMath::Clamp(static_cast<float>(Val), 80.0f, 550.0f);
            FString SexStr;
            if ((*PObj)->TryGetStringField(TEXT("sex"), SexStr) && !SexStr.IsEmpty())
                LatestProfile.Sex = SexStr.ToLower();

            const TSharedPtr<FJsonObject>* AppObj = nullptr;
            if ((*PObj)->TryGetObjectField(TEXT("appearance"), AppObj) && AppObj && AppObj->IsValid())
            {
                auto ParseHexColor = [](const FString& Hex, const FLinearColor& Fallback) -> FLinearColor
                {
                    if (Hex.Len() >= 6)
                    {
                        return FLinearColor::FromSRGBColor(FColor::FromHex(Hex));
                    }
                    return Fallback;
                };
                LatestProfile.bHasCustomAppearance = true;
                FString S;
                if ((*AppObj)->TryGetStringField(TEXT("jerseyHex"), S))
                    LatestProfile.JerseyColor = ParseHexColor(S, LatestProfile.JerseyColor);
                if ((*AppObj)->TryGetStringField(TEXT("bikePaintHex"), S))
                    LatestProfile.FrameColor = ParseHexColor(S, LatestProfile.FrameColor);
                if ((*AppObj)->TryGetStringField(TEXT("helmetHex"), S))
                    LatestProfile.HelmetColor = ParseHexColor(S, LatestProfile.HelmetColor);
                if ((*AppObj)->TryGetStringField(TEXT("skinToneHex"), S))
                    LatestProfile.SkinColor = ParseHexColor(S, LatestProfile.SkinColor);
                if ((*AppObj)->TryGetStringField(TEXT("hairColorHex"), S))
                    LatestProfile.HairColor = ParseHexColor(S, LatestProfile.HairColor);
                bool bCross = true;
                if ((*AppObj)->TryGetBoolField(TEXT("showSwissCross"), bCross))
                    LatestProfile.bShowSwissCross = bCross;
                if ((*AppObj)->TryGetStringField(TEXT("hairStyle"), S) && !S.IsEmpty())
                    LatestProfile.HairStyle = S.ToLower();
                if ((*AppObj)->TryGetStringField(TEXT("eyewearTint"), S) && !S.IsEmpty())
                    LatestProfile.EyewearTint = S.ToLower();
                if ((*AppObj)->TryGetStringField(TEXT("bikeArchetype"), S) && !S.IsEmpty())
                    LatestProfile.BikeArchetype = S.ToLower();
                if ((*AppObj)->TryGetStringField(TEXT("wheelDepthMm"), S) && !S.IsEmpty())
                    LatestProfile.WheelDepthMm = S.ToLower();
                if ((*AppObj)->TryGetStringField(TEXT("tireSidewall"), S) && !S.IsEmpty())
                    LatestProfile.TireSidewall = S.ToLower();
                if ((*AppObj)->TryGetStringField(TEXT("weatherKitMode"), S) && !S.IsEmpty())
                    LatestProfile.WeatherKitMode = S.ToLower();
            }

            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Applied rider profile: %.1f kg, %.0f cm, sex=%s, bike=%s, kitMode=%s, FTP=%.0f W"),
                LatestProfile.WeightKg, LatestProfile.HeightCm, *LatestProfile.Sex, *LatestProfile.BikeArchetype, *LatestProfile.WeatherKitMode, LatestProfile.FtpW);
            OnRiderProfileUpdated.Broadcast(LatestProfile);
        }
    }
    else if (MsgType == TEXT("cyclist_action"))
    {
        FString ActionName;
        if (Root->TryGetStringField(TEXT("action"), ActionName) && !ActionName.IsEmpty())
        {
            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Triggered cyclist action: %s"), *ActionName);
            OnCyclistAction.Broadcast(ActionName.ToLower());
        }
    }
}

void UAlpenRideBridgeSubsystem::FetchRouteByIdHttp(const FString& RouteId)
{
    if (RouteId.IsEmpty()) return;
    if (ActiveRoute.RouteId == RouteId && ActiveRoute.Stations.Num() >= 2)
    {
        return; // Already active — skip duplicate reload on tab-focus or WS reconnect
    }
    if (InFlightRouteId == RouteId)
    {
        return;
    }

    InFlightRouteId = RouteId;
    const uint64 Gen = ++RouteFetchGeneration;

    const FString Url = FString::Printf(
        TEXT("%s/api/routes/%s/ue5-route"),
        *AlpenRideMath::GetApiBaseUrl(),
        *AlpenRideMath::UrlEncodePathSegment(RouteId));

    TSharedRef<IHttpRequest, ESPMode::ThreadSafe> Req = FHttpModule::Get().CreateRequest();
    Req->SetURL(Url);
    Req->SetVerb(TEXT("GET"));
    Req->SetTimeout(30.0f);

    TWeakObjectPtr<UAlpenRideBridgeSubsystem> WeakThis(this);
    Req->OnProcessRequestComplete().BindLambda(
        [WeakThis, RouteId, Gen](FHttpRequestPtr, FHttpResponsePtr Resp, bool bOk)
        {
            if (!bOk || !Resp.IsValid() || Resp->GetResponseCode() != 200)
            {
                const int32 Code = Resp.IsValid() ? Resp->GetResponseCode() : -1;
                UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Failed HTTP route fetch for '%s' (HTTP %d)"), *RouteId, Code);
                AsyncTask(ENamedThreads::GameThread, [WeakThis, Gen]()
                {
                    if (UAlpenRideBridgeSubsystem* Self = WeakThis.Get())
                    {
                        if (Self->RouteFetchGeneration == Gen)
                        {
                            Self->InFlightRouteId.Empty();
                        }
                    }
                });
                return;
            }

            FString Body = Resp->GetContentAsString();
            AsyncTask(ENamedThreads::AnyBackgroundThreadNormalTask,
                [WeakThis, RouteId, Gen, JsonBody = MoveTemp(Body)]() mutable
                {
                    TSharedPtr<FJsonObject> Root;
                    TSharedRef<TJsonReader<>> Reader = TJsonReaderFactory<>::Create(JsonBody);
                    FAlpenRideRouteData Parsed;
                    const bool bParsed = FJsonSerializer::Deserialize(Reader, Root) && ParseCompactRouteJson(Root, Parsed);

                    AsyncTask(ENamedThreads::GameThread,
                        [WeakThis, RouteId, Gen, bParsed, RouteData = MoveTemp(Parsed)]() mutable
                        {
                            UAlpenRideBridgeSubsystem* Self = WeakThis.Get();
                            if (!Self || Self->RouteFetchGeneration != Gen) return;
                            Self->InFlightRouteId.Empty();
                            if (!bParsed)
                            {
                                UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] Invalid JSON from /ue5-route for '%s'"), *RouteId);
                                return;
                            }
                            UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Loaded route '%s' (%d stations, origin=%.5f,%.5f) over HTTP"),
                                *RouteData.Name, RouteData.Stations.Num(), RouteData.OriginLat, RouteData.OriginLon);
                            Self->ActiveRoute = MoveTemp(RouteData);
                            Self->OnRouteLoaded.Broadcast(Self->ActiveRoute);
                        });
                });
        });

    Req->ProcessRequest();
}
