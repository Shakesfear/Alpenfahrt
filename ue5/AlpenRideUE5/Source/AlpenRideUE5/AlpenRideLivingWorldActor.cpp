#include "AlpenRideLivingWorldActor.h"
#include "AlpenRideBridgeSubsystem.h"
#include "AlpenRideRoadBuilderActor.h"
#include "AlpenRideCyclistComponent.h"
#include "AlpenRideCameraPawn.h"
#include "AlpenRideMathHelpers.h"
#include "Cesium3DTileset.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Components/SpotLightComponent.h"
#include "Engine/StaticMesh.h"
#include "Engine/GameInstance.h"
#include "Engine/World.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"
#include "EngineUtils.h"

AAlpenRideLivingWorldActor::AAlpenRideLivingWorldActor()
{
    PrimaryActorTick.bCanEverTick = true;

    USceneComponent* Root = CreateDefaultSubobject<USceneComponent>(TEXT("LivingWorldRoot"));
    SetRootComponent(Root);

    auto MakeTrafficISM = [&](const TCHAR* Name, bool bShadow) -> UInstancedStaticMeshComponent*
    {
        UInstancedStaticMeshComponent* C = CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        C->SetupAttachment(Root);
        C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        C->SetCastShadow(bShadow);
        C->bAffectDistanceFieldLighting = false;
        C->bDisallowNanite = true;
        C->SetCullDistances(0, 120000); // Visible out to 1.2 km!
        return C;
    };

    CarBodySilverISM = MakeTrafficISM(TEXT("TrafficSilverCars"), true);
    CarBodyDarkISM = MakeTrafficISM(TEXT("TrafficDarkCars"), true);
    CarBodyBlueISM = MakeTrafficISM(TEXT("TrafficBlueCars"), true);
    CarBodyWhiteISM = MakeTrafficISM(TEXT("TrafficWhiteVans"), true);
    PostBusYellowISM = MakeTrafficISM(TEXT("TrafficSwissPostBus"), true);
    SnowplowISM = MakeTrafficISM(TEXT("TrafficSwissSnowplow"), true);
    TireSprayISM = MakeTrafficISM(TEXT("WinterTireSnowSpray"), false);
    if (TireSprayISM) TireSprayISM->SetCullDistances(0, 32000);
    PostBusStripeRedISM = MakeTrafficISM(TEXT("TrafficPostBusRedStripe"), false);
    VehicleCabinGlassISM = MakeTrafficISM(TEXT("TrafficCabinGlass"), false);
    VehicleWheelISM = MakeTrafficISM(TEXT("TrafficWheels"), false);
    VehicleHeadlightISM = MakeTrafficISM(TEXT("TrafficHeadlights"), false);
    VehicleTaillightISM = MakeTrafficISM(TEXT("TrafficTaillights"), false);

    auto MakeTrafficBeam = [&](const TCHAR* Name) -> USpotLightComponent*
    {
        USpotLightComponent* L = CreateDefaultSubobject<USpotLightComponent>(Name);
        L->SetupAttachment(Root);
        L->SetLightColor(FLinearColor(1.0f, 0.96f, 0.86f));
        L->SetAttenuationRadius(12000.0f);
        L->SetOuterConeAngle(42.0f);
        L->SetInnerConeAngle(16.0f);
        L->bUseInverseSquaredFalloff = false;
        L->SetVolumetricScatteringIntensity(0.45f);
        L->SetCastShadows(false);
        L->SetIntensity(0.0f);
        return L;
    };
    TrafficHeadlightA = MakeTrafficBeam(TEXT("TrafficHeadlightBeamA"));
    TrafficHeadlightB = MakeTrafficBeam(TEXT("TrafficHeadlightBeamB"));

    auto MakeWildlifeISM = [&](const TCHAR* Name, bool bShadow, int32 EndCullCm) -> UInstancedStaticMeshComponent*
    {
        UInstancedStaticMeshComponent* C = CreateDefaultSubobject<UInstancedStaticMeshComponent>(Name);
        C->SetupAttachment(Root);
        C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        C->SetCastShadow(bShadow);
        C->bAffectDistanceFieldLighting = false;
        C->bDisallowNanite = true;
        C->SetCullDistances(0, EndCullCm);
        return C;
    };
    BirdBodyISM = MakeWildlifeISM(TEXT("AlpineBirdBody"), false, 60000);
    BirdWingLISM = MakeWildlifeISM(TEXT("AlpineBirdWingL"), false, 60000);
    BirdWingRISM = MakeWildlifeISM(TEXT("AlpineBirdWingR"), false, 60000);

    CowBraunStandISM   = MakeWildlifeISM(TEXT("SwissCowBraunStand"), true, 42000);
    CowBraunGrazeISM   = MakeWildlifeISM(TEXT("SwissCowBraunGraze"), true, 42000);
    CowBraunRestISM    = MakeWildlifeISM(TEXT("SwissCowBraunRest"),  true, 42000);
    CowFleckStandISM   = MakeWildlifeISM(TEXT("SwissCowFleckStand"), true, 42000);
    CowFleckGrazeISM   = MakeWildlifeISM(TEXT("SwissCowFleckGraze"), true, 42000);
    CowFleckRestISM    = MakeWildlifeISM(TEXT("SwissCowFleckRest"),  true, 42000);
    CowHolstStandISM   = MakeWildlifeISM(TEXT("SwissCowHolstStand"), true, 42000);
    CowHolstGrazeISM   = MakeWildlifeISM(TEXT("SwissCowHolstGraze"), true, 42000);
    CowHolstRestISM    = MakeWildlifeISM(TEXT("SwissCowHolstRest"),  true, 42000);
    SheepWhiteStandISM = MakeWildlifeISM(TEXT("AlpineSheepWhiteStand"), true, 36000);
    SheepWhiteGrazeISM = MakeWildlifeISM(TEXT("AlpineSheepWhiteGraze"), true, 36000);
    SheepBlackStandISM = MakeWildlifeISM(TEXT("AlpineSheepBlackStand"), true, 36000);
    SheepBlackGrazeISM = MakeWildlifeISM(TEXT("AlpineSheepBlackGraze"), true, 36000);
    HayBalesISM        = MakeWildlifeISM(TEXT("SwissHayBales"), true, 48000);
    VineyardRowsISM    = MakeWildlifeISM(TEXT("SwissVineyardRows"), true, 58000);
    SailboatsISM       = MakeWildlifeISM(TEXT("SwissLakeSailboats"), true, 260000);
    LakeSteamersISM    = MakeWildlifeISM(TEXT("SwissLakeSteamers"), true, 360000);
    MaiensassBarnsISM  = MakeWildlifeISM(TEXT("SwissMaiensassBarns"), true, 95000);
    ParaglidersRedISM  = MakeWildlifeISM(TEXT("AlpineParaglidersRed"), false, 240000);
    ParaglidersBlueISM = MakeWildlifeISM(TEXT("AlpineParaglidersBlue"), false, 240000);
    ButterflyISM       = MakeWildlifeISM(TEXT("SwissMeadowButterflies"), false, 12000);

    // 3D Biomechanical IK AI Pacing Cyclist & Swiss Club Peloton
    PacerCyclistComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("PacerCyclistComp"));
    PacerCyclistComp->CreateSubobjects(this, Root, TEXT("PacerCyclist"));

    PelotonRiderAComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("PelotonRiderAComp"));
    PelotonRiderAComp->CreateSubobjects(this, Root, TEXT("PelotonRiderA"));

    PelotonRiderBComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("PelotonRiderBComp"));
    PelotonRiderBComp->CreateSubobjects(this, Root, TEXT("PelotonRiderB"));

    // 3D Electric-Cyan PR Phantom Ghost Cyclist (fastest route pace, hidden in workouts)
    GhostCyclistComp = CreateDefaultSubobject<UAlpenRideCyclistComponent>(TEXT("GhostCyclistComp"));
    GhostCyclistComp->CreateSubobjects(this, Root, TEXT("GhostCyclist"));

    GhostBeaconMesh = CreateDefaultSubobject<UStaticMeshComponent>(TEXT("GhostBeaconMesh"));
    GhostBeaconMesh->SetupAttachment(Root);
    GhostBeaconMesh->SetUsingAbsoluteLocation(true);
    GhostBeaconMesh->SetUsingAbsoluteRotation(true);
    GhostBeaconMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    GhostBeaconMesh->SetCastShadow(false);
    GhostBeaconMesh->bAffectDistanceFieldLighting = false;
    GhostBeaconMesh->SetVisibility(false);

    // Glowing 3D Overhead Workout Section Arch (projects on the road ahead during final 15s of an interval)
    WorkoutArchRoot = CreateDefaultSubobject<USceneComponent>(TEXT("WorkoutArchRoot"));
    WorkoutArchRoot->SetupAttachment(Root);
    WorkoutArchRoot->SetVisibility(false, true);

    auto MakeArchPart = [&](const TCHAR* Name) -> UStaticMeshComponent*
    {
        UStaticMeshComponent* M = CreateDefaultSubobject<UStaticMeshComponent>(Name);
        M->SetupAttachment(WorkoutArchRoot);
        M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        M->SetCastShadow(false);
        M->bAffectDistanceFieldLighting = false;
        return M;
    };
    WorkoutArchLeftPillar = MakeArchPart(TEXT("WorkoutArchLeftPillar"));
    WorkoutArchRightPillar = MakeArchPart(TEXT("WorkoutArchRightPillar"));
    WorkoutArchTopBeam = MakeArchPart(TEXT("WorkoutArchTopBeam"));
}

FLinearColor AAlpenRideLivingWorldActor::GetZoneLinearColor(int32 Zone)
{
    switch (Zone)
    {
    case 1: return FLinearColor(0.55f, 0.62f, 0.72f); // Z1 Recovery (Cool Slate)
    case 2: return FLinearColor(0.12f, 0.68f, 0.98f); // Z2 Endurance (Alpine Sky Blue)
    case 3: return FLinearColor(0.18f, 0.85f, 0.45f); // Z3 Tempo (Emerald)
    case 4: return FLinearColor(0.98f, 0.78f, 0.08f); // Z4 Threshold (Swiss Gold)
    case 5: return FLinearColor(0.98f, 0.44f, 0.08f); // Z5 VO2max (Burnt Orange)
    case 6: return FLinearColor(0.96f, 0.16f, 0.28f); // Z6 Anaerobic (Crimson)
    default: return FLinearColor(0.70f, 0.28f, 0.98f); // Z7 Neuromuscular (Violet)
    }
}

UMaterialInstanceDynamic* AAlpenRideLivingWorldActor::MakeColorMat(const FLinearColor& Color)
{
    UMaterialInterface* Base = LoadObject<UMaterialInterface>(
        nullptr, TEXT("/Engine/BasicShapes/BasicShapeMaterial.BasicShapeMaterial"));
    if (!Base) return nullptr;
    UMaterialInstanceDynamic* Dyn = UMaterialInstanceDynamic::Create(Base, this);
    if (Dyn)
    {
        Dyn->SetVectorParameterValue(TEXT("Color"), Color);
    }
    return Dyn;
}

void AAlpenRideLivingWorldActor::BuildAssetsAndPacerMesh()
{
    if (bAssetsBuilt) return;
    bAssetsBuilt = true;

    // Load sculpted Swiss fleet meshes directly (note: Blender GLBs under /Game/AlpenRide/Meshes/FleetAndProps/
    // imported as multi-part StaticMeshes and need joining before replacing SM_Swiss*).
    UStaticMesh* SedanMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissSedan.SM_SwissSedan"));
    UStaticMesh* VanMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissVan.SM_SwissVan"));
    UStaticMesh* PostBusMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissPostBus.SM_SwissPostBus"));

    if (SedanMesh && VanMesh && PostBusMesh)
    {
        bUsingSculptedVehicles = true;
        UMaterialInterface* PaintDark = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehPaintAnthracite.M_VehPaintAnthracite"));
        UMaterialInterface* PaintBlue = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehPaintAlpineBlue.M_VehPaintAlpineBlue"));
        CarBodySilverISM->SetStaticMesh(SedanMesh);
        CarBodyDarkISM->SetStaticMesh(SedanMesh);
        if (PaintDark) CarBodyDarkISM->SetMaterial(0, PaintDark);
        if (CarBodyBlueISM)
        {
            CarBodyBlueISM->SetStaticMesh(SedanMesh);
            if (PaintBlue) CarBodyBlueISM->SetMaterial(0, PaintBlue);
        }
        CarBodyWhiteISM->SetStaticMesh(VanMesh);
        PostBusYellowISM->SetStaticMesh(PostBusMesh);
    }
    else
    {
        const TCHAR* CubePath = TEXT("/Engine/BasicShapes/Cube.Cube");
        const TCHAR* CylPath = TEXT("/Engine/BasicShapes/Cylinder.Cylinder");
        UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, CubePath);
        UStaticMesh* Cyl = LoadObject<UStaticMesh>(nullptr, CylPath);

        UMaterialInterface* MatSilver = MakeColorMat(FLinearColor(0.56f, 0.59f, 0.62f));
        UMaterialInterface* MatDark = MakeColorMat(FLinearColor(0.08f, 0.10f, 0.14f));
        UMaterialInterface* MatWhite = MakeColorMat(FLinearColor(0.84f, 0.85f, 0.86f));
        UMaterialInterface* MatPostYellow = MakeColorMat(FLinearColor(0.96f, 0.72f, 0.02f));
        UMaterialInterface* MatPostRed = MakeColorMat(FLinearColor(0.82f, 0.06f, 0.08f));
        UMaterialInterface* MatGlass = MakeColorMat(FLinearColor(0.04f, 0.06f, 0.09f));
        UMaterialInterface* MatTire = MakeColorMat(FLinearColor(0.025f, 0.025f, 0.028f));
        UMaterialInterface* MatHeadlight = LoadObject<UMaterialInterface>(
            nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissTunnelLight.M_SwissTunnelLight"));
        if (!MatHeadlight) MatHeadlight = MakeColorMat(FLinearColor(1.0f, 0.96f, 0.85f));
        UMaterialInterface* MatTaillight = MakeColorMat(FLinearColor(0.92f, 0.04f, 0.03f));

        auto SetupISM = [](UInstancedStaticMeshComponent* Comp, UStaticMesh* Mesh, UMaterialInterface* Mat)
        {
            if (Comp && Mesh)
            {
                Comp->SetStaticMesh(Mesh);
                if (Mat) Comp->SetMaterial(0, Mat);
            }
        };

        SetupISM(CarBodySilverISM, Cube, MatSilver);
        SetupISM(CarBodyDarkISM, Cube, MatDark);
        SetupISM(CarBodyWhiteISM, Cube, MatWhite);
        SetupISM(PostBusYellowISM, Cube, MatPostYellow);
        SetupISM(PostBusStripeRedISM, Cube, MatPostRed);
        SetupISM(VehicleCabinGlassISM, Cube, MatGlass);
        SetupISM(VehicleWheelISM, Cyl, MatTire);
        SetupISM(VehicleHeadlightISM, Cube, MatHeadlight);
        SetupISM(VehicleTaillightISM, Cube, MatTaillight);
    }

    if (SnowplowISM)
    {
        if (UStaticMesh* PlowMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissSnowplow.SM_SwissSnowplow")))
        {
            SnowplowISM->SetStaticMesh(PlowMesh);
        }
    }
    if (TireSprayISM)
    {
        if (UStaticMesh* Quad = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_PrecipQuad.SM_PrecipQuad")))
        {
            TireSprayISM->SetStaticMesh(Quad);
        }
        if (UMaterialInterface* SprayMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_TireSnowSpray.M_TireSnowSpray")))
        {
            TireSprayISM->SetMaterial(0, SprayMat);
        }
    }

    // Initialize sculpted 3D Alpine Pace-Partner Cyclist (lean 176cm / 68kg climber in Canton Zürich Blue!)
    if (PacerCyclistComp)
    {
        FAlpenRideRiderProfile PacerProfile;
        PacerProfile.HeightCm = 176.0f;
        PacerProfile.WeightKg = 68.0f;
        PacerProfile.FtpW = 285.0f;
        PacerProfile.Sex = TEXT("male");
        PacerProfile.bHasCustomAppearance = true;
        PacerProfile.JerseyColor = FLinearColor(0.05f, 0.28f, 0.78f);
        PacerProfile.FrameColor = FLinearColor(0.08f, 0.36f, 0.85f);
        PacerProfile.HelmetColor = FLinearColor(0.94f, 0.95f, 0.96f);
        PacerProfile.SkinColor = FLinearColor(0.80f, 0.59f, 0.46f);
        PacerProfile.HairColor = FLinearColor(0.24f, 0.14f, 0.08f);
        PacerProfile.bShowSwissCross = false;
        PacerProfile.BikeArchetype = TEXT("alpine_climber");
        PacerCyclistComp->SetRiderProfile(PacerProfile);
        PacerCyclistComp->InitializeVisuals(
            PacerProfile.JerseyColor,
            PacerProfile.FrameColor,
            false);
        PacerCyclistComp->SetRiderProfile(PacerProfile);
        PacerCyclistComp->SetCyclistVisible(false);
    }

    // Swiss Cycling Club Peloton: Graubünden Emerald/Gold male rouleur & Valais White/Crimson female gravel rider!
    if (PelotonRiderAComp)
    {
        FAlpenRideRiderProfile ProfA;
        ProfA.HeightCm = 183.0f;
        ProfA.WeightKg = 76.0f;
        ProfA.FtpW = 305.0f;
        ProfA.Sex = TEXT("male");
        ProfA.bHasCustomAppearance = true;
        ProfA.JerseyColor = FLinearColor(0.04f, 0.44f, 0.24f);
        ProfA.FrameColor = FLinearColor(0.92f, 0.74f, 0.10f);
        ProfA.HelmetColor = FLinearColor(0.10f, 0.12f, 0.15f);
        ProfA.SkinColor = FLinearColor(0.62f, 0.42f, 0.30f);
        ProfA.HairColor = FLinearColor(0.06f, 0.05f, 0.05f);
        ProfA.bShowSwissCross = false;
        ProfA.BikeArchetype = TEXT("aero_road");
        PelotonRiderAComp->SetRiderProfile(ProfA);
        PelotonRiderAComp->InitializeVisuals(
            ProfA.JerseyColor,
            ProfA.FrameColor,
            false);
        PelotonRiderAComp->SetRiderProfile(ProfA);
        PelotonRiderAComp->SetCyclistVisible(false);
    }
    if (PelotonRiderBComp)
    {
        FAlpenRideRiderProfile ProfB;
        ProfB.HeightCm = 169.0f;
        ProfB.WeightKg = 59.0f;
        ProfB.FtpW = 245.0f;
        ProfB.Sex = TEXT("female");
        ProfB.bHasCustomAppearance = true;
        ProfB.JerseyColor = FLinearColor(0.88f, 0.89f, 0.91f);
        ProfB.FrameColor = FLinearColor(0.82f, 0.08f, 0.10f);
        ProfB.HelmetColor = FLinearColor(0.94f, 0.95f, 0.96f);
        ProfB.SkinColor = FLinearColor(0.86f, 0.66f, 0.54f);
        ProfB.HairColor = FLinearColor(0.56f, 0.38f, 0.18f);
        ProfB.HairStyle = TEXT("ponytail");
        ProfB.bShowSwissCross = true;
        ProfB.BikeArchetype = TEXT("swiss_gravel");
        PelotonRiderBComp->SetRiderProfile(ProfB);
        PelotonRiderBComp->InitializeVisuals(
            ProfB.JerseyColor,
            ProfB.FrameColor,
            true);
        PelotonRiderBComp->SetRiderProfile(ProfB);
        PelotonRiderBComp->SetCyclistVisible(false);
    }

    // Initialize Translucent Holographic Cyan Fresnel PR Phantom Ghost Cyclist (M_CyclistPrGhost!)
    if (GhostCyclistComp)
    {
        FAlpenRideRiderProfile GhostProfile;
        GhostCyclistComp->SetRiderProfile(GhostProfile);
        GhostCyclistComp->InitializeVisuals(
            FLinearColor(0.0f, 0.95f, 1.0f),
            FLinearColor(0.35f, 1.0f, 1.0f),
            false);
        GhostCyclistComp->SetGhostHologramMode(true);
        GhostCyclistComp->SetCyclistVisible(false);
    }

    if (GhostBeaconMesh)
    {
        if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
        {
            GhostBeaconMesh->SetStaticMesh(Cube);
            if (UMaterialInterface* BeaconMat = MakeColorMat(FLinearColor(0.04f, 1.0f, 1.0f)))
            {
                GhostBeaconMesh->SetMaterial(0, BeaconMat);
            }
            GhostBeaconMesh->SetWorldScale3D(FVector(0.28f, 0.28f, 0.28f));
            GhostBeaconMesh->SetVisibility(false);
        }
    }

    // Build 3D Overhead Workout Section Arch geometry (multi-part GLB swiss_cycling_arch needs joining before swap)
    if (UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube")))
    {
        UMaterialInterface* PillarMat = MakeColorMat(FLinearColor(0.08f, 0.11f, 0.16f));
        WorkoutArchBeamMat = MakeColorMat(GetZoneLinearColor(2));

        if (WorkoutArchLeftPillar)
        {
            WorkoutArchLeftPillar->SetStaticMesh(Cube);
            if (PillarMat) WorkoutArchLeftPillar->SetMaterial(0, PillarMat);
            WorkoutArchLeftPillar->SetRelativeLocation(FVector(0.0f, -340.0f, 230.0f));
            WorkoutArchLeftPillar->SetRelativeScale3D(FVector(0.28f, 0.28f, 4.6f));
        }
        if (WorkoutArchRightPillar)
        {
            WorkoutArchRightPillar->SetStaticMesh(Cube);
            if (PillarMat) WorkoutArchRightPillar->SetMaterial(0, PillarMat);
            WorkoutArchRightPillar->SetRelativeLocation(FVector(0.0f, 340.0f, 230.0f));
            WorkoutArchRightPillar->SetRelativeScale3D(FVector(0.28f, 0.28f, 4.6f));
        }
        if (WorkoutArchTopBeam)
        {
            WorkoutArchTopBeam->SetStaticMesh(Cube);
            if (WorkoutArchBeamMat) WorkoutArchTopBeam->SetMaterial(0, WorkoutArchBeamMat);
            WorkoutArchTopBeam->SetRelativeLocation(FVector(0.0f, 0.0f, 455.0f));
            WorkoutArchTopBeam->SetRelativeScale3D(FVector(0.40f, 7.2f, 0.52f));
        }
        if (WorkoutArchRoot)
        {
            WorkoutArchRoot->SetVisibility(false, true);
        }
    }

    BuildWildlifeAssets();
}

void AAlpenRideLivingWorldActor::BuildWildlifeAssets()
{
    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    UStaticMesh* Cube = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Cube.Cube"));

    UMaterialInterface* FeatherMat = MakeColorMat(FLinearColor(0.055f, 0.050f, 0.048f));
    if (BirdBodyISM && Sphere) { BirdBodyISM->SetStaticMesh(Sphere); if (FeatherMat) BirdBodyISM->SetMaterial(0, FeatherMat); }
    if (BirdWingLISM && Cube)  { BirdWingLISM->SetStaticMesh(Cube);  if (FeatherMat) BirdWingLISM->SetMaterial(0, FeatherMat); }
    if (BirdWingRISM && Cube)  { BirdWingRISM->SetStaticMesh(Cube);  if (FeatherMat) BirdWingRISM->SetMaterial(0, FeatherMat); }

    UStaticMesh* CowStand = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissCow_Standing.SM_SwissCow_Standing"));
    UStaticMesh* CowGraze = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissCow_Grazing.SM_SwissCow_Grazing"));
    UStaticMesh* CowRest  = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissCow_Resting.SM_SwissCow_Resting"));
    UStaticMesh* ShpStand = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineSheep_Standing.SM_AlpineSheep_Standing"));
    UStaticMesh* ShpGraze = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineSheep_Grazing.SM_AlpineSheep_Grazing"));

    UMaterialInterface* FleckMat      = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/Wildlife/M_CowCoat_Fleckvieh.M_CowCoat_Fleckvieh"));
    UMaterialInterface* HolstMat      = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/Wildlife/M_CowCoat_Holstein.M_CowCoat_Holstein"));
    UMaterialInterface* BlackFaceMat  = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/Wildlife/M_SheepFace_Blacknose.M_SheepFace_Blacknose"));
    UMaterialInterface* BlackLegMat   = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/Wildlife/M_SheepLeg_Blacknose.M_SheepLeg_Blacknose"));

    auto OverrideSlots = [](UInstancedStaticMeshComponent* Comp, UStaticMesh* Mesh, const TMap<FName, UMaterialInterface*>& Overrides)
    {
        if (!Comp || !Mesh) return;
        Comp->SetStaticMesh(Mesh);
        const TArray<FStaticMaterial>& Mats = Mesh->GetStaticMaterials();
        for (int32 idx = 0; idx < Mats.Num(); ++idx)
        {
            if (UMaterialInterface* const* Found = Overrides.Find(Mats[idx].MaterialSlotName))
            {
                if (*Found) Comp->SetMaterial(idx, *Found);
            }
        }
    };

    TMap<FName, UMaterialInterface*> NoOv;
    TMap<FName, UMaterialInterface*> FleckOv;
    if (FleckMat) { FleckOv.Add(TEXT("CoatPrimary"), FleckMat); FleckOv.Add(TEXT("HeadCoat"), FleckMat); }
    TMap<FName, UMaterialInterface*> HolstOv;
    if (HolstMat) { HolstOv.Add(TEXT("CoatPrimary"), HolstMat); HolstOv.Add(TEXT("HeadCoat"), HolstMat); }
    TMap<FName, UMaterialInterface*> BlackSheepOv;
    if (BlackFaceMat) BlackSheepOv.Add(TEXT("SheepFace"), BlackFaceMat);
    if (BlackLegMat)  BlackSheepOv.Add(TEXT("SheepLeg"),  BlackLegMat);

    OverrideSlots(CowBraunStandISM, CowStand, NoOv);
    OverrideSlots(CowBraunGrazeISM, CowGraze, NoOv);
    OverrideSlots(CowBraunRestISM,  CowRest,  NoOv);
    OverrideSlots(CowFleckStandISM, CowStand, FleckOv);
    OverrideSlots(CowFleckGrazeISM, CowGraze, FleckOv);
    OverrideSlots(CowFleckRestISM,  CowRest,  FleckOv);
    OverrideSlots(CowHolstStandISM, CowStand, HolstOv);
    OverrideSlots(CowHolstGrazeISM, CowGraze, HolstOv);
    OverrideSlots(CowHolstRestISM,  CowRest,  HolstOv);
    OverrideSlots(SheepWhiteStandISM, ShpStand, NoOv);
    OverrideSlots(SheepWhiteGrazeISM, ShpGraze, NoOv);
    OverrideSlots(SheepBlackStandISM, ShpStand, BlackSheepOv);
    OverrideSlots(SheepBlackGrazeISM, ShpGraze, BlackSheepOv);

    if (HayBalesISM)
    {
        if (UStaticMesh* HayMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissHayBale.SM_SwissHayBale")))
        {
            HayBalesISM->SetStaticMesh(HayMesh);
        }
    }
    if (VineyardRowsISM)
    {
        if (UStaticMesh* VineMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissVineyardRow.SM_SwissVineyardRow")))
        {
            VineyardRowsISM->SetStaticMesh(VineMesh);
        }
    }
    if (SailboatsISM)
    {
        if (UStaticMesh* SailMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissSailboat.SM_SwissSailboat")))
        {
            SailboatsISM->SetStaticMesh(SailMesh);
        }
    }
    if (LakeSteamersISM)
    {
        if (UStaticMesh* SteamMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissLakeSteamer.SM_SwissLakeSteamer")))
        {
            LakeSteamersISM->SetStaticMesh(SteamMesh);
        }
    }
    if (MaiensassBarnsISM)
    {
        if (UStaticMesh* BarnMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_SwissMaiensassBarn.SM_SwissMaiensassBarn")))
        {
            MaiensassBarnsISM->SetStaticMesh(BarnMesh);
        }
    }
    if (UStaticMesh* PgMesh = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_AlpineParaglider.SM_AlpineParaglider")))
    {
        if (ParaglidersRedISM) ParaglidersRedISM->SetStaticMesh(PgMesh);
        if (ParaglidersBlueISM)
        {
            ParaglidersBlueISM->SetStaticMesh(PgMesh);
            if (UMaterialInterface* BlueWing = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_ParagliderBlue.M_ParagliderBlue")))
            {
                const TArray<FStaticMaterial>& Mats = PgMesh->GetStaticMaterials();
                for (int32 idx = 0; idx < Mats.Num(); ++idx)
                {
                    if (Mats[idx].MaterialSlotName.ToString().Contains(TEXT("PGWingMain")))
                    {
                        ParaglidersBlueISM->SetMaterial(idx, BlueWing);
                    }
                }
            }
        }
    }
    if (ButterflyISM)
    {
        if (UStaticMesh* Quad = LoadObject<UStaticMesh>(nullptr, TEXT("/Game/AlpenRide/Meshes/SM_PrecipQuad.SM_PrecipQuad")))
        {
            ButterflyISM->SetStaticMesh(Quad);
        }
        if (UMaterialInterface* BfMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_MeadowButterfly.M_MeadowButterfly")))
        {
            ButterflyISM->SetMaterial(0, BfMat);
        }
    }

    UE_LOG(LogTemp, Log, TEXT("[AlpenWildlife] Loaded sculpted cows (stand=%d graze=%d rest=%d) & sheep (stand=%d graze=%d) with Fleckvieh/Holstein/Blacknose breeds!"),
        CowStand ? 1 : 0, CowGraze ? 1 : 0, CowRest ? 1 : 0, ShpStand ? 1 : 0, ShpGraze ? 1 : 0);
}

void AAlpenRideLivingWorldActor::ClearAllWildlifeInstances()
{
    auto ClearOne = [](UInstancedStaticMeshComponent* Comp)
    {
        if (Comp && Comp->GetInstanceCount() > 0) Comp->ClearInstances();
    };
    ClearOne(BirdBodyISM);
    ClearOne(BirdWingLISM);
    ClearOne(BirdWingRISM);
    ClearOne(CowBraunStandISM);
    ClearOne(CowBraunGrazeISM);
    ClearOne(CowBraunRestISM);
    ClearOne(CowFleckStandISM);
    ClearOne(CowFleckGrazeISM);
    ClearOne(CowFleckRestISM);
    ClearOne(CowHolstStandISM);
    ClearOne(CowHolstGrazeISM);
    ClearOne(CowHolstRestISM);
    ClearOne(SheepWhiteStandISM);
    ClearOne(SheepWhiteGrazeISM);
    ClearOne(SheepBlackStandISM);
    ClearOne(SheepBlackGrazeISM);
    ClearOne(HayBalesISM);
    ClearOne(VineyardRowsISM);
    ClearOne(SailboatsISM);
    ClearOne(LakeSteamersISM);
    ClearOne(MaiensassBarnsISM);
    ClearOne(ParaglidersRedISM);
    ClearOne(ParaglidersBlueISM);
    ClearOne(ButterflyISM);
}

void AAlpenRideLivingWorldActor::SeedBirdsAroundRider(double CenterDistM)
{
    Birds.Reset(18);
    if (RouteTotalDistanceM < 80.0) return;

    // Two soaring thermal flocks of buzzards / Alpine choughs ahead (10 birds total)
    for (int32 f = 0; f < 2; ++f)
    {
        const double AnchorD = FMath::Clamp(CenterDistM + 105.0 + f * 155.0, 20.0, FMath::Max(30.0, RouteTotalDistanceM - 20.0));
        const float AnchorLat = (f == 0) ? -22.0f : 34.0f;
        for (int32 b = 0; b < 5; ++b)
        {
            FAlpineBird Bird;
            Bird.AnchorDistM = AnchorD;
            Bird.AnchorLatM = AnchorLat + (b - 2) * 5.0f;
            Bird.HeightM = 30.0f + f * 16.0f + (b * 4.5f);
            Bird.OrbitRadiusM = 20.0f + b * 6.5f;
            Bird.OrbitSpeedRad = (f == 0 ? 0.34f : -0.29f) * (0.90f + 0.05f * b);
            Bird.PhaseRad = b * 1.256f + f * 0.9f;
            Bird.WingSpanM = 1.65f + (b % 3) * 0.28f;
            Bird.FlapFreqHz = 3.4f + (b % 3) * 0.45f;
            Bird.Species = 0;
            Birds.Add(Bird);
        }
    }

    // One darting meadow swallow/songbird flock (8 nimble birds weaving lower above pastures)
    const double SwAnchor = FMath::Clamp(CenterDistM + 68.0, 15.0, FMath::Max(25.0, RouteTotalDistanceM - 15.0));
    for (int32 b = 0; b < 8; ++b)
    {
        FAlpineBird Bird;
        Bird.AnchorDistM = SwAnchor;
        Bird.AnchorLatM = -8.0f + (b % 4) * 4.2f;
        Bird.HeightM = 9.0f + (b % 3) * 3.8f;
        Bird.OrbitRadiusM = 11.0f + (b % 4) * 3.2f;
        Bird.OrbitSpeedRad = 0.72f + (b % 3) * 0.11f;
        Bird.PhaseRad = b * 0.785f;
        Bird.WingSpanM = 0.72f + (b % 2) * 0.12f;
        Bird.FlapFreqHz = 7.4f + (b % 3) * 0.9f;
        Bird.Species = 1;
        Birds.Add(Bird);
    }
}

void AAlpenRideLivingWorldActor::UpdateBirds(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !BirdBodyISM || !BirdWingLISM || !BirdWingRISM) return;

    const bool bIsNight = (CurrentTimeOfDayHours < 6.2f || CurrentTimeOfDayHours > 20.4f);
    if (bIsNight)
    {
        if (BirdBodyISM->GetInstanceCount() > 0) BirdBodyISM->ClearInstances();
        if (BirdWingLISM->GetInstanceCount() > 0) BirdWingLISM->ClearInstances();
        if (BirdWingRISM->GetInstanceCount() > 0) BirdWingRISM->ClearInstances();
        return;
    }

    if (Birds.Num() == 0)
    {
        SeedBirdsAroundRider(RiderDistanceM);
    }

    // Recycle flocks ahead once the rider passes behind them
    for (FAlpineBird& Bird : Birds)
    {
        if (Bird.AnchorDistM < RiderDistanceM - 95.0)
        {
            const double JumpAhead = (Bird.Species == 0) ? 310.0 : 195.0;
            Bird.AnchorDistM = FMath::Clamp(RiderDistanceM + JumpAhead, 20.0, FMath::Max(30.0, RouteTotalDistanceM - 20.0));
        }
    }

    TArray<FTransform> BodyX, WingLX, WingRX;
    BodyX.Reserve(Birds.Num());
    WingLX.Reserve(Birds.Num());
    WingRX.Reserve(Birds.Num());

    for (int32 i = 0; i < Birds.Num(); ++i)
    {
        const FAlpineBird& B = Birds[i];
        FVector Pos, Fwd, Right;
        float HalfWCm = 250.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(B.AnchorDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
        {
            continue;
        }

        const float Theta = B.PhaseRad + WildlifeTimeSec * B.OrbitSpeedRad;
        const float CosT = FMath::Cos(Theta);
        const float SinT = FMath::Sin(Theta);
        const float BobM = (B.Species == 0)
            ? FMath::Sin(WildlifeTimeSec * 0.55f + i * 1.1f) * 2.8f
            : FMath::Sin(WildlifeTimeSec * 1.9f + i * 0.9f) * 2.2f;

        const FVector Anchor = Pos + Right * (B.AnchorLatM * 100.0f) + FVector(0.0, 0.0, (B.HeightM + BobM) * 100.0f);
        const FVector OrbitOffset = (Fwd * CosT + Right * SinT) * (B.OrbitRadiusM * 100.0f);
        const FVector BirdPos = Anchor + OrbitOffset;

        // Forward tangent of orbit (flip sign with OrbitSpeedRad direction)
        const float DirSign = (B.OrbitSpeedRad >= 0.0f) ? 1.0f : -1.0f;
        const FVector Tan = ((-Fwd * SinT + Right * CosT) * DirSign).GetSafeNormal();
        const float PitchDeg = (B.Species == 0)
            ? FMath::Cos(WildlifeTimeSec * 0.55f + i * 1.1f) * 5.0f
            : FMath::Cos(WildlifeTimeSec * 1.9f + i * 0.9f) * 10.0f;
        const float BankDeg = DirSign * (B.Species == 0 ? 22.0f : 32.0f);
        const FRotator BirdRot(PitchDeg, Tan.Rotation().Yaw, BankDeg);
        const FQuat BirdQ = BirdRot.Quaternion();

        // Natural soar-and-flap cycle: soaring hawks glide ~65% of the time with gentle dihedral!
        float WingDeg = 8.0f;
        if (B.Species == 0)
        {
            const float Cycle = FMath::Fmod(WildlifeTimeSec * 0.30f + i * 0.73f, 1.0f);
            if (Cycle < 0.32f)
            {
                WingDeg = 6.0f + FMath::Sin(WildlifeTimeSec * B.FlapFreqHz * 2.0f * PI + i) * 34.0f;
            }
            else
            {
                WingDeg = 9.0f + FMath::Sin(WildlifeTimeSec * 1.1f + i) * 3.5f;
            }
        }
        else
        {
            WingDeg = FMath::Sin(WildlifeTimeSec * B.FlapFreqHz * 2.0f * PI + i * 0.8f) * 42.0f;
        }

        const float SpanCm = B.WingSpanM * 100.0f;
        const float HalfWingCm = SpanCm * 0.5f;
        const float ChordCm = SpanCm * 0.17f;
        const float BodyLenCm = SpanCm * 0.36f;

        BodyX.Add(FTransform(BirdQ, BirdPos, FVector(BodyLenCm * 0.01f, ChordCm * 0.0042f, ChordCm * 0.0040f)));

        const FQuat WingLQ = BirdQ * FRotator(0.0f, 10.0f, -WingDeg).Quaternion();
        const FQuat WingRQ = BirdQ * FRotator(0.0f, -10.0f, WingDeg).Quaternion();
        const FVector WingLPos = BirdPos + WingLQ.RotateVector(FVector(0.0, -HalfWingCm * 0.52f, 0.0));
        const FVector WingRPos = BirdPos + WingRQ.RotateVector(FVector(0.0, HalfWingCm * 0.52f, 0.0));
        const FVector WingScale(ChordCm * 0.01f, HalfWingCm * 0.01f, 0.018f * B.WingSpanM);

        WingLX.Add(FTransform(WingLQ, WingLPos, WingScale));
        WingRX.Add(FTransform(WingRQ, WingRPos, WingScale));
    }

    BirdBodyISM->ClearInstances();
    BirdWingLISM->ClearInstances();
    BirdWingRISM->ClearInstances();
    if (BodyX.Num() > 0)
    {
        BirdBodyISM->AddInstances(BodyX, false);
        BirdWingLISM->AddInstances(WingLX, false);
        BirdWingRISM->AddInstances(WingRX, false);
    }
}

void AAlpenRideLivingWorldActor::UpdateAnimals(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    UWorld* World = GetWorld();
    if (!RB || !World || !CowBraunStandISM || !SheepWhiteStandISM) return;

    UInstancedStaticMeshComponent* AllLivestockISMs[13] = {
        CowBraunStandISM, CowBraunGrazeISM, CowBraunRestISM,
        CowFleckStandISM, CowFleckGrazeISM, CowFleckRestISM,
        CowHolstStandISM, CowHolstGrazeISM, CowHolstRestISM,
        SheepWhiteStandISM, SheepWhiteGrazeISM, SheepBlackStandISM, SheepBlackGrazeISM,
    };

    if (!bShowCows || bSnowShelterActive)
    {
        for (UInstancedStaticMeshComponent* C : AllLivestockISMs)
        {
            if (C && C->GetInstanceCount() > 0) C->ClearInstances();
        }
        return;
    }

    // Detect floating-origin rebases even when rider distance barely moved
    const TArray<FVector>& Centers = RB->GetCachedRoadCenters();
    if (Centers.Num() > 0)
    {
        if (!bHasTrackedRoadOrigin || FVector::DistSquared(Centers[0], TrackedRoadOriginPt) > 10000.0 * 10000.0)
        {
            bHasTrackedRoadOrigin = true;
            TrackedRoadOriginPt = Centers[0];
            Animals.Reset();
            HerdSlotNextMember.Reset();
            HerdSlotHitCount.Reset();
            HerdSlotRetries.Reset();
            HerdSlotRetryAfterSec.Reset();
            AgriSlotsProbed.Reset();
            HayBaleXforms.Reset();
            VineyardXforms.Reset();
            LakeBoats.Reset();
            bAgriInstancesDirty = true;
            LastHerdSeedSlot = INDEX_NONE;
            ClearAllWildlifeInstances();
        }
    }

    // Prune animals far away OR standing inside newly streamed water polygons!
    const int32 RiderSlot = FMath::FloorToInt(RiderDistanceM / 95.0);
    if (Animals.Num() > 0)
    {
        FVector RiderPos, RiderFwd, RiderRight;
        float DummyW = 250.0f;
        FString RC, Surf, Str;
        double REle = 500.0;
        const bool bHaveRiderPos = RB->SampleRouteFrame(RiderDistanceM, RiderPos, RiderFwd, RiderRight, DummyW, RC, Surf, Str, REle);
        Animals.RemoveAll([&](const FAlpineAnimal& A)
        {
            if (bHaveRiderPos && FVector::DistSquared2D(A.GroundPos, RiderPos) > 42000.0 * 42000.0)
            {
                return true;
            }
            return RB->IsPointInOrNearWater(A.GroundPos, 400.0f);
        });
    }

    // Wait until water polygons finish streaming so we never spawn livestock into lakes/rivers blind after a teleport
    const bool bCanProbeNewHerds = RB->IsWaterSettled();
    const double NowSec = static_cast<double>(WildlifeTimeSec);

    // Incrementally try placing grazing herds along slots [-1 .. +4] around rider (~95 m spacing, max 4 raycasts/frame)
    int32 TracesThisTick = 0;
    FCollisionQueryParams QP(SCENE_QUERY_STAT(AlpenRideAnimalGround), true, this);
    QP.bReturnPhysicalMaterial = false;
    const int32 MaxSlot = FMath::FloorToInt(RouteTotalDistanceM / 95.0);
    for (int32 Slot = FMath::Max(1, RiderSlot - 1); bCanProbeNewHerds && Slot <= FMath::Min(MaxSlot - 1, RiderSlot + 4) && TracesThisTick < 4; ++Slot)
    {
        if (Animals.Num() >= 36) break;
        if (const double* RetryAt = HerdSlotRetryAfterSec.Find(Slot))
        {
            if (NowSec < *RetryAt) continue;
        }

        const double SlotDistM = Slot * 95.0 + ((Slot * 29) % 23);
        FVector Pos, Fwd, Right;
        float HalfWCm = 250.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(SlotDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM)) continue;
        if (Structure == TEXT("tunnel") || Structure == TEXT("bridge"))
        {
            HerdSlotNextMember.Add(Slot, 999);
            continue;
        }

        // Mixed Swiss dairy cow herds AND Valais Blacknose / Alpine White sheep flocks (even in valleys!)
        const bool bSheepHerd = (EleM >= 1050.0) ? ((Slot % 2) == 0) : ((Slot % 3) == 1);
        const int32 HerdCount = bSheepHerd ? 5 : 4;
        int32 NextM = HerdSlotNextMember.FindRef(Slot);
        if (NextM >= HerdCount) continue;

        const float Side = ((Slot & 1) == 0) ? 1.0f : -1.0f;
        const float BaseOffM = 11.0f + ((Slot * 13) % 14);
        const int32 CenterIdx = RB->FindStationIndexNearDist(SlotDistM);
        int32& HitCount = HerdSlotHitCount.FindOrAdd(Slot);

        // Herd-coherent breed mix so a single farm pasture feels authentic (mostly 1-2 breeds per herd!)
        const uint8 PrimaryCowBreed = static_cast<uint8>(Slot % 3);
        const bool bBlacknoseFlock = ((Slot / 3) % 2 == 0) || EleM >= 950.0;

        for (; NextM < HerdCount && TracesThisTick < 4; ++NextM)
        {
            const uint32 H = static_cast<uint32>(Slot * 73856093 ^ NextM * 19349663);
            const float AlongM = ((H & 0xFFu) / 255.0f - 0.5f) * 16.0f;
            const float LatM = BaseOffM + (((H >> 8) & 0xFFu) / 255.0f) * 11.0f;
            const FVector Probe = Pos + Fwd * (AlongM * 100.0f) + Right * (Side * LatM * 100.0f);

            ++TracesThisTick;
            FHitResult Hit;
            if (!AlpenRideMath::TraceVisibleTerrain(
                    World, ACesium3DTileset::StaticClass(),
                    Probe + FVector(0.0, 0.0, 4500.0), Probe - FVector(0.0, 0.0, 4500.0),
                    Pos.Z, 1200.0, QP, Hit, true))
            {
                continue;
            }
            ++HitCount;
            if (Hit.ImpactNormal.Z < 0.80f) continue;
            if (RB->IsPointInOrNearWater(Hit.Location, 550.0f)) continue;
            if (RB->IsTooCloseToAnyRoad(Hit.Location, CenterIdx, 420.0f)) continue;

            FAlpineAnimal A;
            A.GroundPos = Hit.Location;
            A.GroundNormal = Hit.ImpactNormal.GetSafeNormal();
            A.YawDeg = ((H >> 16) & 0xFFu) / 255.0f * 360.0f;
            A.Scale = bSheepHerd
                ? (0.86f + ((H >> 24) & 0x1Fu) / 31.0f * 0.20f)
                : (0.84f + ((H >> 24) & 0x1Fu) / 31.0f * 0.18f);
            A.GrazePhase = ((H >> 12) & 0xFFu) / 255.0f * 6.283f;
            A.GrazeSpeed = 0.22f + (NextM % 3) * 0.08f;
            if (bSheepHerd)
            {
                A.Species = 1;
                A.Breed = (bBlacknoseFlock && (((H >> 5) & 3u) != 0)) ? 1 : 0; // mostly iconic Blacknose in Alpine flocks!
                A.Pose = (((H >> 2) & 3u) == 0) ? 0 : 1; // 75% grazing, 25% standing
            }
            else
            {
                A.Species = 0;
                const uint32 Roll = (H >> 4) & 7u;
                A.Breed = (Roll < 5) ? PrimaryCowBreed : static_cast<uint8>((PrimaryCowBreed + 1 + (Roll & 1u)) % 3);
                const uint32 PoseRoll = (H >> 2) & 3u; // 0=stand (25%), 1..2=graze (50%), 3=rest (25%)
                A.Pose = (PoseRoll == 0) ? 0 : ((PoseRoll == 3) ? 2 : 1);
            }
            Animals.Add(A);
        }

        if (NextM >= HerdCount && HitCount == 0)
        {
            // Zero Cesium terrain hits (tiles likely still streaming after a jump): retry up to 3 times!
            int32& Retries = HerdSlotRetries.FindOrAdd(Slot);
            if (Retries < 3)
            {
                ++Retries;
                HerdSlotNextMember.Add(Slot, 0);
                HerdSlotRetryAfterSec.Add(Slot, NowSec + 1.5);
            }
            else
            {
                HerdSlotNextMember.Add(Slot, HerdCount);
            }
        }
        else
        {
            HerdSlotNextMember.Add(Slot, NextM);
        }
    }

    // Rebuild lightweight animal ISMs at ~15 Hz with subtle breathing & grazing motion
    AnimalUpdateAccumSec += DeltaTime;
    int32 ExistingTotal = 0;
    for (UInstancedStaticMeshComponent* C : AllLivestockISMs) if (C) ExistingTotal += C->GetInstanceCount();
    if (AnimalUpdateAccumSec < 0.066f && ExistingTotal > 0)
    {
        return;
    }
    AnimalUpdateAccumSec = 0.0f;

    TArray<FTransform> Buckets[13];
    for (const FAlpineAnimal& A : Animals)
    {
        const float S = A.Scale;
        const FVector BlendedUp = FMath::Lerp(FVector::UpVector, A.GroundNormal, 0.35f).GetSafeNormal();
        const FQuat SlopeQ = FQuat::FindBetweenNormals(FVector::UpVector, BlendedUp);
        const float Wave = FMath::Sin(WildlifeTimeSec * A.GrazeSpeed * 2.0f * PI + A.GrazePhase);
        const float GentleYaw = A.YawDeg + (A.Pose == 1 ? Wave * 2.8f : Wave * 0.8f);
        const FQuat YawQ(FVector::UpVector, FMath::DegreesToRadians(GentleYaw));
        const float Breath = 1.0f + Wave * (A.Pose == 2 ? 0.018f : 0.010f);
        const float PitchWobble = (A.Pose == 1) ? Wave * 1.4f : 0.0f;
        const FQuat FinalQ = SlopeQ * YawQ * FRotator(PitchWobble, 0.0f, 0.0f).Quaternion();
        // Nestle hooves ~4.5 cm into grass meadow so animals never float on slight terrain slopes
        const FVector Pos = A.GroundPos - FVector(0.0, 0.0, 4.5 * S);
        const FTransform Xf(FinalQ, Pos, FVector(S, S, S * Breath));

        int32 BucketIdx = 0;
        if (A.Species == 0)
        {
            BucketIdx = FMath::Clamp(static_cast<int32>(A.Breed), 0, 2) * 3 + FMath::Clamp(static_cast<int32>(A.Pose), 0, 2);
        }
        else
        {
            BucketIdx = 9 + FMath::Clamp(static_cast<int32>(A.Breed), 0, 1) * 2 + FMath::Clamp(static_cast<int32>(A.Pose), 0, 1);
        }
        Buckets[BucketIdx].Add(Xf);
    }

    for (int32 i = 0; i < 13; ++i)
    {
        UInstancedStaticMeshComponent* Comp = AllLivestockISMs[i];
        if (!Comp) continue;
        const int32 Existing = Comp->GetInstanceCount();
        const int32 Needed = Buckets[i].Num();
        if (Needed == 0)
        {
            if (Existing > 0) Comp->ClearInstances();
        }
        else if (Existing == Needed)
        {
            Comp->BatchUpdateInstancesTransforms(0, Buckets[i], false, true, true);
        }
        else
        {
            Comp->ClearInstances();
            Comp->AddInstances(Buckets[i], false);
        }
    }
}

void AAlpenRideLivingWorldActor::BeginPlay()
{
    Super::BeginPlay();
    BuildAssetsAndPacerMesh();

    if (UGameInstance* GI = GetGameInstance())
    {
        if (UAlpenRideBridgeSubsystem* Bridge = GI->GetSubsystem<UAlpenRideBridgeSubsystem>())
        {
            Bridge->OnRouteLoaded.AddUObject(this, &AAlpenRideLivingWorldActor::HandleRouteLoaded);
            Bridge->OnRiderPoseUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandlePoseUpdated);
            Bridge->OnWeatherUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandleWeatherUpdated);
            Bridge->OnRiderProfileUpdated.AddUObject(this, &AAlpenRideLivingWorldActor::HandleProfileUpdated);
            if (Bridge->HasActiveRoute())
            {
                HandleRouteLoaded(Bridge->GetActiveRoute());
            }
            HandleProfileUpdated(Bridge->GetLatestProfile());
            HandleWeatherUpdated(Bridge->GetLatestWeather());
        }
    }
}

void AAlpenRideLivingWorldActor::SeedTrafficAroundRider(double CenterDistM)
{
    Vehicles.Reset(14);
    for (int32 i = 0; i < 14; ++i)
    {
        FSwissTrafficVehicle V;
        // Spread traffic organically across [-550m .. +1,150m] around rider
        const double OffsetM = -520.0 + static_cast<double>(i) * 124.0 + ((i % 3) * 17.0);
        V.DistanceM = FMath::Clamp(CenterDistM + OffsetM, 10.0, FMath::Max(20.0, RouteTotalDistanceM - 10.0));
        V.Direction = (i % 3 == 0) ? 1.0f : -1.0f; // Mostly natural oncoming Swiss valley/pass traffic + occasional overtaker
        V.SpeedMs = 11.5f + static_cast<float>((i * 7) % 7) * 1.15f;
        // 1 iconic Swiss PostBus per 7 vehicles; mix of Silver (0), Anthracite (1), Alpine Blue (4), White Sprinter Van (2)!
        V.Style = (i == 4 || i == 11) ? 3 : static_cast<uint8>((i % 4 == 3) ? 4 : (i % 3));
        if (V.Style == 3)
        {
            V.SpeedMs = 10.2f;
            V.Direction = -1.0f;
        }
        Vehicles.Add(V);
    }
}

void AAlpenRideLivingWorldActor::HandleRouteLoaded(const FAlpenRideRouteData& Route)
{
    RouteTotalDistanceM = Route.TotalDistanceM;
    bHasRoute = Route.Stations.Num() >= 2 && RouteTotalDistanceM > 50.0;
    RiderDistanceM = 0.0;
    PacerDistanceM = FMath::Min(42.0, RouteTotalDistanceM * 0.5);
    PelotonOncomingDistM = FMath::Min(135.0, RouteTotalDistanceM * 0.6);
    SmoothPrGhostDistM = -1.0;
    SetGhostVisible(false);
    SeedTrafficAroundRider(0.0);
    SeedBirdsAroundRider(0.0);
    Animals.Reset();
    HerdSlotNextMember.Reset();
    HerdSlotHitCount.Reset();
    HerdSlotRetries.Reset();
    HerdSlotRetryAfterSec.Reset();
    AgriSlotsProbed.Reset();
    HayBaleXforms.Reset();
    VineyardXforms.Reset();
    MaiensassXforms.Reset();
    LakeBoats.Reset();
    bAgriInstancesDirty = true;
    bHasTrackedRoadOrigin = false;
    ClearAllWildlifeInstances();
}

void AAlpenRideLivingWorldActor::HandlePoseUpdated(const FAlpenRideRiderPose& Pose)
{
    const bool bJump = FMath::Abs(Pose.DistanceM - RiderDistanceM) > 120.0;
    RiderDistanceM = Pose.DistanceM;
    RiderSpeedMs = Pose.SpeedMs;
    bShowTraffic = Pose.bShowTraffic;
    bShowOtherRiders = Pose.bShowOtherRiders;
    bShowCows = Pose.bShowCows;
    bShowPrGhost = Pose.bShowPrGhost && !Pose.bWorkoutActive && Pose.PrGhostDistM >= 0.0;
    TargetPrGhostDistM = Pose.PrGhostDistM;
    PrGhostSpeedMs = Pose.PrGhostSpeedMs;
    if (!bShowPrGhost)
    {
        SmoothPrGhostDistM = -1.0;
    }
    bWorkoutArchActive = Pose.bWorkoutActive && Pose.WorkoutArchDistM >= 0.0;
    WorkoutArchDistM = Pose.WorkoutArchDistM;
    if (Pose.WorkoutNextZone >= 1 && Pose.WorkoutNextZone <= 7)
    {
        if (WorkoutArchZone != Pose.WorkoutNextZone && WorkoutArchBeamMat)
        {
            WorkoutArchBeamMat->SetVectorParameterValue(TEXT("Color"), GetZoneLinearColor(Pose.WorkoutNextZone));
        }
        WorkoutArchZone = Pose.WorkoutNextZone;
    }
    if (bJump && bHasRoute)
    {
        SeedTrafficAroundRider(RiderDistanceM);
        SeedBirdsAroundRider(RiderDistanceM);
        Animals.Reset();
        HerdSlotNextMember.Reset();
    HerdSlotHitCount.Reset();
    HerdSlotRetries.Reset();
    HerdSlotRetryAfterSec.Reset();
        AgriSlotsProbed.Reset();
        HayBaleXforms.Reset();
        VineyardXforms.Reset();
        MaiensassXforms.Reset();
        LakeBoats.Reset();
        bAgriInstancesDirty = true;
        ClearAllWildlifeInstances();
        PacerDistanceM = FMath::Clamp(RiderDistanceM + 45.0, 5.0, FMath::Max(10.0, RouteTotalDistanceM - 5.0));
        PelotonOncomingDistM = FMath::Clamp(RiderDistanceM + 140.0, 5.0, FMath::Max(10.0, RouteTotalDistanceM - 5.0));
    }
}

void AAlpenRideLivingWorldActor::HandleWeatherUpdated(const FAlpenRideWeatherState& Weather)
{
    CurrentTimeOfDayHours = Weather.TimeOfDayHours;
    CurrentWindSpeedMs = FMath::Clamp(Weather.WindSpeedMs, 0.0f, 25.0f);
    CurrentWindFromDeg = Weather.WindFromDeg;
    CurrentTemperatureC = Weather.TemperatureC;
    bStormShelterActive = (Weather.Preset == TEXT("thunderstorm")) || (Weather.PrecipitationMmH > 6.0f);
    bFogShelterActive = (Weather.Preset == TEXT("valley_fog")) || (Weather.FogDensity > 0.45f);
    CurrentSeasonPhase = !Weather.SeasonPhase.IsEmpty()
        ? Weather.SeasonPhase
        : (AlpenRideIsWinterPreset(Weather.Preset) ? TEXT("winter") : TEXT("summer"));
    CurrentSnowDepthM = (AlpenRideIsWinterPreset(Weather.Preset) && Weather.SnowDepthM < 0.05f)
        ? AlpenRideDefaultWinterSnowDepthM(Weather.Preset)
        : FMath::Clamp(Weather.SnowDepthM, 0.0f, 5.0f);
    const bool bShelterNow = AlpenRideIsWinterPreset(Weather.Preset) || (CurrentSnowDepthM > 0.15f);
    if (bShelterNow && !bSnowShelterActive)
    {
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Winter shelter active (snow=%.2fm, preset=%s) — sheltering cows & sheep"),
            CurrentSnowDepthM, *Weather.Preset);
    }
    else if (!bShelterNow && bSnowShelterActive)
    {
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Winter shelter lifted (snow=%.2fm, preset=%s) — grazing resumed"),
            CurrentSnowDepthM, *Weather.Preset);
    }
    bSnowShelterActive = bShelterNow;
    bAgriInstancesDirty = true;

    // Sync weather-adaptive apparel across the entire Swiss peloton, pacer & ghost!
    if (PacerCyclistComp) PacerCyclistComp->SetWeatherState(Weather);
    if (PelotonRiderAComp) PelotonRiderAComp->SetWeatherState(Weather);
    if (PelotonRiderBComp) PelotonRiderBComp->SetWeatherState(Weather);
    if (GhostCyclistComp) GhostCyclistComp->SetWeatherState(Weather);
}

void AAlpenRideLivingWorldActor::HandleProfileUpdated(const FAlpenRideRiderProfile& Profile)
{
    if (GhostCyclistComp)
    {
        GhostCyclistComp->SetRiderProfile(Profile);
    }
}

void AAlpenRideLivingWorldActor::GetActiveDeformStamps(TArray<FVector4>& OutStamps) const
{
    OutStamps.Reset();
    const AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !bHasRoute) return;

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;

    if (bShowOtherRiders && RB->SampleRouteFrame(PacerDistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        const FVector PacerPos = Pos + Right * FMath::Clamp(HalfWCm * 0.25f, 45.0f, 110.0f);
        OutStamps.Add(FVector4(PacerPos.X, PacerPos.Y, 16.0f, 0.85f));
    }

    if (bShowTraffic)
    {
        for (const FSwissTrafficVehicle& V : Vehicles)
        {
            const double RelDistM = V.DistanceM - RiderDistanceM;
            if (FMath::Abs(RelDistM) > 18.0) continue;
            if (!RB->SampleRouteFrame(V.DistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM)) continue;
            const float NormalLane = FMath::Max(65.0f, HalfWCm * 0.32f);
            const float PassLane = -FMath::Max(95.0f, HalfWCm * 0.34f);
            const float PassAlpha = 1.0f - FMath::SmoothStep(34.0f, 52.0f, static_cast<float>(FMath::Abs(RelDistM)));
            const float LaneLatCm = (V.Direction < 0.0f)
                ? -FMath::Max(125.0f, HalfWCm * 0.48f)
                : FMath::Lerp(NormalLane, PassLane, PassAlpha);
            const FVector Center = Pos + Right * LaneLatCm;
            const float WheelHalf = (V.Style == 3) ? 105.0f : 82.0f;
            const FVector L = Center - Right * WheelHalf;
            const FVector R = Center + Right * WheelHalf;
            OutStamps.Add(FVector4(L.X, L.Y, 24.0f, 1.0f));
            OutStamps.Add(FVector4(R.X, R.Y, 24.0f, 1.0f));
        }
    }
}

void AAlpenRideLivingWorldActor::Tick(float DeltaTime)
{
    Super::Tick(DeltaTime);
    if (!bHasRoute) return;

    if (!CachedRoadBuilder.IsValid())
    {
        if (UWorld* World = GetWorld())
        {
            for (TActorIterator<AAlpenRideRoadBuilderActor> It(World); It; ++It)
            {
                CachedRoadBuilder = *It;
                break;
            }
        }
    }
    if (!CachedRoadBuilder.IsValid()) return;

    const double LW0 = FPlatformTime::Seconds();
    const float SafeDt = FMath::Clamp(DeltaTime, 0.0f, 0.1f);
    WildlifeTimeSec += SafeDt;
    UpdateTraffic(SafeDt);
    UpdateSnowplow(SafeDt);
    UpdateBirds(SafeDt);
    UpdateAnimals(SafeDt);
    UpdateAgriculturalProps();
    UpdateLakeWatercraft(SafeDt);
    UpdateParagliders(SafeDt);
    UpdateButterflies(SafeDt);
    UpdatePacerCyclist(SafeDt);
    UpdatePrGhostCyclist(SafeDt);
    UpdateWorkoutArch();
    const double LWMs = (FPlatformTime::Seconds() - LW0) * 1000.0;
    if (LWMs >= 15.0)
    {
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] LivingWorldTick %.1fms"), LWMs);
    }
}

void AAlpenRideLivingWorldActor::ClearAllTrafficInstances()
{
    auto ClearOne = [](UInstancedStaticMeshComponent* Comp)
    {
        if (Comp && Comp->GetInstanceCount() > 0) Comp->ClearInstances();
    };
    ClearOne(CarBodySilverISM);
    ClearOne(CarBodyDarkISM);
    ClearOne(CarBodyBlueISM);
    ClearOne(CarBodyWhiteISM);
    ClearOne(PostBusYellowISM);
    ClearOne(PostBusStripeRedISM);
    ClearOne(VehicleCabinGlassISM);
    ClearOne(VehicleWheelISM);
    ClearOne(VehicleHeadlightISM);
    ClearOne(VehicleTaillightISM);
    ClearOne(TireSprayISM);
    if (TrafficHeadlightA) TrafficHeadlightA->SetIntensity(0.0f);
    if (TrafficHeadlightB) TrafficHeadlightB->SetIntensity(0.0f);
}

void AAlpenRideLivingWorldActor::UpdateTraffic(float DeltaTime)
{
    if (!bShowTraffic)
    {
        ClearAllTrafficInstances();
        return;
    }
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || Vehicles.Num() == 0) return;

    TArray<FTransform> SilverX, DarkX, BlueX, WhiteX, BusX, BusStripeX, GlassX, WheelX, HeadX, TailX, SprayX;
    const bool bLightsOnGlobal = (CurrentTimeOfDayHours < 7.0f || CurrentTimeOfDayHours > 19.2f);
    struct FBeamCand { double DistAbs; FVector Pos; FRotator Rot; };
    TArray<FBeamCand> BeamCands;

    for (FSwissTrafficVehicle& V : Vehicles)
    {
        V.DistanceM += static_cast<double>(V.Direction * V.SpeedMs * DeltaTime);

        // Recycle smoothly into active corridor [-600m .. +1,250m] around cyclist (hide instead of piling up at ends)
        if (V.DistanceM < RiderDistanceM - 620.0)
        {
            const double Candidate = RiderDistanceM + 950.0 + FMath::Fmod(V.SpeedMs * 31.0, 260.0);
            V.DistanceM = (RouteTotalDistanceM > 100.0 && Candidate > RouteTotalDistanceM - 5.0)
                ? FMath::Fmod(Candidate, RouteTotalDistanceM - 10.0) + 5.0
                : Candidate;
        }
        else if (V.DistanceM > RiderDistanceM + 1280.0)
        {
            const double Candidate = RiderDistanceM - 480.0 - FMath::Fmod(V.SpeedMs * 19.0, 120.0);
            V.DistanceM = (RouteTotalDistanceM > 100.0 && Candidate < 5.0)
                ? RouteTotalDistanceM - 5.0 - FMath::Fmod(-Candidate, RouteTotalDistanceM - 10.0)
                : Candidate;
        }

        // Stay cleanly clear of cyclist longitudinal overlap on same-lane overtakes
        const double RelDistM = V.DistanceM - RiderDistanceM;
        if (V.Direction > 0.0f && RelDistM < -3.0 && RelDistM > -24.0)
        {
            // Alert player cyclist radar taillight & trigger natural left shoulder-check glance as Swiss traffic overtakes!
            if (APlayerController* PC = GetWorld() ? GetWorld()->GetFirstPlayerController() : nullptr)
            {
                if (AAlpenRideCameraPawn* CamPawn = Cast<AAlpenRideCameraPawn>(PC->GetPawn()))
                {
                    if (CamPawn->CyclistComp)
                    {
                        CamPawn->CyclistComp->SetTrafficApproaching(true);
                        if (RelDistM > -16.0)
                        {
                            CamPawn->CyclistComp->TriggerShoulderCheck(-1.0f);
                        }
                    }
                }
            }
        }
        if (FMath::Abs(RelDistM) < 7.5 && V.Direction > 0.0f) continue;

        FVector Pos, Fwd, Right;
        float HalfWCm = 300.0f;
        FString RoadClass, Surface, Structure;
        double EleM = 500.0;
        if (!RB->SampleRouteFrame(V.DistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
        {
            continue;
        }

        // Only spawn Swiss vehicles on genuine paved multi-lane/cantonal/pass roads (keep narrow agricultural lanes peaceful!)
        const bool bIsPostBus = (V.Style == 3);
        const bool bPavedSurface = (Surface != TEXT("gravel") && Surface != TEXT("cobblestone"));
        const bool bMajorClass =
            RoadClass == TEXT("motorway") || RoadClass == TEXT("trunk") ||
            RoadClass == TEXT("primary") || RoadClass == TEXT("secondary") ||
            RoadClass == TEXT("tertiary") || RoadClass == TEXT("unclassified");
        const bool bAllowPassBus = bIsPostBus && bPavedSurface && EleM > 1100.0 && HalfWCm >= 220.0f;
        if (!bAllowPassBus && (!bMajorClass || !bPavedSurface || HalfWCm < 255.0f))
        {
            continue;
        }

        // Smooth lateral overtake blend across [34m..52m] instead of single-frame snap at 42m
        const float NormalLane = FMath::Max(65.0f, HalfWCm * 0.32f);
        const float PassLane = -FMath::Max(95.0f, HalfWCm * 0.34f);
        const float PassAlpha = 1.0f - FMath::SmoothStep(34.0f, 52.0f, static_cast<float>(FMath::Abs(RelDistM)));
        const float LaneLatCm = (V.Direction < 0.0f)
            ? -FMath::Max(125.0f, HalfWCm * 0.48f)
            : FMath::Lerp(NormalLane, PassLane, PassAlpha);

        const FVector TravelFwd = (V.Direction >= 0.0f) ? Fwd : -Fwd;
        const FVector TravelRight = (V.Direction >= 0.0f) ? Right : -Right;
        const FRotator VehRot = TravelFwd.Rotation();
        const FQuat VehQ = VehRot.Quaternion();
        const FVector GroundCenter = Pos + Right * LaneLatCm;

        const bool bLightsOn = bLightsOnGlobal || (Structure == TEXT("tunnel"));

        if (bUsingSculptedVehicles)
        {
            const FTransform VehXform(VehQ, GroundCenter, FVector(1.0f));
            if (bIsPostBus)           BusX.Add(VehXform);
            else if (V.Style == 2)    WhiteX.Add(VehXform);
            else if (V.Style == 4)    BlueX.Add(VehXform);
            else if (V.Style == 1)    DarkX.Add(VehXform);
            else                      SilverX.Add(VehXform);

            if (bLightsOn && FMath::Abs(RelDistM) < 260.0)
            {
                const float NoseOff = bIsPostBus ? 520.0f : (V.Style == 2 ? 270.0f : 225.0f);
                const float BeamZ = bIsPostBus ? 92.0f : (V.Style == 2 ? 88.0f : 72.0f);
                FRotator BeamRot = TravelFwd.Rotation();
                BeamRot.Pitch -= 4.5f;
                BeamCands.Add({ FMath::Abs(RelDistM), GroundCenter + TravelFwd * NoseOff + FVector(0, 0, BeamZ), BeamRot });
            }

            // Snow Ultra Improvement #3b: Trailing kicked-up slush & snow powder plumes behind winter traffic wheels!
            if (CurrentSnowDepthM > 0.10f && Structure != TEXT("tunnel") && FMath::Abs(RelDistM) < 165.0)
            {
                const float RearOff = bIsPostBus ? 460.0f : (V.Style == 2 ? 255.0f : 215.0f);
                const float WheelHalf = bIsPostBus ? 105.0f : 82.0f;
                for (int32 p = 0; p < 3; ++p)
                {
                    const float Phase = FMath::Fmod(WildlifeTimeSec * 2.4f + static_cast<float>(p) * 0.333f + V.SpeedMs * 0.1f, 1.0f);
                    const float TrailDist = RearOff + Phase * 360.0f;
                    const float LiftZ = 24.0f + Phase * 95.0f;
                    const float PuffSc = FMath::Lerp(0.45f, 1.35f, Phase) * (bIsPostBus ? 1.35f : 1.0f);
                    for (const float SideSign : { -1.0f, 1.0f })
                    {
                        const FVector PuffPos = GroundCenter - TravelFwd * TrailDist + TravelRight * (SideSign * (WheelHalf + Phase * 28.0f)) + FVector(0.0, 0.0, LiftZ);
                        SprayX.Add(FTransform(FRotator(0.0f, VehRot.Yaw + 90.0f, 0.0f), PuffPos, FVector(PuffSc)));
                    }
                }
            }
            continue;
        }

        if (bIsPostBus)
        {
            // Iconic Swiss Yellow PostAuto / PostBus (~9.6m long x 2.45m wide x 3.1m tall)
            const FVector BodyPos = GroundCenter + FVector(0, 0, 178.0);
            BusX.Add(FTransform(VehQ, BodyPos, FVector(9.6f, 2.45f, 2.75f)));
            BusStripeX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 108.0), FVector(9.64f, 2.48f, 0.24f)));
            GlassX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 224.0), FVector(9.66f, 2.49f, 1.05f)));
            // 4 large bus wheels
            for (const float XOff : { -310.0f, 305.0f })
                for (const float YOff : { -118.0f, 118.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 48.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.95f, 0.95f, 0.28f)));
                }
            // Front headlights & rear taillights
            for (const float YOff : { -92.0f, 92.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 482.0f + TravelRight * YOff + FVector(0, 0, 88.0), FVector(0.08f, 0.30f, 0.16f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 482.0f + TravelRight * YOff + FVector(0, 0, 92.0), FVector(0.08f, 0.28f, 0.18f)));
            }
        }
        else if (V.Style == 2)
        {
            // White Swiss delivery/utility van (~5.3m long x 2.0m wide x 2.25m tall)
            WhiteX.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 128.0), FVector(5.3f, 2.02f, 1.88f)));
            GlassX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 155.0f + FVector(0, 0, 165.0), FVector(1.55f, 2.05f, 0.72f)));
            for (const float XOff : { -165.0f, 168.0f })
                for (const float YOff : { -96.0f, 96.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 36.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.72f, 0.72f, 0.22f)));
                }
            for (const float YOff : { -74.0f, 74.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 267.0f + TravelRight * YOff + FVector(0, 0, 76.0), FVector(0.06f, 0.26f, 0.14f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 267.0f + TravelRight * YOff + FVector(0, 0, 80.0), FVector(0.06f, 0.22f, 0.22f)));
            }
        }
        else
        {
            // Sleek European passenger sedan / station wagon (~4.55m long x 1.84m wide)
            TArray<FTransform>& BodyList = (V.Style == 0) ? SilverX : DarkX;
            BodyList.Add(FTransform(VehQ, GroundCenter + FVector(0, 0, 68.0), FVector(4.55f, 1.84f, 0.74f)));
            BodyList.Add(FTransform(VehQ, GroundCenter - TravelFwd * 22.0f + FVector(0, 0, 122.0), FVector(2.45f, 1.58f, 0.56f)));
            GlassX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 18.0f + FVector(0, 0, 122.0), FVector(2.50f, 1.61f, 0.44f)));
            for (const float XOff : { -138.0f, 142.0f })
                for (const float YOff : { -88.0f, 88.0f })
                {
                    const FVector WPos = GroundCenter + TravelFwd * XOff + TravelRight * YOff + FVector(0, 0, 33.0);
                    WheelX.Add(FTransform(VehQ * FQuat(FRotator(0.0f, 0.0f, 90.0f)), WPos, FVector(0.66f, 0.66f, 0.21f)));
                }
            for (const float YOff : { -68.0f, 68.0f })
            {
                if (bLightsOn)
                {
                    HeadX.Add(FTransform(VehQ, GroundCenter + TravelFwd * 229.0f + TravelRight * YOff + FVector(0, 0, 68.0), FVector(0.06f, 0.26f, 0.12f)));
                }
                TailX.Add(FTransform(VehQ, GroundCenter - TravelFwd * 229.0f + TravelRight * YOff + FVector(0, 0, 72.0), FVector(0.06f, 0.26f, 0.12f)));
            }
        }
    }

    auto ApplyISM = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xforms)
    {
        if (!Comp) return;
        const int32 Existing = Comp->GetInstanceCount();
        const int32 Needed = Xforms.Num();
        if (Needed == 0)
        {
            if (Existing > 0) Comp->ClearInstances();
            return;
        }
        // Update instance transforms in place when counts match to avoid rebuilding ISM buffers every tick
        if (Existing == Needed)
        {
            Comp->BatchUpdateInstancesTransforms(0, Xforms, false, true, true);
        }
        else
        {
            Comp->ClearInstances();
            Comp->AddInstances(Xforms, false);
        }
    };

    ApplyISM(CarBodySilverISM, SilverX);
    ApplyISM(CarBodyDarkISM, DarkX);
    ApplyISM(CarBodyBlueISM, BlueX);
    ApplyISM(CarBodyWhiteISM, WhiteX);
    ApplyISM(PostBusYellowISM, BusX);
    ApplyISM(PostBusStripeRedISM, BusStripeX);
    ApplyISM(VehicleCabinGlassISM, GlassX);
    ApplyISM(VehicleWheelISM, WheelX);
    ApplyISM(VehicleHeadlightISM, HeadX);
    ApplyISM(VehicleTaillightISM, TailX);
    ApplyISM(TireSprayISM, SprayX);

    // Position the 2 closest real dynamic traffic headlight beams at night / inside tunnels!
    BeamCands.Sort([](const FBeamCand& A, const FBeamCand& B) { return A.DistAbs < B.DistAbs; });
    USpotLightComponent* Beams[2] = { TrafficHeadlightA.Get(), TrafficHeadlightB.Get() };
    for (int32 b = 0; b < 2; ++b)
    {
        if (!Beams[b]) continue;
        if (b < BeamCands.Num())
        {
            Beams[b]->SetWorldLocationAndRotation(BeamCands[b].Pos, BeamCands[b].Rot);
            Beams[b]->SetIntensity(28.0f);
        }
        else
        {
            Beams[b]->SetIntensity(0.0f);
        }
    }
}

void AAlpenRideLivingWorldActor::UpdateSnowplow(float DeltaTime)
{
    if (!SnowplowISM) return;
    if (CurrentSnowDepthM <= 0.15f || !bShowTraffic)
    {
        if (SnowplowISM->GetInstanceCount() > 0) SnowplowISM->ClearInstances();
        bSnowplowSeeded = false;
        return;
    }
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !bHasRoute) return;

    if (!bSnowplowSeeded || FMath::Abs(SnowplowDistanceM - RiderDistanceM) > 450.0)
    {
        SnowplowDistanceM = FMath::Clamp(RiderDistanceM + 92.0, 5.0, FMath::Max(10.0, RouteTotalDistanceM - 5.0));
        bSnowplowSeeded = true;
    }
    else
    {
        SnowplowDistanceM -= 6.5 * DeltaTime; // Steady oncoming pass plow pass
        if (SnowplowDistanceM < RiderDistanceM - 160.0)
        {
            SnowplowDistanceM = FMath::Clamp(RiderDistanceM + 260.0, 5.0, FMath::Max(10.0, RouteTotalDistanceM - 5.0));
        }
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(SnowplowDistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        return;
    }
    const FVector GroundCenter = Pos - Right * FMath::Max(62.0f, HalfWCm * 0.42f);
    const FQuat PlowQ = (-Fwd).Rotation().Quaternion();
    const FTransform Xf(PlowQ, GroundCenter, FVector(0.92f));
    if (SnowplowISM->GetInstanceCount() == 1)
    {
        SnowplowISM->UpdateInstanceTransform(0, Xf, false, true, true);
    }
    else
    {
        SnowplowISM->ClearInstances();
        SnowplowISM->AddInstance(Xf, false);
    }
}

void AAlpenRideLivingWorldActor::UpdatePacerCyclist(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !PacerCyclistComp) return;
    if (!bShowOtherRiders)
    {
        PacerCyclistComp->SetCyclistVisible(false);
        return;
    }

    // Gentle pacing cyclist riding ahead on the road (~1.03x rider pace when moving, or steady 25 km/h when warming up, softly rubber-banded within -30m..+135m)
    const float BaseSpeedMs = (RiderSpeedMs > 1.5f) ? FMath::Clamp(RiderSpeedMs * 1.03f, 3.0f, 16.0f) : 7.0f;
    const double GapM = PacerDistanceM - RiderDistanceM;
    float TargetSpeedMs = BaseSpeedMs;
    if (GapM > 110.0) TargetSpeedMs *= 0.80f;
    else if (GapM < 18.0) TargetSpeedMs *= 1.15f;

    PacerDistanceM += static_cast<double>(TargetSpeedMs * DeltaTime);
    if (PacerDistanceM > RouteTotalDistanceM - 10.0)
    {
        PacerDistanceM = FMath::Max(10.0, RiderDistanceM + 25.0);
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(PacerDistanceM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        PacerCyclistComp->SetCyclistVisible(false);
        return;
    }

    PacerCyclistComp->SetCyclistVisible(true);

    // Sit neatly inside the right-hand cycling strip (offset slightly from rider if side-by-side!)
    const float LatCm = FMath::Clamp(HalfWCm * 0.42f, 55.0f, 110.0f);
    const FVector BikePos = Pos + Right * LatCm + FVector(0.0, 0.0, 2.0);
    const float PacerGrade = FMath::Clamp(static_cast<float>(Fwd.Z), -0.20f, 0.20f);
    const float PacerPowerW = FMath::Clamp(190.0f + FMath::Max(0.0f, PacerGrade) * 1800.0f, 160.0f, 360.0f);
    const FString PacerPosture = (PacerGrade > 0.07f) ? TEXT("climbing") : (TargetSpeedMs > 11.5f ? TEXT("drops") : TEXT("hoods"));

    PacerCyclistComp->UpdateKinematics(
        DeltaTime,
        BikePos,
        Fwd.Rotation(),
        TargetSpeedMs,
        86.0f,
        PacerPowerW,
        PacerGrade,
        0.0f,
        PacerPosture);

    // Phase 5 Non-Winter Social Swiss Club Peloton (drafting echelon teammate + oncoming Swiss cyclist!)
    const bool bShowPeloton = bShowOtherRiders && !bSnowShelterActive && !bStormShelterActive;
    if (PelotonRiderAComp)
    {
        const double RiderADist = PacerDistanceM + 4.8;
        FVector APos, AFwd, ARight;
        float AHalfW = 250.0f;
        FString ARC, ASurf, AStr;
        double AEle = 500.0;
        if (bShowPeloton && RiderADist < RouteTotalDistanceM - 10.0 && RB->SampleRouteFrame(RiderADist, APos, AFwd, ARight, AHalfW, ARC, ASurf, AStr, AEle))
        {
            PelotonRiderAComp->SetCyclistVisible(true);
            const float ALat = FMath::Clamp(AHalfW * 0.24f, 18.0f, 70.0f);
            const float AGrade = FMath::Clamp(static_cast<float>(AFwd.Z), -0.20f, 0.20f);
            PelotonRiderAComp->UpdateKinematics(
                DeltaTime, APos + ARight * ALat + FVector(0.0, 0.0, 2.0), AFwd.Rotation(),
                TargetSpeedMs, 88.0f, PacerPowerW + 15.0f, AGrade, 0.0f, PacerPosture);
        }
        else
        {
            PelotonRiderAComp->SetCyclistVisible(false);
        }
    }

    if (PelotonRiderBComp)
    {
        if (!bShowPeloton)
        {
            PelotonRiderBComp->SetCyclistVisible(false);
        }
        else
        {
            PelotonOncomingDistM -= static_cast<double>(7.6f * DeltaTime);
            if (PelotonOncomingDistM < RiderDistanceM - 48.0 || PelotonOncomingDistM > RiderDistanceM + 260.0 || PelotonOncomingDistM < 8.0)
            {
                PelotonOncomingDistM = FMath::Clamp(RiderDistanceM + 165.0, 10.0, FMath::Max(12.0, RouteTotalDistanceM - 10.0));
            }
            FVector BPos, BFwd, BRight;
            float BHalfW = 250.0f;
            FString BRC, BSurf, BStr;
            double BEle = 500.0;
            if (RB->SampleRouteFrame(PelotonOncomingDistM, BPos, BFwd, BRight, BHalfW, BRC, BSurf, BStr, BEle))
            {
                PelotonRiderBComp->SetCyclistVisible(true);
                const float BLat = -FMath::Clamp(BHalfW * 0.44f, 65.0f, 128.0f);
                const float BGrade = FMath::Clamp(-static_cast<float>(BFwd.Z), -0.20f, 0.20f);
                PelotonRiderBComp->UpdateKinematics(
                    DeltaTime, BPos + BRight * BLat + FVector(0.0, 0.0, 2.0), (-BFwd).Rotation(),
                    7.6f, 84.0f, 210.0f, BGrade, 0.0f, TEXT("hoods"));

                // Friendly oncoming Swiss cyclist nod & wave when crossing paths within 18-26 m!
                const double OncomingGapM = PelotonOncomingDistM - RiderDistanceM;
                if (OncomingGapM > 14.0 && OncomingGapM < 25.0)
                {
                    PelotonRiderBComp->TriggerWave();
                    if (APlayerController* PC = GetWorld() ? GetWorld()->GetFirstPlayerController() : nullptr)
                    {
                        if (AAlpenRideCameraPawn* CamPawn = Cast<AAlpenRideCameraPawn>(PC->GetPawn()))
                        {
                            if (CamPawn->CyclistComp) CamPawn->CyclistComp->TriggerWave();
                        }
                    }
                }
            }
            else
            {
                PelotonRiderBComp->SetCyclistVisible(false);
            }
        }
    }
}

void AAlpenRideLivingWorldActor::SetGhostVisible(bool bVisible)
{
    if (GhostCyclistComp)
    {
        GhostCyclistComp->SetCyclistVisible(bVisible);
    }
    if (GhostBeaconMesh && GhostBeaconMesh->IsVisible() != bVisible)
    {
        GhostBeaconMesh->SetVisibility(bVisible);
    }
    if (bGhostCurrentlyVisible != bVisible)
    {
        bGhostCurrentlyVisible = bVisible;
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] PR Ghost %s (ghost=%.1fm, rider=%.1fm, speed=%.1fm/s)"),
            bVisible ? TEXT("VISIBLE") : TEXT("HIDDEN"),
            SmoothPrGhostDistM,
            RiderDistanceM,
            PrGhostSpeedMs);
    }
}

void AAlpenRideLivingWorldActor::UpdatePrGhostCyclist(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !GhostCyclistComp) return;

    if (!bShowPrGhost || TargetPrGhostDistM < 0.0 || TargetPrGhostDistM > RouteTotalDistanceM)
    {
        SetGhostVisible(false);
        return;
    }

    if (SmoothPrGhostDistM < 0.0 || FMath::Abs(TargetPrGhostDistM - SmoothPrGhostDistM) > 45.0)
    {
        SmoothPrGhostDistM = TargetPrGhostDistM;
    }
    else
    {
        SmoothPrGhostDistM = FMath::FInterpTo(SmoothPrGhostDistM, TargetPrGhostDistM, DeltaTime, 12.0);
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 250.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(SmoothPrGhostDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        SetGhostVisible(false);
        return;
    }

    const bool bInRange = FMath::Abs(SmoothPrGhostDistM - RiderDistanceM) < 1200.0;
    if (!bInRange)
    {
        SetGhostVisible(false);
        return;
    }

    SetGhostVisible(true);
    // Ride cleanly ~92-112 cm left of the player's +80 cm right-hand line so the ghost is easy to spot without clipping
    const float LatCm = -FMath::Clamp(HalfWCm * 0.14f, 12.0f, 32.0f);
    const FVector BikePos = Pos + Right * LatCm + FVector(0.0, 0.0, 2.0);
    const float GhostGrade = FMath::Clamp(static_cast<float>(Fwd.Z), -0.20f, 0.20f);
    const float GhostCadence = (PrGhostSpeedMs > 1.0f) ? FMath::Clamp(66.0f + PrGhostSpeedMs * 2.2f, 62.0f, 102.0f) : 0.0f;
    const float GhostPowerW = FMath::Clamp(150.0f + FMath::Max(0.0f, GhostGrade) * 1800.0f, 110.0f, 420.0f);
    const FString GhostPosture = (GhostGrade > 0.075f) ? TEXT("climbing") : (PrGhostSpeedMs > 11.5f ? TEXT("drops") : TEXT("hoods"));

    GhostCyclistComp->UpdateKinematics(
        DeltaTime,
        BikePos,
        Fwd.Rotation(),
        PrGhostSpeedMs,
        GhostCadence,
        GhostPowerW,
        GhostGrade,
        0.0f,
        GhostPosture);

    if (GhostBeaconMesh)
    {
        GhostBeaconTimeSec += DeltaTime;
        const float BobCm = (PrGhostSpeedMs > 0.1f) ? FMath::Sin(GhostBeaconTimeSec * 4.0f) * 6.0f : 0.0f;
        GhostBeaconMesh->SetWorldLocationAndRotation(
            BikePos + FVector(0.0, 0.0, 232.0f + BobCm),
            FRotator(45.0f, FMath::Fmod(GhostBeaconTimeSec * 85.0f, 360.0f), 45.0f));
    }
}

void AAlpenRideLivingWorldActor::UpdateWorkoutArch()
{
    if (!WorkoutArchRoot) return;
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!bWorkoutArchActive || !RB || WorkoutArchDistM < 0.0 || WorkoutArchDistM > RouteTotalDistanceM)
    {
        if (WorkoutArchRoot->IsVisible())
        {
            WorkoutArchRoot->SetVisibility(false, true);
        }
        return;
    }

    FVector Pos, Fwd, Right;
    float HalfWCm = 300.0f;
    FString RoadClass, Surface, Structure;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(WorkoutArchDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM))
    {
        WorkoutArchRoot->SetVisibility(false, true);
        return;
    }

    const FRotator ArchRot(0.0f, Fwd.Rotation().Yaw, 0.0f);
    const float WidthScale = FMath::Clamp((HalfWCm * 2.0f + 120.0f) / 720.0f, 0.72f, 1.55f);
    WorkoutArchRoot->SetWorldLocationAndRotation(Pos, ArchRot);
    WorkoutArchRoot->SetWorldScale3D(FVector(1.0f, WidthScale, 1.0f));
    if (!WorkoutArchRoot->IsVisible())
    {
        WorkoutArchRoot->SetVisibility(true, true);
    }
}

void AAlpenRideLivingWorldActor::UpdateAgriculturalProps()
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    UWorld* World = GetWorld();
    if (!RB || !World || !HayBalesISM || !VineyardRowsISM) return;

    const bool bShowHay = !bSnowShelterActive && CurrentSeasonPhase != TEXT("spring");
    const bool bShowVines = !bSnowShelterActive;
    if (bShowHay != bPrevHayVisible || bShowVines != bPrevVineVisible)
    {
        bPrevHayVisible = bShowHay;
        bPrevVineVisible = bShowVines;
        bAgriInstancesDirty = true;
    }

    if (RB->IsWaterSettled() && (bShowHay || bShowVines))
    {
        const int32 RiderSlot = FMath::FloorToInt(RiderDistanceM / 135.0);
        const int32 MaxSlot = FMath::FloorToInt(RouteTotalDistanceM / 135.0);
        int32 Traces = 0;
        FCollisionQueryParams QP(SCENE_QUERY_STAT(AlpenRideAgriGround), true, this);
        QP.bReturnPhysicalMaterial = false;

        for (int32 Slot = FMath::Max(1, RiderSlot - 1); Slot <= FMath::Min(MaxSlot - 1, RiderSlot + 4) && Traces < 2; ++Slot)
        {
            if (AgriSlotsProbed.Contains(Slot)) continue;
            if (HayBaleXforms.Num() > 48 && VineyardXforms.Num() > 64) break;

            const double SlotDistM = Slot * 135.0 + ((Slot * 37) % 29);
            FVector Pos, Fwd, Right;
            float HalfWCm = 250.0f;
            FString RoadClass, Surface, Structure;
            double EleM = 500.0;
            if (!RB->SampleRouteFrame(SlotDistM, Pos, Fwd, Right, HalfWCm, RoadClass, Surface, Structure, EleM)) continue;
            if (Structure == TEXT("tunnel") || Structure == TEXT("bridge") || EleM > 1900.0)
            {
                AgriSlotsProbed.Add(Slot);
                continue;
            }

            const float Side = ((Slot & 1) == 0) ? -1.0f : 1.0f;
            const bool bWantBarnSlot = (EleM >= 460.0 && EleM <= 1900.0 && (Slot % 4) == 2 && MaiensassXforms.Num() < 26);
            const float LatM = bWantBarnSlot ? (24.0f + ((Slot * 13) % 22)) : (13.5f + ((Slot * 17) % 14));
            const FVector Probe = Pos + Right * (Side * LatM * 100.0f);
            ++Traces;
            FHitResult Hit;
            if (!AlpenRideMath::TraceVisibleTerrain(
                    World, ACesium3DTileset::StaticClass(),
                    Probe + FVector(0.0, 0.0, 4500.0), Probe - FVector(0.0, 0.0, 4500.0),
                    Pos.Z, 1600.0, QP, Hit, true))
            {
                continue;
            }
            AgriSlotsProbed.Add(Slot);
            const int32 CenterIdx = RB->FindStationIndexNearDist(SlotDistM);
            if (RB->IsPointInOrNearWater(Hit.Location, 700.0f) || RB->IsTooCloseToAnyRoad(Hit.Location, CenterIdx, 580.0f))
            {
                continue;
            }

            const FVector Normal = Hit.ImpactNormal.GetSafeNormal();
            if (bWantBarnSlot && Normal.Z >= 0.72f)
            {
                // Face rustic Alpine Maiensaess barn cleanly down-slope / toward the road!
                const FVector FaceRoad = (-Right * Side).GetSafeNormal2D();
                MaiensassXforms.Add(FTransform(FaceRoad.Rotation(), Hit.Location - FVector(0.0, 0.0, 12.0f), FVector(0.92f + (Slot % 3) * 0.08f)));
                bAgriInstancesDirty = true;
                continue;
            }
            if (EleM > 1150.0) continue;
            const bool bWantVineyard = (EleM < 760.0) && (Normal.Z >= 0.78f && Normal.Z <= 0.965f) && ((Slot % 3) == 1);
            if (bWantVineyard && VineyardXforms.Num() < 64)
            {
                FVector Contour = FVector::CrossProduct(Normal, FVector::UpVector).GetSafeNormal();
                if (Contour.SizeSquared() < 0.01f) Contour = Fwd.GetSafeNormal2D();
                FVector UpSlope = FVector::CrossProduct(Contour, Normal).GetSafeNormal();
                const FRotator RowRot = Contour.Rotation();
                for (int32 r = 0; r < 3; ++r)
                {
                    for (int32 c = 0; c < 2; ++c)
                    {
                        const FVector Pt = Hit.Location + Contour * ((c - 0.5f) * 470.0f) + UpSlope * (r * 270.0f) - FVector(0.0, 0.0, 12.0f);
                        if (!RB->IsPointInOrNearWater(Pt, 550.0f) && !RB->IsTooCloseToAnyRoad(Pt, CenterIdx, 480.0f))
                        {
                            VineyardXforms.Add(FTransform(RowRot, Pt, FVector(1.0f)));
                        }
                    }
                }
                bAgriInstancesDirty = true;
            }
            else if (Normal.Z >= 0.88f && HayBaleXforms.Num() < 48)
            {
                const FQuat SlopeQ = FQuat::FindBetweenNormals(FVector::UpVector, FMath::Lerp(FVector::UpVector, Normal, 0.65f).GetSafeNormal());
                const int32 BaleCount = 2 + (Slot % 2);
                for (int32 b = 0; b < BaleCount; ++b)
                {
                    const uint32 H = static_cast<uint32>(Slot * 2654435761u ^ (b * 19349663u));
                    const float OffX = ((H & 0xFFu) / 255.0f - 0.5f) * 1400.0f;
                    const float OffY = (((H >> 8) & 0xFFu) / 255.0f - 0.5f) * 1100.0f;
                    const float Yaw = ((H >> 16) & 0xFFu) / 255.0f * 360.0f;
                    const FVector Pt = Hit.Location + Fwd * OffX + Right * (Side * FMath::Abs(OffY) * 0.5f) - FVector(0.0, 0.0, 8.0f);
                    if (!RB->IsPointInOrNearWater(Pt, 600.0f) && !RB->IsTooCloseToAnyRoad(Pt, CenterIdx, 520.0f))
                    {
                        const FQuat FinalQ = SlopeQ * FQuat(FVector::UpVector, FMath::DegreesToRadians(Yaw));
                        HayBaleXforms.Add(FTransform(FinalQ, Pt, FVector(0.95f + (b % 2) * 0.12f)));
                    }
                }
                bAgriInstancesDirty = true;
            }
        }
    }

    if (bAgriInstancesDirty)
    {
        bAgriInstancesDirty = false;
        HayBalesISM->ClearInstances();
        if (bShowHay && HayBaleXforms.Num() > 0) HayBalesISM->AddInstances(HayBaleXforms, false);
        VineyardRowsISM->ClearInstances();
        if (bShowVines && VineyardXforms.Num() > 0) VineyardRowsISM->AddInstances(VineyardXforms, false);
        if (MaiensassBarnsISM)
        {
            MaiensassBarnsISM->ClearInstances();
            if (MaiensassXforms.Num() > 0) MaiensassBarnsISM->AddInstances(MaiensassXforms, false);
        }
    }
}

void AAlpenRideLivingWorldActor::UpdateLakeWatercraft(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !SailboatsISM || !LakeSteamersISM) return;

    if (bSnowShelterActive || bStormShelterActive)
    {
        if (SailboatsISM->GetInstanceCount() > 0) SailboatsISM->ClearInstances();
        if (LakeSteamersISM->GetInstanceCount() > 0) LakeSteamersISM->ClearInstances();
        return;
    }

    FVector RiderPos, RiderFwd, RiderRight;
    float HalfWCm = 250.0f;
    FString RC, Surf, Str;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(RiderDistanceM, RiderPos, RiderFwd, RiderRight, HalfWCm, RC, Surf, Str, EleM)) return;

    LakeBoatRescanAccumSec += DeltaTime;
    if (RB->IsWaterSettled() && (LakeBoats.Num() == 0 || LakeBoatRescanAccumSec >= 3.5f))
    {
        LakeBoatRescanAccumSec = 0.0f;
        TArray<FVector> OpenPts;
        RB->FindOpenLakeSpawnPoints(RiderPos, 180000.0f, 3400.0f, OpenPts);
        if (OpenPts.Num() > 0 && (LakeBoats.Num() == 0 || FVector::DistSquared2D(LakeBoats[0].AnchorPos, RiderPos) > 160000.0 * 160000.0))
        {
            LakeBoats.Reset();
            // Sort by distance from rider so nearest open water gets sailboats and mid-far channel gets 1-2 steamers
            OpenPts.Sort([&](const FVector& A, const FVector& B)
            {
                return FVector::DistSquared2D(A, RiderPos) < FVector::DistSquared2D(B, RiderPos);
            });
            int32 SteamerCount = 0;
            for (int32 i = 0; i < OpenPts.Num() && LakeBoats.Num() < 14; ++i)
            {
                FLakeBoat B;
                B.AnchorPos = OpenPts[i];
                const double DistM = FVector::Dist2D(OpenPts[i], RiderPos) * 0.01;
                B.bIsSteamer = (SteamerCount < 2 && DistM >= 220.0 && (i == 3 || i == 9));
                if (B.bIsSteamer) ++SteamerCount;
                B.HeadingRad = FMath::DegreesToRadians(CurrentWindFromDeg + 55.0f + (i % 5) * 32.0f);
                B.OrbitRadiusCm = B.bIsSteamer ? 9500.0f : (3800.0f + (i % 4) * 1400.0f);
                B.SpeedCmS = B.bIsSteamer ? 340.0f : (140.0f + (i % 4) * 42.0f);
                B.PhaseRad = i * 1.15f;
                LakeBoats.Add(B);
            }
            if (LakeBoats.Num() > 0)
            {
                UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Seeded %d Swiss lake watercraft (%d steamers) on open water!"),
                    LakeBoats.Num(), SteamerCount);
            }
        }
    }

    LakeBoatUpdateAccumSec += DeltaTime;
    if (LakeBoatUpdateAccumSec < 0.05f && (SailboatsISM->GetInstanceCount() > 0 || LakeSteamersISM->GetInstanceCount() > 0))
    {
        return;
    }
    LakeBoatUpdateAccumSec = 0.0f;

    TArray<FTransform> SailX, SteamerX;
    const float HeelDeg = FMath::Clamp(3.0f + CurrentWindSpeedMs * 1.15f, 3.0f, 16.0f);
    for (const FLakeBoat& B : LakeBoats)
    {
        const float AngularRate = B.SpeedCmS / FMath::Max(1500.0f, B.OrbitRadiusCm);
        const float Ang = B.PhaseRad + WildlifeTimeSec * AngularRate;
        const FVector Offset(FMath::Cos(Ang) * B.OrbitRadiusCm, FMath::Sin(Ang) * B.OrbitRadiusCm, 0.0);
        FVector CurPos = B.AnchorPos + Offset;
        const float TanYaw = FMath::RadiansToDegrees(Ang + PI * 0.5f);
        if (!RB->IsPointInOpenLake(CurPos, B.bIsSteamer ? 3200.0f : 1800.0f))
        {
            CurPos = B.AnchorPos;
        }
        const float BobZ = FMath::Sin(WildlifeTimeSec * (B.bIsSteamer ? 0.9f : 1.7f) + B.PhaseRad) * (B.bIsSteamer ? 5.0f : 9.0f);
        const float Roll = B.bIsSteamer ? FMath::Sin(WildlifeTimeSec * 0.7f + B.PhaseRad) * 1.2f : HeelDeg;
        const FTransform Xf(FRotator(0.0f, TanYaw, Roll), CurPos + FVector(0.0, 0.0, BobZ), FVector(1.0f));
        if (B.bIsSteamer) SteamerX.Add(Xf);
        else SailX.Add(Xf);
    }

    auto SyncBoatISM = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xf)
    {
        if (Xf.Num() == 0) { if (Comp->GetInstanceCount() > 0) Comp->ClearInstances(); }
        else if (Comp->GetInstanceCount() == Xf.Num()) Comp->BatchUpdateInstancesTransforms(0, Xf, false, true, true);
        else { Comp->ClearInstances(); Comp->AddInstances(Xf, false); }
    };
    SyncBoatISM(SailboatsISM, SailX);
    SyncBoatISM(LakeSteamersISM, SteamerX);
}

void AAlpenRideLivingWorldActor::UpdateParagliders(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !ParaglidersRedISM || !ParaglidersBlueISM) return;

    const bool bGoodThermalDay = !bSnowShelterActive && !bStormShelterActive && !bFogShelterActive
        && CurrentTimeOfDayHours >= 8.0f && CurrentTimeOfDayHours <= 19.8f;
    if (!bGoodThermalDay)
    {
        if (ParaglidersRedISM->GetInstanceCount() > 0) ParaglidersRedISM->ClearInstances();
        if (ParaglidersBlueISM->GetInstanceCount() > 0) ParaglidersBlueISM->ClearInstances();
        return;
    }

    ParagliderUpdateAccumSec += DeltaTime;
    if (ParagliderUpdateAccumSec < 0.04f && ParaglidersRedISM->GetInstanceCount() > 0) return;
    ParagliderUpdateAccumSec = 0.0f;

    FVector RiderPos, RiderFwd, RiderRight;
    float HalfWCm = 250.0f;
    FString RC, Surf, Str;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(RiderDistanceM, RiderPos, RiderFwd, RiderRight, HalfWCm, RC, Surf, Str, EleM)) return;

    const FVector Fwd2D = RiderFwd.GetSafeNormal2D();
    const FVector Right2D = RiderRight.GetSafeNormal2D();
    TArray<FTransform> RedX, BlueX;
    for (int32 i = 0; i < 8; ++i)
    {
        const float Side = (i % 2 == 0) ? 1.0f : -1.0f;
        const float AheadCm = 22000.0f + (i % 4) * 14500.0f;   // 220 .. 655 m ahead in view!
        const float LatCm = Side * (9500.0f + (i % 3) * 11500.0f);
        const float AltCm = 6800.0f + (i % 4) * 3200.0f + FMath::Sin(WildlifeTimeSec * 0.22f + i * 1.4f) * 1200.0f;
        const float OrbitR = 5200.0f + (i % 3) * 2400.0f;
        const float Dir = (i % 2 == 0) ? 1.0f : -1.0f;
        const float Ang = i * 1.05f + WildlifeTimeSec * (0.14f + (i % 3) * 0.03f) * Dir;

        const FVector Center = RiderPos + Fwd2D * AheadCm + Right2D * LatCm + FVector(0.0, 0.0, AltCm);
        const FVector OrbitPos = Center + FVector(FMath::Cos(Ang) * OrbitR, FMath::Sin(Ang) * OrbitR, 0.0);
        const float TanYaw = FMath::RadiansToDegrees(Ang + (Dir > 0.0f ? PI * 0.5f : -PI * 0.5f));
        const float BankRoll = Dir * 18.0f;
        const FTransform Xf(FRotator(-3.0f, TanYaw, BankRoll), OrbitPos, FVector(1.25f));
        if ((i & 1) == 0) RedX.Add(Xf);
        else BlueX.Add(Xf);
    }

    auto SyncPG = [](UInstancedStaticMeshComponent* Comp, const TArray<FTransform>& Xf)
    {
        if (Comp->GetInstanceCount() == Xf.Num()) Comp->BatchUpdateInstancesTransforms(0, Xf, false, true, true);
        else { Comp->ClearInstances(); Comp->AddInstances(Xf, false); }
    };
    SyncPG(ParaglidersRedISM, RedX);
    SyncPG(ParaglidersBlueISM, BlueX);
}

void AAlpenRideLivingWorldActor::UpdateButterflies(float DeltaTime)
{
    AAlpenRideRoadBuilderActor* RB = CachedRoadBuilder.Get();
    if (!RB || !ButterflyISM) return;

    const bool bWarmDay = !bSnowShelterActive && !bStormShelterActive && !bFogShelterActive
        && CurrentTimeOfDayHours >= 8.5f && CurrentTimeOfDayHours <= 19.2f
        && CurrentTemperatureC >= 10.0f
        && CurrentSeasonPhase != TEXT("autumn") && CurrentSeasonPhase != TEXT("winter");
    if (!bWarmDay)
    {
        if (ButterflyISM->GetInstanceCount() > 0) ButterflyISM->ClearInstances();
        return;
    }

    ButterflyUpdateAccumSec += DeltaTime;
    if (ButterflyUpdateAccumSec < 0.035f && ButterflyISM->GetInstanceCount() > 0) return;
    ButterflyUpdateAccumSec = 0.0f;

    FVector RiderPos, RiderFwd, RiderRight;
    float HalfWCm = 250.0f;
    FString RC, Surf, Str;
    double EleM = 500.0;
    if (!RB->SampleRouteFrame(RiderDistanceM, RiderPos, RiderFwd, RiderRight, HalfWCm, RC, Surf, Str, EleM) || EleM > 1450.0)
    {
        if (ButterflyISM->GetInstanceCount() > 0) ButterflyISM->ClearInstances();
        return;
    }

    const FVector Fwd2D = RiderFwd.GetSafeNormal2D();
    const FVector Right2D = RiderRight.GetSafeNormal2D();
    TArray<FTransform> BfX;
    BfX.Reserve(24);
    for (int32 i = 0; i < 24; ++i)
    {
        const float Side = (i % 2 == 0) ? 1.0f : -1.0f;
        const float Phase = i * 1.37f;
        const float AheadCm = 480.0f + (i % 12) * 340.0f + FMath::Sin(WildlifeTimeSec * 0.9f + Phase) * 180.0f;
        const float LatCm = Side * (HalfWCm + 140.0f + (i % 5) * 165.0f + FMath::Cos(WildlifeTimeSec * 1.15f + Phase) * 130.0f);
        const float AltCm = 48.0f + (i % 4) * 36.0f + FMath::Sin(WildlifeTimeSec * 2.4f + Phase) * 28.0f;
        const FVector Pos = RiderPos + Fwd2D * AheadCm + Right2D * LatCm + FVector(0.0, 0.0, AltCm);
        const FRotator Rot(
            FMath::Sin(WildlifeTimeSec * 3.0f + Phase) * 18.0f,
            FMath::RadiansToDegrees(FMath::Atan2(Fwd2D.Y, Fwd2D.X)) + FMath::Cos(WildlifeTimeSec * 1.1f + Phase) * 55.0f,
            FMath::Sin(WildlifeTimeSec * 2.1f + Phase) * 15.0f);
        BfX.Add(FTransform(Rot, Pos, FVector(0.085f + (i % 3) * 0.015f)));
    }
    if (ButterflyISM->GetInstanceCount() == BfX.Num())
    {
        ButterflyISM->BatchUpdateInstancesTransforms(0, BfX, false, true, true);
    }
    else
    {
        ButterflyISM->ClearInstances();
        ButterflyISM->AddInstances(BfX, false);
    }
}
