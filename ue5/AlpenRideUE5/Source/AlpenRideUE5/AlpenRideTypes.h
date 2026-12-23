#pragma once

#include "CoreMinimal.h"
#include "AlpenRideTypes.generated.h"

USTRUCT(BlueprintType)
struct FAlpenRideStation
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly) double DistanceM = 0.0;
    UPROPERTY(BlueprintReadOnly) double Latitude = 46.5284;
    UPROPERTY(BlueprintReadOnly) double Longitude = 8.6092;
    UPROPERTY(BlueprintReadOnly) double ElevationM = 1175.0;
    UPROPERTY(BlueprintReadOnly) float HeadingRad = 0.0f;
    UPROPERTY(BlueprintReadOnly) float RoadWidthM = 6.5f;
    UPROPERTY(BlueprintReadOnly) FString Surface = TEXT("asphalt");
    UPROPERTY(BlueprintReadOnly) FString Structure = TEXT("normal");
    UPROPERTY(BlueprintReadOnly) FString RoadClass = TEXT("secondary");
    UPROPERTY(BlueprintReadOnly) int32 Lanes = 2;
    // swisstopo GIS landcover bitmask left/right of road (Forest=1, Water=2, Building/Urban=4, RockScree=8)
    UPROPERTY(BlueprintReadOnly) uint8 LandcoverLeft = 0;
    UPROPERTY(BlueprintReadOnly) uint8 LandcoverRight = 0;
};

USTRUCT(BlueprintType)
struct FAlpenRideRouteData
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly) FString RouteId;
    UPROPERTY(BlueprintReadOnly) FString Name;
    UPROPERTY(BlueprintReadOnly) bool bIsSwiss = true;
    UPROPERTY(BlueprintReadOnly) double TotalDistanceM = 0.0;
    UPROPERTY(BlueprintReadOnly) double OriginLat = 46.5284;
    UPROPERTY(BlueprintReadOnly) double OriginLon = 8.6092;
    UPROPERTY(BlueprintReadOnly) double OriginElevationM = 1175.0;
    UPROPERTY(BlueprintReadOnly) TArray<FAlpenRideStation> Stations;
};

USTRUCT(BlueprintType)
struct FAlpenRideRiderPose
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly) double Latitude = 46.5284;
    UPROPERTY(BlueprintReadOnly) double Longitude = 8.6092;
    UPROPERTY(BlueprintReadOnly) double ElevationM = 1175.0;
    UPROPERTY(BlueprintReadOnly) double DistanceM = 0.0;
    UPROPERTY(BlueprintReadOnly) float HeadingRad = 0.0f;
    UPROPERTY(BlueprintReadOnly) float Grade = 0.0f;
    UPROPERTY(BlueprintReadOnly) float SpeedMs = 0.0f;
    UPROPERTY(BlueprintReadOnly) float PowerW = 240.0f;
    UPROPERTY(BlueprintReadOnly) float CadenceRpm = 85.0f;
    UPROPERTY(BlueprintReadOnly) int32 HeartRateBpm = -1;
    UPROPERTY(BlueprintReadOnly) FString GearLabel = TEXT("50x17");
    UPROPERTY(BlueprintReadOnly) bool bErgActive = false;
    UPROPERTY(BlueprintReadOnly) float AvgPowerW = -1.0f;
    UPROPERTY(BlueprintReadOnly) float AvgCadenceRpm = -1.0f;
    UPROPERTY(BlueprintReadOnly) float AvgSpeedKmh = -1.0f;
    UPROPERTY(BlueprintReadOnly) int32 TotalElapsedSec = 0;
    UPROPERTY(BlueprintReadOnly) float LeanAngleRad = 0.0f;
    UPROPERTY(BlueprintReadOnly) FString Posture = TEXT("hoods");
    UPROPERTY(BlueprintReadOnly) FString CameraMode = TEXT("cockpit");
    UPROPERTY(BlueprintReadOnly) bool bShowCockpit = false;
    UPROPERTY(BlueprintReadOnly) FString Surface = TEXT("asphalt");
    UPROPERTY(BlueprintReadOnly) FString Structure = TEXT("normal");
    // Structured workout telemetry & 3D road arch projection
    UPROPERTY(BlueprintReadOnly) bool bWorkoutActive = false;
    UPROPERTY(BlueprintReadOnly) float WorkoutTargetW = 0.0f;
    UPROPERTY(BlueprintReadOnly) int32 WorkoutBlockRemainingSec = 0;
    UPROPERTY(BlueprintReadOnly) int32 WorkoutTotalRemainingSec = 0;
    UPROPERTY(BlueprintReadOnly) int32 WorkoutNextZone = 0;
    UPROPERTY(BlueprintReadOnly) double WorkoutArchDistM = -1.0;
    // World visibility config & PR Phantom Ghost state
    UPROPERTY(BlueprintReadOnly) bool bShowTraffic = true;
    UPROPERTY(BlueprintReadOnly) bool bShowOtherRiders = true;
    UPROPERTY(BlueprintReadOnly) bool bShowPrGhost = false;
    UPROPERTY(BlueprintReadOnly) bool bShowCows = true;
    UPROPERTY(BlueprintReadOnly) double PrGhostDistM = -1.0;
    UPROPERTY(BlueprintReadOnly) float PrGhostSpeedMs = 0.0f;
};

USTRUCT(BlueprintType)
struct FAlpenRideWeatherState
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly) FString Preset = TEXT("alpine_morning");
    UPROPERTY(BlueprintReadOnly) float TimeOfDayHours = 9.0f;
    UPROPERTY(BlueprintReadOnly) float CloudCover = 0.25f;
    UPROPERTY(BlueprintReadOnly) float FogDensity = 0.08f;
    UPROPERTY(BlueprintReadOnly) float FogTopElevationM = 1100.0f;
    UPROPERTY(BlueprintReadOnly) float PrecipitationMmH = 0.0f;
    UPROPERTY(BlueprintReadOnly) float FreezingLevelM = 2800.0f;
    UPROPERTY(BlueprintReadOnly) float WindSpeedMs = 2.0f;
    UPROPERTY(BlueprintReadOnly) float WindFromDeg = 220.0f;
    UPROPERTY(BlueprintReadOnly) float Wetness = 0.0f;
    UPROPERTY(BlueprintReadOnly) float TemperatureC = 15.0f;
    UPROPERTY(BlueprintReadOnly) float HumidityPct = 55.0f;
    UPROPERTY(BlueprintReadOnly) float SnowDepthM = 0.0f;
    UPROPERTY(BlueprintReadOnly) float SnowfallCmH = 0.0f;
    UPROPERTY(BlueprintReadOnly) float SnowAgeHours = 12.0f;
    UPROPERTY(BlueprintReadOnly) float LakeIceFraction = 0.0f;
    UPROPERTY(BlueprintReadOnly) FString RoadClearState = TEXT("dry");
    UPROPERTY(BlueprintReadOnly) float WindGustsMs = 3.0f;
    UPROPERTY(BlueprintReadOnly) float CapeJkg = 0.0f;
    UPROPERTY(BlueprintReadOnly) float VisibilityM = 24000.0f;
    UPROPERTY(BlueprintReadOnly) float ShortwaveWm2 = 450.0f;
    UPROPERTY(BlueprintReadOnly) float SoilMoisture = 0.25f;
    UPROPERTY(BlueprintReadOnly) FString SeasonPhase = TEXT("summer");
    UPROPERTY(BlueprintReadOnly) float RainbowIntensity = 0.0f;
    UPROPERTY(BlueprintReadOnly) float LightningRate = 0.0f;
};

USTRUCT(BlueprintType)
struct FAlpenRideRiderProfile
{
    GENERATED_BODY()

    UPROPERTY(BlueprintReadOnly) float WeightKg = 75.0f;
    UPROPERTY(BlueprintReadOnly) float HeightCm = 178.0f;
    UPROPERTY(BlueprintReadOnly) float BikeWeightKg = 8.2f;
    UPROPERTY(BlueprintReadOnly) float FtpW = 260.0f;
    UPROPERTY(BlueprintReadOnly) FString Sex = TEXT("male");

    // Phase 4: Swiss Rider Studio & Bike Garage live customization
    UPROPERTY(BlueprintReadOnly) bool bHasCustomAppearance = false;
    UPROPERTY(BlueprintReadOnly) FLinearColor JerseyColor = FLinearColor(0.84f, 0.05f, 0.08f);
    UPROPERTY(BlueprintReadOnly) FLinearColor FrameColor = FLinearColor(0.84f, 0.05f, 0.08f);
    UPROPERTY(BlueprintReadOnly) FLinearColor HelmetColor = FLinearColor(0.94f, 0.95f, 0.96f);
    UPROPERTY(BlueprintReadOnly) FLinearColor SkinColor = FLinearColor(0.76f, 0.54f, 0.42f);
    UPROPERTY(BlueprintReadOnly) FLinearColor HairColor = FLinearColor(0.11f, 0.075f, 0.050f);
    UPROPERTY(BlueprintReadOnly) bool bShowSwissCross = true;
    UPROPERTY(BlueprintReadOnly) FString HairStyle = TEXT("auto");
    UPROPERTY(BlueprintReadOnly) FString EyewearTint = TEXT("auto");
    UPROPERTY(BlueprintReadOnly) FString BikeArchetype = TEXT("aero_road");
    UPROPERTY(BlueprintReadOnly) FString WheelDepthMm = TEXT("auto");
    UPROPERTY(BlueprintReadOnly) FString TireSidewall = TEXT("auto");
    UPROPERTY(BlueprintReadOnly) FString WeatherKitMode = TEXT("auto");
};

inline bool AlpenRideIsWinterPreset(const FString& Preset)
{
    return Preset == TEXT("high_pass_snow")
        || Preset == TEXT("winter_bluebird")
        || Preset == TEXT("winter_blizzard")
        || Preset == TEXT("march_thaw")
        || Preset == TEXT("winter_alpenglow");
}

inline float AlpenRideDefaultWinterSnowDepthM(const FString& Preset)
{
    if (Preset == TEXT("winter_bluebird")) return 1.10f;
    if (Preset == TEXT("winter_blizzard")) return 1.35f;
    if (Preset == TEXT("march_thaw")) return 0.38f;
    if (Preset == TEXT("winter_alpenglow")) return 0.95f;
    return 0.85f;
}
