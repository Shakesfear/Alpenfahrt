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
class UInstancedStaticMeshComponent;
class UStaticMeshComponent;
class UMaterialParameterCollection;
class UMaterialInstanceDynamic;
class UTexture2D;
class ACesium3DTileset;

/**
 * Live-drives UE5 DirectionalLight (Swiss latitude solar arc + Golden Hour + Alpine Night),
 * SkyLight bounce, ExponentialHeightFog (altitude-tracking Swiss valley Hochnebel / Snow / Storm),
 * PostProcessVolume exposure, MPC_AlpenWeather altitude snowline, 3D Alpine Starfield + Moon,
 * and 3D falling Snowflakes / Rain streaks from AlpenRide's WeatherState WebSocket broadcasts.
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

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NightSky")
    TObjectPtr<UInstancedStaticMeshComponent> StarfieldISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NightSky")
    TObjectPtr<UStaticMeshComponent> MoonMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NightSky")
    TObjectPtr<UStaticMeshComponent> NightSkyDome;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Weather")
    TObjectPtr<UInstancedStaticMeshComponent> PrecipISM;

    // Phase 3 wind-driven ground spindrift (Schneefegen) & rider cold-air breath vapor
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Weather")
    TObjectPtr<UInstancedStaticMeshComponent> SpindriftISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Weather")
    TObjectPtr<UInstancedStaticMeshComponent> BreathISM;

    // Snow Ultra Improvement #6: Wind-shedding snow puffs shaking off heavy spruce boughs in winter gusts!
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|Weather")
    TObjectPtr<UInstancedStaticMeshComponent> TreeShedISM;

    // Phase 0 Non-Winter: 3D jagged Alpine lightning bolt & physically oriented dual rainbow arc
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UStaticMeshComponent> LightningBoltMesh;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UStaticMeshComponent> RainbowArcMesh;

    // Phase 1 Non-Winter: seasonal drifting particles (autumn leaves, spring blossom petals, sunlit golden pollen)
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> SeasonalParticleISM;

    // Phase 4 Non-Winter: Hochnebel valley cloud-sea wisps, Foehn lenticular cloud lenses & summer-night meadow fireflies
    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> FogDeckISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> LenticularISM;

    UPROPERTY(VisibleAnywhere, BlueprintReadOnly, Category = "AlpenRide|NonWinter")
    TObjectPtr<UInstancedStaticMeshComponent> FireflyISM;

    void ApplyCurrentWeather();
    void InitGwrStreaming(ACesium3DTileset* BuildingsTileset);

protected:
    virtual void BeginPlay() override;
    virtual void Tick(float DeltaTime) override;

private:
    void BuildStarfieldAndPrecip();
    void UpdateWeatherMPC();
    void UpdateGwrMapMPC(bool bForce = false);
    void MaybeFetchGwrTile(double Lat, double Lon);
    void ComputeAlpineSolarAngles(float LocalHour, bool bUseLiveDate, float& OutElevDeg, float& OutAzimDeg) const;
    void ApplyWeather(const FAlpenRideWeatherState& Weather);
    void HandleRouteLoaded(const FAlpenRideRouteData& Route);
    void HandlePoseUpdated(const FAlpenRideRiderPose& Pose);

    UPROPERTY()
    TObjectPtr<UMaterialParameterCollection> WeatherMPC;

    UPROPERTY()
    TObjectPtr<UMaterialInstanceDynamic> PrecipMatDyn;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> SnowflakeMat;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> RainStreakMat;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> AutumnLeafMat;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> SpringPetalMat;

    UPROPERTY()
    TObjectPtr<UMaterialInterface> SunlitPollenMat;

    UPROPERTY()
    TObjectPtr<UTexture2D> GwrRuntimeTex;

    UPROPERTY()
    TObjectPtr<UMaterialInstanceDynamic> GwrBuildingsMID;

    UPROPERTY()
    TObjectPtr<class UAlpenRideBuildingLifecycleReceiver> BuildingLifecycleReceiver;

    bool bHasGwrTile = false;
    bool bGwrFetchInFlight = false;
    double LastGwrFetchLat = 999.0;
    double LastGwrFetchLon = 999.0;
    double GwrMinLat = 47.185;
    double GwrMaxLat = 47.198;
    double GwrMinLon = 8.874;
    double GwrMaxLon = 8.918;
    double GwrRefEleM = 424.0;
    uint32 GwrRequestGen = 0;

    bool bHasSkyDome = false;
    int32 PendingSkyRecaptureFrames = 0;

    FAlpenRideWeatherState CachedWeather;
    double RouteOriginLat = 46.5284;
    double RouteOriginLon = 8.6092;
    double RouteOriginElevationM = 1175.0;
    double RiderElevationM = 1175.0;
    double LastFogAnchorZ = -1e9;
    double LastGwrOriginLat = 999.0;
    double LastGwrOriginLon = 999.0;
    double LastGwrOriginEle = -99999.0;
    double LastRoadZCm = 0.0;
    bool bNightStarsVisible = false;
    bool bPrecipActive = false;
    bool bPrecipIsSnow = true;
    bool bBuiltSkyEffects = false;

    TArray<FVector> PrecipRelOffsets;
    TArray<float> PrecipSpeeds;
    TArray<float> PrecipPhases;
    TArray<FVector> SpindriftOffsets;
    TArray<float> SpindriftPhases;
    TArray<FVector> TreeShedOffsets;
    TArray<float> TreeShedPhases;
    float PrecipTimeSec = 0.0f;
    float BreathTimeSec = 0.0f;
    float RiderPowerW = 0.0f;
    float RiderSpeedMs = 0.0f;
    float CurrentSnowDepthM = 0.0f;
    bool bWinterFxActive = false;
    bool bTreeShedActive = false;

    // Non-winter lightning & rainbow runtime state
    bool bLightningActive = false;
    bool bRainbowVisible = false;
    float LightningCooldownSec = 1.6f;
    float LightningAgeSec = 99.0f;
    float LightningFlashStrength = 0.0f;
    float BaseSunLux = 12.0f;
    float BaseSkyIntensity = 1.2f;
    uint32 LightningSeed = 1337u;
    bool bRainbowYawLocked = false;
    float LockedRainbowYawDeg = 0.0f;

    // Phase 1 seasonal drifting particle pool (mode: 0=off, 1=spring petals, 2=autumn leaves, 3=golden pollen)
    uint8 SeasonalParticleMode = 0;
    TArray<FVector> SeasonalOffsets;
    TArray<float> SeasonalPhases;
    float SeasonalTimeSec = 0.0f;

    // Phase 4 atmospheric sky & night-meadow state
    bool bFogDeckActive = false;
    bool bFogDeckIsMorningMist = false;
    bool bLenticularActive = false;
    bool bFirefliesActive = false;
    TArray<FVector> FogDeckOffsets;
    TArray<float> FogDeckScales;
    TArray<FVector> LenticularOffsets;
    TArray<FVector> LenticularScales;
    TArray<FVector> FireflyOffsets;
    TArray<float> FireflyPhases;
    float SkyFxTimeSec = 0.0f;
};
