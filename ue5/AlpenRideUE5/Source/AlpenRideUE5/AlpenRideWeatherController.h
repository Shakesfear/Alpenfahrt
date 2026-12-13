#pragma once

#include "CoreMinimal.h"
#include "GameFramework/Actor.h"
#include "AlpenRideTypes.h"
#include "AlpenRideWeatherController.generated.h"

class ADirectionalLight;
class AExponentialHeightFog;

/**
 * Live-drives UE5 DirectionalLight (Swiss latitude solar arc + Golden Hour + Alpine Night),
 * ExponentialHeightFog (Swiss valley Hochnebel), and atmosphere parameters from AlpenRide's
 * WeatherState WebSocket broadcasts.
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
    TObjectPtr<AExponentialHeightFog> HeightFog;

protected:
    virtual void BeginPlay() override;

private:
    void ApplyWeather(const FAlpenRideWeatherState& Weather);
};
