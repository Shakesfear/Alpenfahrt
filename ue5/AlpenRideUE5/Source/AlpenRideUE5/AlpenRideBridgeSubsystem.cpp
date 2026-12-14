#include "AlpenRideBridgeSubsystem.h"
#include "IWebSocket.h"
#include "WebSocketsModule.h"
#include "Dom/JsonObject.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "RHI.h"
#include "TimerManager.h"
#include "Engine/World.h"
#include "Engine/Engine.h"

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

    Socket->OnClosed().AddWeakLambda(this, [this](int32, const FString&, bool)
    {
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
        LatestPose.LeanAngleRad = static_cast<float>(Root->GetNumberField(TEXT("leanAngleRad")));
        Root->TryGetStringField(TEXT("posture"), LatestPose.Posture);
        Root->TryGetStringField(TEXT("cameraMode"), LatestPose.CameraMode);
        Root->TryGetBoolField(TEXT("showCockpit"), LatestPose.bShowCockpit);
        Root->TryGetStringField(TEXT("surface"), LatestPose.Surface);
        Root->TryGetStringField(TEXT("structure"), LatestPose.Structure);
        OnRiderPoseUpdated.Broadcast(LatestPose);
    }
    else if (MsgType == TEXT("route_loaded"))
    {
        FAlpenRideRouteData NewRoute;
        NewRoute.RouteId = Root->GetStringField(TEXT("routeId"));
        NewRoute.Name = Root->GetStringField(TEXT("name"));
        Root->TryGetBoolField(TEXT("isSwiss"), NewRoute.bIsSwiss);
        NewRoute.TotalDistanceM = Root->GetNumberField(TEXT("totalDistanceM"));
        NewRoute.OriginLat = Root->GetNumberField(TEXT("originLat"));
        NewRoute.OriginLon = Root->GetNumberField(TEXT("originLon"));
        NewRoute.OriginElevationM = Root->GetNumberField(TEXT("originElevationM"));

        const TArray<TSharedPtr<FJsonValue>>* StationsArr = nullptr;
        if (Root->TryGetArrayField(TEXT("stations"), StationsArr) && StationsArr)
        {
            NewRoute.Stations.Reserve(StationsArr->Num());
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
                NewRoute.Stations.Add(St);
            }
        }
        ActiveRoute = MoveTemp(NewRoute);
        OnRouteLoaded.Broadcast(ActiveRoute);
    }
    else if (MsgType == TEXT("viewport_resize"))
    {
        int32 ReqW = FMath::RoundToInt(Root->GetNumberField(TEXT("width")));
        int32 ReqH = FMath::RoundToInt(Root->GetNumberField(TEXT("height")));
        // Clamp to safe NVENC AV1 / WebRTC bounds (1280x720 up to 5120x1440, multiples of 8)
        ReqW = FMath::Clamp(ReqW, 1280, 5120) & ~7;
        ReqH = FMath::Clamp(ReqH, 720, 1440) & ~7;
        if (ReqW >= 1280 && ReqH >= 720 && (ReqW != LastViewportWidth || ReqH != LastViewportHeight))
        {
            LastViewportWidth = ReqW;
            LastViewportHeight = ReqH;
            if (GEngine)
            {
                const FString Cmd = FString::Printf(TEXT("r.SetRes %dx%d"), ReqW, ReqH);
                GEngine->Exec(GetWorld(), *Cmd);
                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Resized stream viewport to %dx%d (aspect %.2f:1)"),
                    ReqW, ReqH, static_cast<float>(ReqW) / static_cast<float>(ReqH));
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
            OnWeatherUpdated.Broadcast(LatestWeather);
        }
    }
}
