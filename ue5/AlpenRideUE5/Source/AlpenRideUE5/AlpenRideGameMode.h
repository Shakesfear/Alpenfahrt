#pragma once

#include "CoreMinimal.h"
#include "GameFramework/GameModeBase.h"
#include "AlpenRideGameMode.generated.h"

/**
 * Dynamically spawns the complete UE 5.9 Hardware Ray-Traced Lumen Swiss Alpine world
 * (DirectionalLight, SkyAtmosphere, Real-Time SkyLight, VolumetricCloud, Volumetric HeightFog,
 * Unbound Lumen PostProcessVolume, Road/Terrain Builder, and Weather Controller) at BeginPlay
 * so standalone AlpenRideUE5.exe boots immediately without requiring cooked Editor maps!
 */
UCLASS()
class ALPENRIDEUE5_API AAlpenRideGameMode : public AGameModeBase
{
    GENERATED_BODY()

public:
    AAlpenRideGameMode();

protected:
    virtual void StartPlay() override;
    virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;
};
