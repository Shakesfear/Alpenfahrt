#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideWeatherController.generated.h"

class ADirectionalLight;
class ASkyLight;
class ASkyAtmosphere;
class AExponentialHeightFog;
class APostProcessVolume;

/**
 * Live-drives UE5 DirectionalLight (Swiss latitude solar arc + Golden Hour + Alpine Night),
 * SkyLight bounce, ExponentialHeightFog (altitude-tracking Swiss valley Hochnebel / Snow / Storm),
 * and PostProcessVolume exposure from AlpenRide's WeatherState WebSocket broadcasts.
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideWeatherController : public AActor
{
    GENERATED_BODY()

public:
    AAlpenRideWeatherController();

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Atmosphere")
    TObjectPtr<ADirectionalLight> SunLight;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Atmosphere")
    TObjectPtr<ASkyLight> SkyLight;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Atmosphere")
    TObjectPtr<ASkyAtmosphere> SkyAtmosphere;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Atmosphere")
    TObjectPtr<AExponentialHeightFog> HeightFog;

    UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "AlpenRide|Atmosphere")
    TObjectPtr<APostProcessVolume> PostProcessVolume;

    void ApplyCurrentWeather();

protected:
    virtual void BeginPlay() override;

private:
    void ApplyWeather(const FAlpenRideWeatherState& Weather);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);

    FAlpenRideWeatherState CachedWeather;
    double LastFogAnchorZ = -1e9;
};
