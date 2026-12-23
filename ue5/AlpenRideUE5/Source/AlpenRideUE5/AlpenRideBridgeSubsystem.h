#pragma once

#include "CoreMinimal.h"
#include "Subsystems/GameInstanceSubsystem.h"
#include "AlpenRideTypes.h"
#include "AlpenRideBridgeSubsystem.generated.h"

class IWebSocket;

DECLARE_MULTICAST_DELEGATE_OneParam(FOnAlpenRouteLoaded, const FAlpenRideRouteData&);
DECLARE_MULTICAST_DELEGATE_OneParam(FOnAlpenRiderPoseUpdated, const FAlpenRideRiderPose&);
DECLARE_MULTICAST_DELEGATE_OneParam(FOnAlpenWeatherUpdated, const FAlpenRideWeatherState&);
DECLARE_MULTICAST_DELEGATE_OneParam(FOnAlpenRiderProfileUpdated, const FAlpenRideRiderProfile&);
DECLARE_MULTICAST_DELEGATE_OneParam(FOnAlpenCyclistAction, const FString&);

/**
 * Maintains the persistent local WebSocket link (ws://127.0.0.1:3001/ws/sim?role=ue5)
 * to C# AlpenRide.Api, dispatching incoming route, 60 Hz rider pose, and weather updates
 * onto the Unreal Engine GameThread.
 */
UCLASS()
class ALPENRIDEUE5_API UAlpenRideBridgeSubsystem : public UGameInstanceSubsystem
{
    GENERATED_BODY()

public:
    virtual void Initialize(FSubsystemCollectionBase& Collection) override;
    virtual void Deinitialize() override;

    FOnAlpenRouteLoaded OnRouteLoaded;
    FOnAlpenRiderPoseUpdated OnRiderPoseUpdated;
    FOnAlpenWeatherUpdated OnWeatherUpdated;
    FOnAlpenRiderProfileUpdated OnRiderProfileUpdated;
    FOnAlpenCyclistAction OnCyclistAction;

    const FAlpenRideRouteData& GetActiveRoute() const { return ActiveRoute; }
    const FAlpenRideRiderPose& GetLatestPose() const { return LatestPose; }
    const FAlpenRideWeatherState& GetLatestWeather() const { return LatestWeather; }
    const FAlpenRideRiderProfile& GetLatestProfile() const { return LatestProfile; }
    bool HasActiveRoute() const { return ActiveRoute.Stations.Num() >= 2; }
    void SendLoadProgress(
        const FString& RouteId,
        float TerrainPct,
        float BuildingsPct,
        float WaterPct,
        int32 TreesPlaced,
        int32 TreesPending,
        bool bForestFetching,
        bool bReady);

private:
    void ConnectWebSocket();
    void ScheduleReconnect();
    void HandleMessage(const FString& JsonText);
    void FetchRouteByIdHttp(const FString& RouteId);
    void SendUe5Status();

    TSharedPtr<IWebSocket> Socket;
    FTimerHandle ReconnectTimerHandle;
    FTimerHandle StatusTimerHandle;

    FAlpenRideRouteData ActiveRoute;
    FAlpenRideRiderPose LatestPose;
    FAlpenRideWeatherState LatestWeather;
    FAlpenRideRiderProfile LatestProfile;
    int32 LastViewportWidth = 0;
    int32 LastViewportHeight = 0;
    uint64 RouteFetchGeneration = 0;
    FString InFlightRouteId;
};
