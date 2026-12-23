#include "AlpenRideCyclistComponent.h"
#include "AlpenRideCyclistAnimInstance.h"
#include "AlpenRideMathHelpers.h"
#include "ProceduralMeshComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Engine/SkeletalMesh.h"
#include "Engine/StaticMesh.h"
#include "Materials/MaterialInterface.h"
#include "Materials/MaterialInstanceDynamic.h"

namespace
{
struct FMeshSectionBuf
{
    TArray<FVector> Verts;
    TArray<int32> Tris;
    TArray<FVector2D> UVs;

    void Reserve(int32 V, int32 T)
    {
        Verts.Reserve(Verts.Num() + V);
        Tris.Reserve(Tris.Num() + T);
        UVs.Reserve(UVs.Num() + V);
    }

    void AddOutwardTri(int32 A, int32 B, int32 C, const FVector& OutNormal)
    {
        const FVector Cross = FVector::CrossProduct(Verts[C] - Verts[A], Verts[B] - Verts[A]);
        if (FVector::DotProduct(Cross, OutNormal) >= 0.0)
        {
            Tris.Add(A);
            Tris.Add(B);
            Tris.Add(C);
        }
        else
        {
            Tris.Add(A);
            Tris.Add(C);
            Tris.Add(B);
        }
    }

    void AddEllipsoid(
        const FVector& Center,
        const FVector& Radii,
        const FRotator& Rot = FRotator::ZeroRotator,
        int32 Stacks = 10,
        int32 Slices = 14)
    {
        const FQuat Q = Rot.Quaternion();
        const int32 Base = Verts.Num();
        const int32 Stride = Slices + 1;

        for (int32 st = 0; st <= Stacks; ++st)
        {
            const double Phi = PI * static_cast<double>(st) / static_cast<double>(Stacks);
            const double SinP = FMath::Sin(Phi);
            const double CosP = FMath::Cos(Phi);
            for (int32 sl = 0; sl <= Slices; ++sl)
            {
                const double Th = 2.0 * PI * static_cast<double>(sl) / static_cast<double>(Slices);
                const FVector Local(SinP * FMath::Cos(Th) * Radii.X, SinP * FMath::Sin(Th) * Radii.Y, CosP * Radii.Z);
                Verts.Add(Center + Q.RotateVector(Local));
                UVs.Add(FVector2D(static_cast<double>(sl) / Slices, static_cast<double>(st) / Stacks));
            }
        }

        for (int32 st = 0; st < Stacks; ++st)
        {
            for (int32 sl = 0; sl < Slices; ++sl)
            {
                const int32 V00 = Base + st * Stride + sl;
                const int32 V10 = V00 + 1;
                const int32 V01 = V00 + Stride;
                const int32 V11 = V01 + 1;

                const FVector Out0 = ((Verts[V00] + Verts[V01] + Verts[V10]) / 3.0 - Center).GetSafeNormal();
                const FVector Out1 = ((Verts[V01] + Verts[V11] + Verts[V10]) / 3.0 - Center).GetSafeNormal();
                if (st > 0) AddOutwardTri(V00, V01, V10, Out0);
                if (st < Stacks - 1) AddOutwardTri(V01, V11, V10, Out1);
            }
        }
    }

    void AddBox(const FVector& Center, const FVector& HalfExtent, const FRotator& Rot = FRotator::ZeroRotator)
    {
        const FQuat Q = Rot.Quaternion();
        auto AddFace = [&](const FVector& N, const FVector& U, const FVector& V)
        {
            const int32 Base = Verts.Num();
            const FVector WN = Q.RotateVector(N);
            const FVector P0 = Center + Q.RotateVector((N - U - V) * HalfExtent);
            const FVector P1 = Center + Q.RotateVector((N + U - V) * HalfExtent);
            const FVector P2 = Center + Q.RotateVector((N + U + V) * HalfExtent);
            const FVector P3 = Center + Q.RotateVector((N - U + V) * HalfExtent);
            Verts.Add(P0); UVs.Add(FVector2D(0, 0));
            Verts.Add(P1); UVs.Add(FVector2D(1, 0));
            Verts.Add(P2); UVs.Add(FVector2D(1, 1));
            Verts.Add(P3); UVs.Add(FVector2D(0, 1));
            AddOutwardTri(Base, Base + 1, Base + 2, WN);
            AddOutwardTri(Base, Base + 2, Base + 3, WN);
        };
        AddFace(FVector(1, 0, 0), FVector(0, 1, 0), FVector(0, 0, 1));
        AddFace(FVector(-1, 0, 0), FVector(0, -1, 0), FVector(0, 0, 1));
        AddFace(FVector(0, 1, 0), FVector(-1, 0, 0), FVector(0, 0, 1));
        AddFace(FVector(0, -1, 0), FVector(1, 0, 0), FVector(0, 0, 1));
        AddFace(FVector(0, 0, 1), FVector(1, 0, 0), FVector(0, 1, 0));
        AddFace(FVector(0, 0, -1), FVector(1, 0, 0), FVector(0, -1, 0));
    }

    void AddTubeBetween(
        const FVector& A,
        const FVector& B,
        double RStartX,
        double RStartY,
        double REndX,
        double REndY,
        int32 Sides = 10,
        bool bCapEnds = true)
    {
        const FVector Axis = B - A;
        const double Len = Axis.Size();
        if (Len < 1e-3) return;
        const FVector Dir = Axis / Len;
        const FVector Ref = (FMath::Abs(Dir.Z) < 0.92) ? FVector::UpVector : FVector::RightVector;
        const FVector Right = FVector::CrossProduct(Ref, Dir).GetSafeNormal();
        const FVector Up = FVector::CrossProduct(Dir, Right).GetSafeNormal();

        const int32 Base = Verts.Num();
        const int32 Stride = Sides + 1;

        for (int32 ring = 0; ring <= 1; ++ring)
        {
            const FVector& C = (ring == 0) ? A : B;
            const double RX = (ring == 0) ? RStartX : REndX;
            const double RY = (ring == 0) ? RStartY : REndY;
            for (int32 s = 0; s <= Sides; ++s)
            {
                const double Ang = 2.0 * PI * static_cast<double>(s) / static_cast<double>(Sides);
                const FVector Radial = Right * (FMath::Cos(Ang) * RX) + Up * (FMath::Sin(Ang) * RY);
                Verts.Add(C + Radial);
                UVs.Add(FVector2D(static_cast<double>(s) / Sides, static_cast<double>(ring)));
            }
        }

        for (int32 s = 0; s < Sides; ++s)
        {
            const int32 V00 = Base + s;
            const int32 V10 = Base + s + 1;
            const int32 V01 = Base + Stride + s;
            const int32 V11 = Base + Stride + s + 1;
            const FVector MidCenter = 0.5 * (A + B);
            const FVector Out = ((Verts[V00] + Verts[V10] + Verts[V01] + Verts[V11]) * 0.25 - MidCenter).GetSafeNormal();
            AddOutwardTri(V00, V01, V10, Out);
            AddOutwardTri(V01, V11, V10, Out);
        }

        if (bCapEnds)
        {
            const int32 CapA = Verts.Num();
            Verts.Add(A); UVs.Add(FVector2D(0.5, 0.5));
            const int32 CapB = Verts.Num();
            Verts.Add(B); UVs.Add(FVector2D(0.5, 0.5));
            for (int32 s = 0; s < Sides; ++s)
            {
                AddOutwardTri(CapA, Base + s, Base + s + 1, -Dir);
                AddOutwardTri(CapB, Base + Stride + s, Base + Stride + s + 1, Dir);
            }
        }
    }

    void AddTubeBetween(const FVector& A, const FVector& B, double Radius, int32 Sides = 10, bool bCapEnds = true)
    {
        AddTubeBetween(A, B, Radius, Radius, Radius, Radius, Sides, bCapEnds);
    }

    /** Builds a hollow torus lying in the X-Z plane (spinning around the Y axle — ideal for 700c road wheels!). */
    void AddWheelTorus(
        const FVector& Center,
        double MajorR,
        double MinorRadialR,
        double MinorWidthR,
        int32 MajorSegs = 32,
        int32 MinorSegs = 12)
    {
        const int32 Base = Verts.Num();
        const int32 Stride = MinorSegs + 1;

        for (int32 i = 0; i <= MajorSegs; ++i)
        {
            const double U = 2.0 * PI * static_cast<double>(i) / static_cast<double>(MajorSegs);
            const double CosU = FMath::Cos(U);
            const double SinU = FMath::Sin(U);
            const FVector RingCenter = Center + FVector(CosU * MajorR, 0.0, SinU * MajorR);
            const FVector RadialDir(CosU, 0.0, SinU);

            for (int32 j = 0; j <= MinorSegs; ++j)
            {
                const double V = 2.0 * PI * static_cast<double>(j) / static_cast<double>(MinorSegs);
                const FVector Offset = RadialDir * (FMath::Cos(V) * MinorRadialR) + FVector(0.0, FMath::Sin(V) * MinorWidthR, 0.0);
                Verts.Add(RingCenter + Offset);
                UVs.Add(FVector2D(static_cast<double>(i) / MajorSegs, static_cast<double>(j) / MinorSegs));
            }
        }

        for (int32 i = 0; i < MajorSegs; ++i)
        {
            const double U = 2.0 * PI * (static_cast<double>(i) + 0.5) / static_cast<double>(MajorSegs);
            const FVector RingCenter = Center + FVector(FMath::Cos(U) * MajorR, 0.0, FMath::Sin(U) * MajorR);
            for (int32 j = 0; j < MinorSegs; ++j)
            {
                const int32 V00 = Base + i * Stride + j;
                const int32 V10 = Base + (i + 1) * Stride + j;
                const int32 V01 = V00 + 1;
                const int32 V11 = V10 + 1;
                const FVector Out = ((Verts[V00] + Verts[V10] + Verts[V01] + Verts[V11]) * 0.25 - RingCenter).GetSafeNormal();
                AddOutwardTri(V00, V01, V10, Out);
                AddOutwardTri(V01, V11, V10, Out);
            }
        }
    }

    /** Builds a thin cylindrical disc lying in the X-Z plane (centered at Center, facing +-Y) for rotors/chainrings/cassette. */
    void AddWheelDisc(const FVector& Center, double Radius, double HalfThickY, int32 Sides = 24)
    {
        AddTubeBetween(
            Center - FVector(0.0, HalfThickY, 0.0),
            Center + FVector(0.0, HalfThickY, 0.0),
            Radius, Radius, Radius, Radius, Sides, true);
    }

    struct FLoftRing
    {
        FVector Center;
        FVector AxisFwd;   // Anatomical anterior (+Z in limb local space, +X in torso local space)
        FVector AxisSide;  // Lateral (+Y)
        double RFwdPos;    // Anterior radius (+AxisFwd)
        double RFwdNeg;    // Posterior radius (-AxisFwd) — allows distinct quad vs hamstring & calf vs shin profiles!
        double RSide;      // Lateral half-width
    };

    /** Lofts a smooth organic anatomical shell across cross-sectional rings with independent anterior/posterior radii. */
    void AddLoftedShell(const TArray<FLoftRing>& Rings, int32 Sides = 14, bool bCapStart = true, bool bCapEnd = true)
    {
        const int32 NR = Rings.Num();
        if (NR < 2) return;

        const int32 Base = Verts.Num();
        const int32 Stride = Sides + 1;

        for (int32 r = 0; r < NR; ++r)
        {
            const FLoftRing& Ring = Rings[r];
            for (int32 s = 0; s <= Sides; ++s)
            {
                const double Ang = 2.0 * PI * static_cast<double>(s) / static_cast<double>(Sides);
                const double C = FMath::Cos(Ang);
                const double S = FMath::Sin(Ang);
                const double RFwd = (C >= 0.0) ? Ring.RFwdPos : Ring.RFwdNeg;
                const FVector Pt = Ring.Center + Ring.AxisFwd * (C * RFwd) + Ring.AxisSide * (S * Ring.RSide);
                Verts.Add(Pt);
                UVs.Add(FVector2D(static_cast<double>(s) / Sides, static_cast<double>(r) / static_cast<double>(NR - 1)));
            }
        }

        for (int32 r = 0; r < NR - 1; ++r)
        {
            const FVector MidC = 0.5 * (Rings[r].Center + Rings[r + 1].Center);
            for (int32 s = 0; s < Sides; ++s)
            {
                const int32 V00 = Base + r * Stride + s;
                const int32 V10 = V00 + 1;
                const int32 V01 = Base + (r + 1) * Stride + s;
                const int32 V11 = V01 + 1;
                const FVector Out = ((Verts[V00] + Verts[V10] + Verts[V01] + Verts[V11]) * 0.25 - MidC).GetSafeNormal();
                AddOutwardTri(V00, V01, V10, Out);
                AddOutwardTri(V01, V11, V10, Out);
            }
        }

        if (bCapStart)
        {
            const FVector StartDir = (Rings[0].Center - Rings[1].Center).GetSafeNormal();
            const int32 CapIdx = Verts.Num();
            Verts.Add(Rings[0].Center);
            UVs.Add(FVector2D(0.5, 0.0));
            for (int32 s = 0; s < Sides; ++s)
            {
                AddOutwardTri(CapIdx, Base + s, Base + s + 1, StartDir);
            }
        }
        if (bCapEnd)
        {
            const FVector EndDir = (Rings[NR - 1].Center - Rings[NR - 2].Center).GetSafeNormal();
            const int32 LastRow = Base + (NR - 1) * Stride;
            const int32 CapIdx = Verts.Num();
            Verts.Add(Rings[NR - 1].Center);
            UVs.Add(FVector2D(0.5, 1.0));
            for (int32 s = 0; s < Sides; ++s)
            {
                AddOutwardTri(CapIdx, LastRow + s, LastRow + s + 1, EndDir);
            }
        }
    }

    void CommitTo(UProceduralMeshComponent* Comp, int32 SectionIdx, UMaterialInterface* Mat) const
    {
        if (!Comp || Verts.Num() < 3 || Tris.Num() < 3) return;
        TArray<FVector> Normals;
        AlpenRideMath::ComputeSmoothNormals(Verts, Tris, Normals);
        TArray<FLinearColor> Colors;
        TArray<FProcMeshTangent> Tangents;
        Comp->CreateMeshSection_LinearColor(SectionIdx, Verts, Tris, Normals, UVs, Colors, Tangents, false);
        if (Mat)
        {
            Comp->SetMaterial(SectionIdx, Mat);
        }
    }
};

float ShortestAngleDeltaRad(float FromRad, float ToRad)
{
    float D = FMath::Fmod(ToRad - FromRad, 2.0f * PI);
    if (D > PI) D -= 2.0f * PI;
    if (D < -PI) D += 2.0f * PI;
    return D;
}

/**
 * Exact 2D analytical 2-bone Knee IK in the sagittal (X fwd, Z up) plane.
 * Preserves exact ThighLen & ShinLen and bends the knee naturally forward (+X).
 */
void SolveLegKneeIK_XZ(
    double HipX, double HipZ,
    double AnkleX, double AnkleZ,
    double ThighLen, double ShinLen,
    double& OutKneeX, double& OutKneeZ)
{
    const double Dx = AnkleX - HipX;
    const double Dz = AnkleZ - HipZ;
    const double RawDist = FMath::Sqrt(Dx * Dx + Dz * Dz);
    const double MaxReach = ThighLen + ShinLen - 1.2;
    const double MinReach = FMath::Abs(ThighLen - ShinLen) + 2.0;
    const double D = FMath::Clamp(RawDist, MinReach, MaxReach);

    const double InvD = (RawDist > 1e-4) ? (1.0 / RawDist) : 1.0;
    const double Ux = Dx * InvD;
    const double Uz = Dz * InvD;

    const double CosA = FMath::Clamp(
        (ThighLen * ThighLen + D * D - ShinLen * ShinLen) / (2.0 * ThighLen * D),
        -1.0, 1.0);
    const double SinA = FMath::Sqrt(FMath::Max(0.0, 1.0 - CosA * CosA));

    // Unit vector U points roughly DOWN (Uz < 0); perpendicular (-Uz, Ux) points strictly FORWARD (+X)!
    double PerpX = -Uz;
    double PerpZ = Ux;
    if (PerpX < 0.0)
    {
        PerpX = -PerpX;
        PerpZ = -PerpZ;
    }

    OutKneeX = HipX + Ux * (ThighLen * CosA) + PerpX * (ThighLen * SinA);
    OutKneeZ = HipZ + Uz * (ThighLen * CosA) + PerpZ * (ThighLen * SinA);
}

/**
 * Exact 3D 2-bone Arm IK in BikeRig space (+X forward, +Y right, +Z up).
 * Keeps hands 100% locked onto brake hoods / aero drops while bending elbows downward, slightly back & outward
 * (tucking elbows tighter inward in low aero drops).
 */
FVector SolveArmElbowIK_3D(
    const FVector& Shoulder,
    const FVector& Hand,
    float Side,
    double UpperArmLen,
    double ForearmLen,
    float DropsWeight)
{
    const FVector Delta = Hand - Shoulder;
    const double RawDist = Delta.Size();
    const double MaxReach = UpperArmLen + ForearmLen - 1.2;
    const double MinReach = FMath::Abs(UpperArmLen - ForearmLen) + 2.0;
    const double D = FMath::Clamp(RawDist, MinReach, MaxReach);
    const FVector Dir = (RawDist > 1e-4) ? (Delta / RawDist) : FVector::ForwardVector;

    const double CosA = FMath::Clamp(
        (UpperArmLen * UpperArmLen + D * D - ForearmLen * ForearmLen) / (2.0 * UpperArmLen * D),
        -1.0, 1.0);
    const double SinA = FMath::Sqrt(FMath::Max(0.0, 1.0 - CosA * CosA));

    const FVector Pole(
        -0.28,
        static_cast<double>(Side) * FMath::Lerp(0.32, 0.08, static_cast<double>(DropsWeight)),
        -0.92);
    FVector BendDir = Pole - Dir * FVector::DotProduct(Pole, Dir);
    if (!BendDir.Normalize())
    {
        BendDir = FVector(0.0, 0.0, -1.0);
    }

    return Shoulder + Dir * (UpperArmLen * CosA) + BendDir * (UpperArmLen * SinA);
}

/** Realistic 360° cycling ankling pitch (radians: + = heel down / toe up; - = heel up / toe down). */
float ComputeAnklePitchRad(float CrankTheta, float Effort, float StandWeight, float CoastWeight)
{
    // Theta: 0=12 o'clock TDC, +PI/2=3 o'clock power stroke, +PI=6 o'clock BDC, +3PI/2=9 o'clock backstroke
    const float HeelDrop = FMath::Sin(CrankTheta - 0.35f) * (0.14f + Effort * 0.08f + StandWeight * 0.06f);
    const float BasePitch = -0.10f - StandWeight * 0.06f;
    const float ActivePitch = BasePitch + HeelDrop;
    return FMath::Lerp(ActivePitch, -0.04f, CoastWeight);
}
} // namespace

UAlpenRideCyclistComponent::UAlpenRideCyclistComponent()
{
    PrimaryComponentTick.bCanEverTick = false;
    Anthro = ComputeAnthropometry(CurrentProfile.HeightCm, CurrentProfile.WeightKg);
}

FAlpenRideAnthropometry UAlpenRideCyclistComponent::ComputeAnthropometry(float InHeightCm, float InWeightKg)
{
    FAlpenRideAnthropometry A;
    A.HeightCm = FMath::Clamp(InHeightCm, 135.0f, 220.0f);
    A.WeightKg = FMath::Clamp(InWeightKg, 35.0f, 160.0f);

    const float HM = A.HeightCm * 0.01f;
    A.Bmi = FMath::Clamp(A.WeightKg / FMath::Max(1.0f, HM * HM), 15.5f, 44.0f);
    // Reference pro-endurance cyclist BMI = 22.2 kg/m^2 (~70.3 kg @ 178 cm)
    A.MassRatio = FMath::Clamp(A.Bmi / 22.2f, 0.70f, 1.90f);

    // Winter / Drillis-Contini anatomical segment lengths (cm)
    A.InseamCm = 0.472f * A.HeightCm;
    A.ThighLenCm = 0.245f * A.HeightCm;
    A.ShinLenCm = 0.236f * A.HeightCm;
    A.CleatToAnkleCm = 0.060f * A.HeightCm;
    A.ShoeLenCm = 0.148f * A.HeightCm;
    A.TorsoLenCm = 0.292f * A.HeightCm;
    A.UpperArmLenCm = 0.184f * A.HeightCm;
    A.ForearmLenCm = 0.166f * A.HeightCm;
    A.HeadScale = FMath::Pow(A.HeightCm / 178.0f, 0.45f);

    // Regional BMI-driven anatomical volume multipliers (cross-sectional radius scales ~ sqrt(MassRatio))
    A.ThighGirth = FMath::Clamp(FMath::Pow(A.MassRatio, 0.56f), 0.80f, 1.50f);
    A.CalfGirth = FMath::Clamp(FMath::Pow(A.MassRatio, 0.48f), 0.82f, 1.40f);
    A.WaistGirth = FMath::Clamp(FMath::Pow(A.MassRatio, 0.68f), 0.78f, 1.62f);
    A.ChestGirth = FMath::Clamp(FMath::Pow(A.MassRatio, 0.52f), 0.82f, 1.46f);
    A.ArmGirth = FMath::Clamp(FMath::Pow(A.MassRatio, 0.46f), 0.80f, 1.38f);
    // Natural anterior abdominal fullness above BMI 24.5 (clamped to tasteful anatomical realism)
    A.BellyDepthCm = FMath::Clamp((A.Bmi - 24.5f) * 0.48f, 0.0f, 6.5f);

    A.ShoulderHalfW = 0.106f * A.HeightCm * FMath::Pow(A.ChestGirth, 0.42f);
    A.HipHalfW = 0.056f * A.HeightCm * FMath::Pow(A.ThighGirth, 0.34f);

    // Realistic pro road bike geometry (Size 54/56 at 178 cm: reach 37.6 cm, stack 58.6 cm, stem 9.5 cm)
    A.WheelRadiusCm = 34.0f;
    A.CrankLenCm = FMath::Clamp(16.5f + (A.HeightCm - 160.0f) * 0.04f, 16.5f, 17.75f);
    // Comfort-calibrated LeMond fit (0.855 * inseam -> textbook 28°–33° BDC knee flexion across all heights!)
    A.SaddleToBBCm = 0.855f * A.InseamCm;
    A.FrameReachCm = FMath::Clamp(34.0f + (A.HeightCm - 160.0f) * 0.20f, 32.0f, 42.5f);
    A.FrameStackCm = FMath::Clamp(52.2f + (A.HeightCm - 160.0f) * 0.36f, 49.0f, 67.0f);
    A.StemLenCm = FMath::Clamp(8.0f + (A.HeightCm - 160.0f) * 0.085f, 7.6f, 11.6f);
    A.BarHalfWCm = FMath::Clamp(17.8f + (A.HeightCm - 160.0f) * 0.10f + (A.ChestGirth - 1.0f) * 3.0f, 17.2f, 23.8f);

    A.BottomBracket = FVector(-3.0f, 0.0f, 27.5f);
    A.RearAxleX = A.BottomBracket.X - 41.2f;
    A.FrontAxleX = A.BottomBracket.X + A.FrameReachCm + 18.8f;

    constexpr float SeatTubeRad = FMath::DegreesToRadians(73.5f);
    A.SaddleTop = FVector(
        A.BottomBracket.X - FMath::Cos(SeatTubeRad) * A.SaddleToBBCm,
        0.0f,
        A.BottomBracket.Z + FMath::Sin(SeatTubeRad) * A.SaddleToBBCm);

    // Slight endurance spacer stack increase for higher BMI so hip flexion stays comfortable at TDC
    const float ExtraSpacerCm = FMath::Clamp((A.Bmi - 25.0f) * 0.38f, 0.0f, 4.5f);
    A.HeadTubeTop = FVector(
        A.BottomBracket.X + A.FrameReachCm,
        0.0f,
        A.BottomBracket.Z + A.FrameStackCm + ExtraSpacerCm);

    constexpr float HeadTubeRad = FMath::DegreesToRadians(73.0f);
    const float HeadTubeLenCm = FMath::Clamp(10.5f + (A.HeightCm - 160.0f) * 0.24f, 9.5f, 22.0f);
    A.HeadTubeBot = A.HeadTubeTop + FVector(FMath::Cos(HeadTubeRad) * HeadTubeLenCm, 0.0f, -FMath::Sin(HeadTubeRad) * HeadTubeLenCm);

    // Stem extends forward and slightly up (+6 deg) from above headset spacers
    const FVector StemBase = A.HeadTubeTop + FVector(-FMath::Cos(HeadTubeRad) * 2.5f, 0.0f, FMath::Sin(HeadTubeRad) * 2.5f);
    A.BarClamp = StemBase + FVector(A.StemLenCm * 0.985f, 0.0f, A.StemLenCm * 0.17f);

    // Size & weight biomechanical kinematics modifiers
    A.UprightsOffsetDeg = FMath::Clamp((A.Bmi - 23.5f) * 0.65f, 0.0f, 9.0f);
    A.KneeTdcClearanceCm = FMath::Clamp((A.Bmi - 24.0f) * 0.22f, 0.0f, 2.8f);
    // Lighter climbers (55 kg) rock ~15% snappier; heavier riders (105 kg) rock heavier & smoother
    A.SwayInertiaScale = FMath::Clamp(FMath::Pow(72.0f / A.WeightKg, 0.28f), 0.76f, 1.18f);
    A.EyeHeightSeatedCm = FMath::Clamp(A.SaddleTop.Z + A.TorsoLenCm * 0.56f + 22.0f, 128.0f, 174.0f);

    return A;
}

void UAlpenRideCyclistComponent::CreateSubobjects(AActor* Owner, USceneComponent* ParentRoot, const FString& NamePrefix)
{
    if (!Owner || !ParentRoot) return;

    auto MakePivot = [&](const TCHAR* Suffix, USceneComponent* Parent) -> USceneComponent*
    {
        USceneComponent* C = Owner->CreateDefaultSubobject<USceneComponent>(*FString::Printf(TEXT("%s_%s"), *NamePrefix, Suffix));
        C->SetupAttachment(Parent);
        return C;
    };

    auto MakeProcMesh = [&](const TCHAR* Suffix, USceneComponent* Parent) -> UProceduralMeshComponent*
    {
        UProceduralMeshComponent* M = Owner->CreateDefaultSubobject<UProceduralMeshComponent>(*FString::Printf(TEXT("%s_%s"), *NamePrefix, Suffix));
        M->SetupAttachment(Parent);
        M->bUseAsyncCooking = false;
        M->SetCollisionEnabled(ECollisionEnabled::NoCollision);
        M->SetCastShadow(true);
        // Prevent procedural dynamic bike/rider meshes from entering HW Ray Tracing TLAS (avoids IsEvicted ensure!)
        M->bVisibleInRayTracing = false;
        return M;
    };

    RootPivot = MakePivot(TEXT("Root"), ParentRoot);
    RootPivot->SetUsingAbsoluteLocation(true);
    RootPivot->SetUsingAbsoluteRotation(true);
    RootPivot->SetVisibility(false, true);

    BikeRigPivot = MakePivot(TEXT("BikeRig"), RootPivot);
    SteerPivot = MakePivot(TEXT("SteerPivot"), BikeRigPivot);
    RearWheelPivot = MakePivot(TEXT("RearWheelPivot"), BikeRigPivot);
    FrontWheelPivot = MakePivot(TEXT("FrontWheelPivot"), SteerPivot);
    CrankPivot = MakePivot(TEXT("CrankPivot"), BikeRigPivot);
    DerailleurPivot = MakePivot(TEXT("DerailleurPivot"), BikeRigPivot);

    PelvisPivot = MakePivot(TEXT("PelvisPivot"), BikeRigPivot);
    SpinePivot = MakePivot(TEXT("SpinePivot"), PelvisPivot);
    RibcagePivot = MakePivot(TEXT("RibcagePivot"), SpinePivot);
    HeadPivot = MakePivot(TEXT("HeadPivot"), RibcagePivot);

    FrameMesh = MakeProcMesh(TEXT("FrameMesh"), BikeRigPivot);
    RearWheelMesh = MakeProcMesh(TEXT("RearWheelMesh"), RearWheelPivot);
    FrontWheelMesh = MakeProcMesh(TEXT("FrontWheelMesh"), FrontWheelPivot);
    RearSpokeBlurMesh = MakeProcMesh(TEXT("RearSpokeBlurMesh"), RearWheelPivot);
    RearSpokeBlurMesh->SetCastShadow(false);
    FrontSpokeBlurMesh = MakeProcMesh(TEXT("FrontSpokeBlurMesh"), FrontWheelPivot);
    FrontSpokeBlurMesh->SetCastShadow(false);
    DerailleurMesh = MakeProcMesh(TEXT("DerailleurMesh"), DerailleurPivot);
    DowntubeBidonMesh = MakeProcMesh(TEXT("DowntubeBidonMesh"), BikeRigPivot);
    CranksetMesh = MakeProcMesh(TEXT("CranksetMesh"), CrankPivot);
    SteerMesh = MakeProcMesh(TEXT("SteerMesh"), SteerPivot);

    // Phase 2: Rear-wheel wet/slush spray rooster-tail ISM
    RearSprayISM = Owner->CreateDefaultSubobject<UInstancedStaticMeshComponent>(
        *FString::Printf(TEXT("%s_RearSprayISM"), *NamePrefix));
    RearSprayISM->SetupAttachment(BikeRigPivot);
    RearSprayISM->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    RearSprayISM->SetCastShadow(false);
    RearSprayISM->bVisibleInRayTracing = false;
    RearSprayISM->SetVisibility(false);

    PelvisMesh = MakeProcMesh(TEXT("PelvisMesh"), PelvisPivot);
    TorsoMesh = MakeProcMesh(TEXT("TorsoMesh"), RibcagePivot);
    HeadHelmetMesh = MakeProcMesh(TEXT("HeadHelmetMesh"), HeadPivot);

    // Limb meshes live directly under BikeRigPivot and are posed by exact analytical 2-bone IK every frame!
    LeftThighMesh = MakeProcMesh(TEXT("LeftThighMesh"), BikeRigPivot);
    LeftShinMesh = MakeProcMesh(TEXT("LeftShinMesh"), BikeRigPivot);
    LeftShoeMesh = MakeProcMesh(TEXT("LeftShoeMesh"), BikeRigPivot);
    RightThighMesh = MakeProcMesh(TEXT("RightThighMesh"), BikeRigPivot);
    RightShinMesh = MakeProcMesh(TEXT("RightShinMesh"), BikeRigPivot);
    RightShoeMesh = MakeProcMesh(TEXT("RightShoeMesh"), BikeRigPivot);

    LeftUpperArmMesh = MakeProcMesh(TEXT("LeftUpperArmMesh"), BikeRigPivot);
    LeftForearmMesh = MakeProcMesh(TEXT("LeftForearmMesh"), BikeRigPivot);
    RightUpperArmMesh = MakeProcMesh(TEXT("RightUpperArmMesh"), BikeRigPivot);
    RightForearmMesh = MakeProcMesh(TEXT("RightForearmMesh"), BikeRigPivot);

    // Phase 0: Unified CC0 Skeletal Cyclist Mesh driven by UAlpenRideCyclistAnimInstance
    CyclistSkelMesh = Owner->CreateDefaultSubobject<USkeletalMeshComponent>(
        *FString::Printf(TEXT("%s_CyclistSkelMesh"), *NamePrefix));
    CyclistSkelMesh->SetupAttachment(BikeRigPivot);
    CyclistSkelMesh->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    CyclistSkelMesh->SetCastShadow(true);
    CyclistSkelMesh->bVisibleInRayTracing = false;
    CyclistSkelMesh->bPerBoneMotionBlur = false;
    CyclistSkelMesh->bReceivesDecals = false;
    CyclistSkelMesh->BoundsScale = 4.0f;
    CyclistSkelMesh->VisibilityBasedAnimTickOption = EVisibilityBasedAnimTickOption::AlwaysTickPoseAndRefreshBones;
    CyclistSkelMesh->bEnableUpdateRateOptimizations = false;
    CyclistSkelMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
    CyclistSkelMesh->SetAnimInstanceClass(UAlpenRideCyclistAnimInstance::StaticClass());
    CyclistSkelMesh->AddTickPrerequisiteActor(Owner);
}

UMaterialInstanceDynamic* UAlpenRideCyclistComponent::MakeMat(const FLinearColor& Color)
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

void UAlpenRideCyclistComponent::EnsureMaterials()
{
    if (MatCarbon) return;

    auto MakeParamPbr = [&](const TCHAR* MasterPath, const FLinearColor& Color) -> UMaterialInterface*
    {
        if (UMaterialInterface* Master = LoadObject<UMaterialInterface>(nullptr, MasterPath))
        {
            if (UMaterialInstanceDynamic* Dyn = UMaterialInstanceDynamic::Create(Master, this))
            {
                Dyn->SetVectorParameterValue(TEXT("Color"), Color);
                return Dyn;
            }
        }
        return MakeMat(Color);
    };

    MatCarbon = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_BikeCarbonFrame.M_BikeCarbonFrame"), FLinearColor(0.038f, 0.042f, 0.050f));
    MatFrameAccent = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_BikeCarbonFrame.M_BikeCarbonFrame"), ThemeFrameColor);
    FrameAccentDynMat = Cast<UMaterialInstanceDynamic>(MatFrameAccent);
    MatMetal = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_BikeChromeMetal.M_BikeChromeMetal"));
    if (!MatMetal) MatMetal = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_SwissGuardrail.M_SwissGuardrail"));
    if (!MatMetal) MatMetal = MakeMat(FLinearColor(0.76f, 0.78f, 0.82f));
    MatTire = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehTireRubber.M_VehTireRubber"));
    if (!MatTire) MatTire = MakeMat(FLinearColor(0.022f, 0.023f, 0.026f));
    MatTape = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_CockpitBarTape.M_CockpitBarTape"));
    if (!MatTape) MatTape = MakeMat(FLinearColor(0.050f, 0.053f, 0.060f));
    MatJersey = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistJersey.M_CyclistJersey"), ThemeJerseyColor);
    JerseyDynMat = Cast<UMaterialInstanceDynamic>(MatJersey);
    MatBib = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistBibs.M_CyclistBibs"), FLinearColor(0.045f, 0.048f, 0.058f));
    MatWhite = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_HelmetGloss.M_HelmetGloss"), FLinearColor(0.94f, 0.95f, 0.96f));
    HelmetDynMat = Cast<UMaterialInstanceDynamic>(MatWhite);
    MatSkin = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistSkin.M_CyclistSkin"), FLinearColor(0.76f, 0.54f, 0.42f));
    SkinDynMat = Cast<UMaterialInstanceDynamic>(MatSkin);

    MatVisor = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistVisor.M_CyclistVisor"), FLinearColor(0.04f, 0.14f, 0.32f));
    VisorDynMat = Cast<UMaterialInstanceDynamic>(MatVisor);
    if (!MatVisor) MatVisor = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehGlass.M_VehGlass"));
    if (!MatVisor) MatVisor = MakeMat(FLinearColor(0.02f, 0.04f, 0.08f));

    MatGlove = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistGlove.M_CyclistGlove"), FLinearColor(0.055f, 0.060f, 0.070f));
    MatSwissCross = bThemeSwissCross ? MatWhite : MatJersey;
    MatHair = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistHair.M_CyclistHair"), FLinearColor(0.11f, 0.075f, 0.050f));
    HairDynMat = Cast<UMaterialInstanceDynamic>(MatHair);
    MatPrGhost = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_CyclistPrGhost.M_CyclistPrGhost"));

    // Phase 1 Weather Apparel Layer Materials (Spring/Autumn Warmers, Rain Shell, Winter Thermal & Overshoes)
    MatWarmer = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistWarmer.M_CyclistWarmer"), FLinearColor(0.045f, 0.048f, 0.058f));
    WarmerDynMat = Cast<UMaterialInstanceDynamic>(MatWarmer);
    if (!MatWarmer) MatWarmer = MatBib;

    MatRainShell = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistRainShell.M_CyclistRainShell"), ThemeJerseyColor);
    RainShellDynMat = Cast<UMaterialInstanceDynamic>(MatRainShell);
    if (!MatRainShell) MatRainShell = MatWhite;

    // Deep insulated Swiss winter softshell tint matching rider's kit color
    const FLinearColor WinterColor = ThemeJerseyColor * 0.84f;
    MatWinterThermal = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistWinterThermal.M_CyclistWinterThermal"), WinterColor);
    WinterThermalDynMat = Cast<UMaterialInstanceDynamic>(MatWinterThermal);
    if (!MatWinterThermal) MatWinterThermal = MatJersey;

    MatWinterOvershoe = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_CyclistWinterOvershoe.M_CyclistWinterOvershoe"), FLinearColor(0.042f, 0.046f, 0.056f));
    if (!MatWinterOvershoe) MatWinterOvershoe = MatBib;

    MatBottle = MakeParamPbr(TEXT("/Game/AlpenRide/Materials/M_HelmetGloss.M_HelmetGloss"), FLinearColor(0.86f, 0.89f, 0.93f));
    MatScreen = MakeMat(FLinearColor(0.04f, 0.34f, 0.52f));

    // Phase 2 Mechanical Drivetrain, Wheel Motion-Blur, Radar Taillight & Tan-Wall Gravel Tire Materials
    MatTanWallTire = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_BikeTanWallTire.M_BikeTanWallTire"));
    if (!MatTanWallTire) MatTanWallTire = MatTire;

    if (UMaterialInterface* ChainMaster = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_BikeChainAnimated.M_BikeChainAnimated")))
    {
        ChainDynMat = UMaterialInstanceDynamic::Create(ChainMaster, this);
        MatChain = ChainDynMat;
    }
    if (!MatChain) MatChain = MatMetal;

    if (UMaterialInterface* BlurMaster = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_WheelSpokeBlur.M_WheelSpokeBlur")))
    {
        SpokeBlurDynMat = UMaterialInstanceDynamic::Create(BlurMaster, this);
        if (SpokeBlurDynMat) SpokeBlurDynMat->SetScalarParameterValue(TEXT("BlurOpacity"), 0.0f);
        MatSpokeBlur = SpokeBlurDynMat;
    }

    if (UMaterialInterface* TailMaster = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_BikeTaillightPulse.M_BikeTaillightPulse")))
    {
        TaillightDynMat = UMaterialInstanceDynamic::Create(TailMaster, this);
        if (TaillightDynMat) TaillightDynMat->SetScalarParameterValue(TEXT("PulseIntensity"), 1.0f);
        MatTaillight = TaillightDynMat;
    }
    if (!MatTaillight) MatTaillight = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_VehTaillight.M_VehTaillight"));
    if (!MatTaillight) MatTaillight = MakeMat(FLinearColor(1.0f, 0.04f, 0.03f));
}

UMaterialInterface* UAlpenRideCyclistComponent::GetActiveSleeveMaterial() const
{
    switch (ActiveApparelTier)
    {
    case ECyclistApparelTier::CoolSpringAutumn: return MatWarmer ? MatWarmer : MatBib;
    case ECyclistApparelTier::RainShell:        return MatRainShell ? MatRainShell : MatWhite;
    case ECyclistApparelTier::WinterThermal:    return MatWinterThermal ? MatWinterThermal : MatJersey;
    default:                                    return MatSkin;
    }
}

void UAlpenRideCyclistComponent::ApplySkeletalMaterials()
{
    if (!CyclistSkelMesh || !LoadedCyclistSkelAsset) return;

    if (bGhostHologramMode && MatPrGhost)
    {
        const int32 NumSlots = CyclistSkelMesh->GetNumMaterials();
        for (int32 i = 0; i < NumSlots; ++i)
        {
            CyclistSkelMesh->SetMaterial(i, MatPrGhost);
        }
        CyclistSkelMesh->SetCastShadow(false);
        return;
    }
    CyclistSkelMesh->SetCastShadow(true);

    auto BindSlot = [&](const FName& SlotName, UMaterialInterface* Mat)
    {
        if (!Mat) return;
        const int32 SlotIdx = CyclistSkelMesh->GetMaterialIndex(SlotName);
        if (SlotIdx != INDEX_NONE)
        {
            CyclistSkelMesh->SetMaterial(SlotIdx, Mat);
        }
    };

    // Resolve active weather-tier materials across all 14 anatomical apparel zones!
    UMaterialInterface* ActiveTorso = MatJersey;
    UMaterialInterface* ActiveArmLower = MatSkin;
    UMaterialInterface* ActiveLegLower = MatSkin;
    UMaterialInterface* ActiveNeckBuff = MatSkin;
    UMaterialInterface* ActiveShoeUpper = MatWhite;
    UMaterialInterface* ActiveSock = MatWhite;
    UMaterialInterface* ActiveCross = bThemeSwissCross ? MatWhite : MatJersey;

    switch (ActiveApparelTier)
    {
    case ECyclistApparelTier::Summer:
        break;
    case ECyclistApparelTier::CoolSpringAutumn:
        ActiveArmLower = MatWarmer;
        ActiveLegLower = MatWarmer;
        break;
    case ECyclistApparelTier::RainShell:
        ActiveTorso = MatRainShell;
        ActiveArmLower = MatRainShell;
        ActiveLegLower = MatSkin; // Wet bare legs in rain
        ActiveCross = MatRainShell; // Subtle kit bleed-through beneath frosted rain cape
        break;
    case ECyclistApparelTier::WinterThermal:
        ActiveTorso = MatWinterThermal;
        ActiveArmLower = MatWinterThermal;
        ActiveLegLower = MatWarmer; // Fleece full-length thermal bib tights
        ActiveSock = MatWarmer;     // Seamless full-length winter tights right into overshoes!
        ActiveNeckBuff = MatWarmer; // Dark fleece neck gaiter (Buff)
        ActiveShoeUpper = MatWinterOvershoe; // Neoprene winter Überschuhe
        ActiveCross = bThemeSwissCross ? MatWhite : MatWinterThermal;
        break;
    }

    BindSlot(TEXT("MatJersey"), ActiveTorso);
    BindSlot(TEXT("MatBib"), MatBib);
    BindSlot(TEXT("MatSkin"), MatSkin);
    BindSlot(TEXT("MatWhite"), MatWhite);
    BindSlot(TEXT("MatFrameAccent"), MatFrameAccent);
    BindSlot(TEXT("MatVisor"), MatVisor);
    BindSlot(TEXT("MatGlove"), MatGlove);
    BindSlot(TEXT("MatCarbon"), MatCarbon);
    BindSlot(TEXT("MatSwissCross"), ActiveCross);
    BindSlot(TEXT("MatHair"), MatHair);
    BindSlot(TEXT("MatArmLower"), ActiveArmLower);
    BindSlot(TEXT("MatLegLower"), ActiveLegLower);
    BindSlot(TEXT("MatNeckBuff"), ActiveNeckBuff);
    BindSlot(TEXT("MatShoeUpper"), ActiveShoeUpper);
    BindSlot(TEXT("MatSock"), ActiveSock);

    if (VisorDynMat)
    {
        FLinearColor VisorTint(0.04f, 0.14f, 0.32f);
        bool bForceClear = (bWeatherWantsClearLens || bInTunnel);
        if (CurrentProfile.bHasCustomAppearance)
        {
            if (CurrentProfile.EyewearTint == TEXT("blue_mirror"))
            {
                VisorTint = FLinearColor(0.04f, 0.18f, 0.48f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("ruby"))
            {
                VisorTint = FLinearColor(0.58f, 0.04f, 0.09f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("gold"))
            {
                VisorTint = FLinearColor(0.76f, 0.48f, 0.06f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("clear"))
            {
                VisorTint = FLinearColor(0.72f, 0.84f, 0.96f);
                bForceClear = true;
            }
        }
        VisorDynMat->SetVectorParameterValue(TEXT("Color"), VisorTint);
        VisorDynMat->SetScalarParameterValue(TEXT("ClearLens"), bForceClear ? 1.0f : 0.0f);
    }
}

void UAlpenRideCyclistComponent::SetWeatherState(const FAlpenRideWeatherState& Weather)
{
    CurrentTempC = Weather.TemperatureC;
    CurrentWindSpeedMs = FMath::Clamp(Weather.WindSpeedMs, 0.0f, 30.0f);
    CurrentWetness = FMath::Clamp(
        FMath::Max(Weather.Wetness, Weather.PrecipitationMmH > 0.3f ? 0.72f : (Weather.RoadClearState == TEXT("slush") ? 0.65f : 0.0f)),
        0.0f, 1.0f);

    const bool bWinter = AlpenRideIsWinterPreset(Weather.Preset)
        || Weather.SnowDepthM > 0.08f
        || Weather.SnowfallCmH > 0.25f
        || Weather.TemperatureC < 6.5f;
    const bool bRain = !bWinter && (
        Weather.Preset == TEXT("thunderstorm")
        || Weather.Preset == TEXT("alpine_rain")
        || Weather.PrecipitationMmH > 0.6f
        || Weather.Wetness > 0.55f);
    const bool bCool = !bWinter && !bRain && (
        Weather.TemperatureC < 13.5f
        || Weather.Preset == TEXT("spring_blossom")
        || Weather.Preset == TEXT("autumn_larch")
        || Weather.Preset == TEXT("valley_fog")
        || Weather.Preset == TEXT("alpine_morning"));

    ECyclistApparelTier NextTier = ECyclistApparelTier::Summer;
    if (bWinter) NextTier = ECyclistApparelTier::WinterThermal;
    else if (bRain) NextTier = ECyclistApparelTier::RainShell;
    else if (bCool) NextTier = ECyclistApparelTier::CoolSpringAutumn;

    const bool bNight = (Weather.Preset == TEXT("alpine_night"))
        || (Weather.TimeOfDayHours < 6.2f)
        || (Weather.TimeOfDayHours > 20.2f);
    const bool bNextClearLens = bNight || bRain || (Weather.Preset == TEXT("valley_fog")) || (Weather.Preset == TEXT("winter_blizzard"));

    const bool bChanged = (NextTier != WeatherComputedTier) || (bNextClearLens != bWeatherWantsClearLens);
    WeatherComputedTier = NextTier;
    bWeatherWantsClearLens = bNextClearLens;

    // Respect manual Swiss Rider Studio weather apparel override when selected!
    ECyclistApparelTier EffectiveTier = WeatherComputedTier;
    if (CurrentProfile.bHasCustomAppearance)
    {
        if (CurrentProfile.WeatherKitMode == TEXT("summer")) EffectiveTier = ECyclistApparelTier::Summer;
        else if (CurrentProfile.WeatherKitMode == TEXT("cool")) EffectiveTier = ECyclistApparelTier::CoolSpringAutumn;
        else if (CurrentProfile.WeatherKitMode == TEXT("rain")) EffectiveTier = ECyclistApparelTier::RainShell;
        else if (CurrentProfile.WeatherKitMode == TEXT("winter")) EffectiveTier = ECyclistApparelTier::WinterThermal;
    }
    const bool bTierChanged = (EffectiveTier != ActiveApparelTier) || bChanged;
    ActiveApparelTier = EffectiveTier;

    if (bTierChanged && bInitialized && bUsingSkeletalRider)
    {
        ApplySkeletalMaterials();
    }
}

void UAlpenRideCyclistComponent::SetForceHeroLod(bool bForce)
{
    if (CyclistSkelMesh)
    {
        // UE5 ForcedLodModel: 0 = Auto LOD, 1 = Force LOD0 (full detail!)
        CyclistSkelMesh->SetForcedLOD(bForce ? 1 : 0);
    }
}

void UAlpenRideCyclistComponent::SetGhostHologramMode(bool bGhost)
{
    if (bGhostHologramMode == bGhost) return;
    bGhostHologramMode = bGhost;
    if (bInitialized)
    {
        ApplySkeletalMaterials();
        if (bGhost && MatPrGhost)
        {
            UProceduralMeshComponent* BikeParts[] = { FrameMesh, RearWheelMesh, FrontWheelMesh, CranksetMesh, SteerMesh, DerailleurMesh, DowntubeBidonMesh };
            for (UProceduralMeshComponent* P : BikeParts)
            {
                if (!P) continue;
                P->SetCastShadow(false);
                const int32 NS = P->GetNumSections();
                for (int32 s = 0; s < NS; ++s) P->SetMaterial(s, MatPrGhost);
            }
        }
    }
}

void UAlpenRideCyclistComponent::SetInTunnel(bool bTunnel)
{
    if (bInTunnel == bTunnel) return;
    bInTunnel = bTunnel;
    if (VisorDynMat)
    {
        FLinearColor VisorTint(0.04f, 0.14f, 0.32f);
        bool bForceClear = (bWeatherWantsClearLens || bInTunnel);
        if (CurrentProfile.bHasCustomAppearance)
        {
            if (CurrentProfile.EyewearTint == TEXT("blue_mirror"))
            {
                VisorTint = FLinearColor(0.04f, 0.18f, 0.48f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("ruby"))
            {
                VisorTint = FLinearColor(0.58f, 0.04f, 0.09f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("gold"))
            {
                VisorTint = FLinearColor(0.76f, 0.48f, 0.06f);
                bForceClear = bInTunnel;
            }
            else if (CurrentProfile.EyewearTint == TEXT("clear"))
            {
                VisorTint = FLinearColor(0.72f, 0.84f, 0.96f);
                bForceClear = true;
            }
        }
        VisorDynMat->SetVectorParameterValue(TEXT("Color"), VisorTint);
        VisorDynMat->SetScalarParameterValue(TEXT("ClearLens"), bForceClear ? 1.0f : 0.0f);
    }
}

bool UAlpenRideCyclistComponent::GetMouthWorldLocation(FVector& OutWorldPos, FVector& OutForwardDir) const
{
    if (!bUsingSkeletalRider || !CyclistSkelMesh || !bIsVisible) return false;
    const FTransform HeadXf = CyclistSkelMesh->GetSocketTransform(TEXT("head"), RTS_World);
    const FVector BikeFwd = RootPivot ? RootPivot->GetForwardVector() : FVector::ForwardVector;
    // Mouth sits ~10 cm forward and ~6 cm above the base of the head bone (chin/lips!)
    OutWorldPos = HeadXf.GetLocation() + BikeFwd * 12.0 + FVector(0.0, 0.0, 6.5);
    OutForwardDir = BikeFwd;
    return true;
}

void UAlpenRideCyclistComponent::InitializeSkeletalRider()
{
    if (!CyclistSkelMesh) return;

    if (!LoadedCyclistSkelAsset)
    {
        LoadedCyclistSkelAsset = LoadObject<USkeletalMesh>(
            nullptr, TEXT("/Game/AlpenRide/Meshes/SK_AlpenCyclist.SK_AlpenCyclist"));
    }

    if (!LoadedCyclistSkelAsset)
    {
        bUsingSkeletalRider = false;
        CyclistSkelMesh->SetHiddenInGame(true);
        UE_LOG(LogTemp, Warning, TEXT("[AlpenRideUE5] SK_AlpenCyclist not found; falling back to procedural cyclist body."));
        return;
    }

    CyclistSkelMesh->SetSkeletalMesh(LoadedCyclistSkelAsset);
    CyclistSkelMesh->SetAnimationMode(EAnimationMode::AnimationBlueprint);
    CyclistSkelMesh->SetAnimInstanceClass(UAlpenRideCyclistAnimInstance::StaticClass());
    CyclistSkelMesh->InitAnim(true);
    CyclistSkelMesh->SetHiddenInGame(false);

    // Cache Reference Skeleton hierarchy & Component-Space rest transforms once
    const FReferenceSkeleton& RefSkel = LoadedCyclistSkelAsset->GetRefSkeleton();
    const int32 NumBones = RefSkel.GetNum();
    RefBoneParents.SetNum(NumBones);
    RefBoneLocal.SetNum(NumBones);
    RefBoneCS.SetNum(NumBones);
    WorkPoseCS.SetNum(NumBones);
    WorkPoseLocal.SetNum(NumBones);

    const TArray<FTransform>& RefPoses = RefSkel.GetRefBonePose();
    for (int32 i = 0; i < NumBones; ++i)
    {
        RefBoneParents[i] = RefSkel.GetParentIndex(i);
        RefBoneLocal[i] = RefPoses[i];
        RefBoneCS[i] = (RefBoneParents[i] == INDEX_NONE)
            ? RefBoneLocal[i]
            : (RefBoneLocal[i] * RefBoneCS[RefBoneParents[i]]);
        WorkPoseCS[i] = RefBoneCS[i];
        WorkPoseLocal[i] = RefBoneLocal[i];
    }

    auto FindIdx = [&](const TCHAR* Name) -> int32 { return RefSkel.FindBoneIndex(FName(Name)); };
    IdxRoot     = FindIdx(TEXT("root"));
    IdxPelvis   = FindIdx(TEXT("pelvis"));
    IdxSpine1   = FindIdx(TEXT("spine_01"));
    IdxSpine2   = FindIdx(TEXT("spine_02"));
    IdxSpine3   = FindIdx(TEXT("spine_03"));
    IdxNeck     = FindIdx(TEXT("neck_01"));
    IdxHead     = FindIdx(TEXT("head"));
    IdxPonytail = FindIdx(TEXT("ponytail"));
    IdxClavL    = FindIdx(TEXT("clavicle_l"));
    IdxUpArmL   = FindIdx(TEXT("upperarm_l"));
    IdxLoArmL   = FindIdx(TEXT("lowerarm_l"));
    IdxHandL    = FindIdx(TEXT("hand_l"));
    IdxIndexL   = FindIdx(TEXT("index_l"));
    IdxClavR    = FindIdx(TEXT("clavicle_r"));
    IdxUpArmR   = FindIdx(TEXT("upperarm_r"));
    IdxLoArmR   = FindIdx(TEXT("lowerarm_r"));
    IdxHandR    = FindIdx(TEXT("hand_r"));
    IdxIndexR   = FindIdx(TEXT("index_r"));
    IdxThighL   = FindIdx(TEXT("thigh_l"));
    IdxCalfL    = FindIdx(TEXT("calf_l"));
    IdxFootL    = FindIdx(TEXT("foot_l"));
    IdxToeL     = FindIdx(TEXT("toe_l"));
    IdxThighR   = FindIdx(TEXT("thigh_r"));
    IdxCalfR    = FindIdx(TEXT("calf_r"));
    IdxFootR    = FindIdx(TEXT("foot_r"));
    IdxToeR     = FindIdx(TEXT("toe_r"));

    bUsingSkeletalRider = (IdxPelvis != INDEX_NONE && IdxThighL != INDEX_NONE && IdxUpArmL != INDEX_NONE && IdxHead != INDEX_NONE);

    if (bUsingSkeletalRider)
    {
        ApplySkeletalMaterials();
        // Permanently hide & clear legacy disconnected procedural body parts
        UProceduralMeshComponent* LegacyParts[] = {
            PelvisMesh, TorsoMesh, HeadHelmetMesh,
            LeftThighMesh, LeftShinMesh, LeftShoeMesh,
            RightThighMesh, RightShinMesh, RightShoeMesh,
            LeftUpperArmMesh, LeftForearmMesh, RightUpperArmMesh, RightForearmMesh
        };
        for (UProceduralMeshComponent* P : LegacyParts)
        {
            if (P)
            {
                P->ClearAllMeshSections();
                P->SetHiddenInGame(true);
                P->SetVisibility(false);
            }
        }
        UE_LOG(LogTemp, Log, TEXT("[AlpenRideUE5] Mounted SK_AlpenCyclist (%d bones, skeletal+morph IK active)."), NumBones);
    }
}

void UAlpenRideCyclistComponent::InitializeVisuals(
    const FLinearColor& JerseyColor,
    const FLinearColor& FrameAccentColor,
    bool bShowSwissCross)
{
    ThemeJerseyColor = JerseyColor;
    ThemeFrameColor = FrameAccentColor;
    bThemeSwissCross = bShowSwissCross;
    EnsureMaterials();
    InitializeSkeletalRider();
    Anthro = ComputeAnthropometry(CurrentProfile.HeightCm, CurrentProfile.WeightKg);
    RebuildAllMeshes();
    bInitialized = true;
}

void UAlpenRideCyclistComponent::SetRiderProfile(const FAlpenRideRiderProfile& Profile)
{
    const bool bSizeChanged =
        FMath::Abs(Profile.HeightCm - CurrentProfile.HeightCm) > 0.25f ||
        FMath::Abs(Profile.WeightKg - CurrentProfile.WeightKg) > 0.25f;
    const bool bSexChanged = (Profile.Sex != CurrentProfile.Sex);
    const bool bAppChanged = Profile.bHasCustomAppearance || CurrentProfile.bHasCustomAppearance;
    CurrentProfile = Profile;

    if (Profile.bHasCustomAppearance)
    {
        ThemeJerseyColor = Profile.JerseyColor;
        ThemeFrameColor = Profile.FrameColor;
        bThemeSwissCross = Profile.bShowSwissCross;

        // Parse Bike Archetype & Wheel/Tire options from Swiss Bike Garage
        EBikeArchetype NextBike = EBikeArchetype::AeroRoad;
        if (Profile.BikeArchetype == TEXT("alpine_climber")) NextBike = EBikeArchetype::AlpineClimber;
        else if (Profile.BikeArchetype == TEXT("swiss_gravel")) NextBike = EBikeArchetype::SwissGravel;
        else if (Profile.BikeArchetype == TEXT("time_trial")) NextBike = EBikeArchetype::TimeTrial;
        const bool bWheelChanged = (Profile.WheelDepthMm != CurrentProfile.WheelDepthMm)
            || (Profile.TireSidewall != CurrentProfile.TireSidewall);
        const bool bBikeChanged = (NextBike != BikeArchetype) || bWheelChanged;
        BikeArchetype = NextBike;

        // Resolve Weather Apparel Override
        ECyclistApparelTier NextTier = WeatherComputedTier;
        if (Profile.WeatherKitMode == TEXT("summer")) NextTier = ECyclistApparelTier::Summer;
        else if (Profile.WeatherKitMode == TEXT("cool")) NextTier = ECyclistApparelTier::CoolSpringAutumn;
        else if (Profile.WeatherKitMode == TEXT("rain")) NextTier = ECyclistApparelTier::RainShell;
        else if (Profile.WeatherKitMode == TEXT("winter")) NextTier = ECyclistApparelTier::WinterThermal;
        ActiveApparelTier = NextTier;

        if (bInitialized)
        {
            if (JerseyDynMat) JerseyDynMat->SetVectorParameterValue(TEXT("Color"), ThemeJerseyColor);
            if (RainShellDynMat) RainShellDynMat->SetVectorParameterValue(TEXT("Color"), ThemeJerseyColor);
            if (WinterThermalDynMat) WinterThermalDynMat->SetVectorParameterValue(TEXT("Color"), ThemeJerseyColor * 0.84f);
            if (FrameAccentDynMat) FrameAccentDynMat->SetVectorParameterValue(TEXT("Color"), ThemeFrameColor);
            if (HelmetDynMat) HelmetDynMat->SetVectorParameterValue(TEXT("Color"), Profile.HelmetColor);
            if (SkinDynMat) SkinDynMat->SetVectorParameterValue(TEXT("Color"), Profile.SkinColor);
            if (HairDynMat) HairDynMat->SetVectorParameterValue(TEXT("Color"), Profile.HairColor);
            ApplySkeletalMaterials();
            if (bBikeChanged && !bSizeChanged)
            {
                RebuildAllMeshes();
            }
        }
    }

    if (!bSizeChanged && !bSexChanged && !bAppChanged && bInitialized) return;

    Anthro = ComputeAnthropometry(CurrentProfile.HeightCm, CurrentProfile.WeightKg);
    if (bInitialized && bSizeChanged)
    {
        RebuildAllMeshes();
    }
}

void UAlpenRideCyclistComponent::SetBikeArchetype(EBikeArchetype InArchetype)
{
    if (BikeArchetype == InArchetype && bInitialized) return;
    BikeArchetype = InArchetype;
    if (bInitialized)
    {
        RebuildAllMeshes();
    }
}

void UAlpenRideCyclistComponent::SetGearLabel(const FString& InGearLabel)
{
    int32 SepIdx = INDEX_NONE;
    if (!InGearLabel.FindChar(TEXT('x'), SepIdx) && !InGearLabel.FindChar(TEXT('X'), SepIdx))
    {
        return;
    }
    const int32 Front = FCString::Atoi(*InGearLabel.Left(SepIdx));
    const int32 Rear = FCString::Atoi(*InGearLabel.Mid(SepIdx + 1));
    if (Front >= 28 && Front <= 58) FrontChainringTeeth = Front;
    if (Rear >= 10 && Rear <= 42) RearCassetteTeeth = Rear;
}

void UAlpenRideCyclistComponent::TriggerDrink()
{
    if (State.DrinkElapsedSec < 0.0f && State.CelebrateElapsedSec < 0.0f && State.StandstillWeight < 0.4f)
    {
        State.DrinkElapsedSec = 0.0f;
        State.NextAutoDrinkSec = State.ElapsedSec + 68.0f;
    }
}

void UAlpenRideCyclistComponent::TriggerCelebrate()
{
    if (State.CelebrateElapsedSec < 0.0f && State.StandstillWeight < 0.4f)
    {
        State.DrinkElapsedSec = -1.0f; // Cancel drink cleanly if celebrating!
        State.CelebrateElapsedSec = 0.0f;
    }
}

void UAlpenRideCyclistComponent::TriggerShoulderCheck(float SideSign)
{
    if (State.ShoulderCheckTimer <= 0.0f && State.CelebrateElapsedSec < 0.0f && State.DrinkElapsedSec < 0.0f)
    {
        State.ShoulderCheckSide = (SideSign >= 0.0f) ? 1.0f : -1.0f;
        State.ShoulderCheckTimer = 1.25f;
    }
}

void UAlpenRideCyclistComponent::TriggerWave()
{
    if (State.WaveTimer <= 0.0f && State.CelebrateElapsedSec < 0.0f && State.DrinkElapsedSec < 0.0f && State.StandstillWeight < 0.4f)
    {
        State.WaveTimer = 1.35f;
    }
}

void UAlpenRideCyclistComponent::SetCyclistVisible(bool bVisible)
{
    if (!RootPivot) return;
    const bool bSkelMismatch = CyclistSkelMesh && (CyclistSkelMesh->IsVisible() != bVisible);
    if (bIsVisible != bVisible || RootPivot->IsVisible() != bVisible || bSkelMismatch)
    {
        bIsVisible = bVisible;
        RootPivot->SetVisibility(bVisible, true);
        if (CyclistSkelMesh)
        {
            CyclistSkelMesh->SetVisibility(bVisible, true);
            CyclistSkelMesh->SetHiddenInGame(!bVisible, true);
        }
    }
}

void UAlpenRideCyclistComponent::RebuildAllMeshes()
{
    if (!RootPivot) return;
    EnsureMaterials();

    // Update wheel, crank, derailleur, and steering pivot locations to exact bike-fit geometry
    if (RearWheelPivot) RearWheelPivot->SetRelativeLocation(FVector(Anthro.RearAxleX, 0.0f, Anthro.WheelRadiusCm));
    if (CrankPivot) CrankPivot->SetRelativeLocation(Anthro.BottomBracket);
    if (DerailleurPivot)
    {
        DerailleurPivot->SetRelativeLocation(FVector(Anthro.RearAxleX, 3.8f, Anthro.WheelRadiusCm - 2.0f));
    }
    if (SteerPivot)
    {
        // SteerPivot origin sits at HeadTubeTop so pure yaw rotates cleanly around the head tube!
        SteerPivot->SetRelativeLocation(Anthro.HeadTubeTop);
        SteerPivot->SetRelativeRotation(FRotator::ZeroRotator);
    }
    if (FrontWheelPivot)
    {
        FrontWheelPivot->SetRelativeLocation(
            FVector(Anthro.FrontAxleX, 0.0f, Anthro.WheelRadiusCm) - Anthro.HeadTubeTop);
    }

    BuildWheelMesh(RearWheelMesh, true);
    BuildWheelMesh(FrontWheelMesh, false);
    BuildWheelBlurDisc(RearSpokeBlurMesh);
    BuildWheelBlurDisc(FrontSpokeBlurMesh);
    BuildBikeFrameMesh();
    BuildDerailleurMesh();
    BuildDowntubeBidonMesh();
    BuildCranksetMesh();
    BuildSteerCockpitMesh();
    InitializeRearSpray();

    if (bUsingSkeletalRider && CyclistSkelMesh)
    {
        // Scale canonical 178 cm skeletal mesh uniformly to rider HeightCm -> exact zero-stretch limb lengths!
        const float ScaleH = FMath::Clamp(Anthro.HeightCm / 178.0f, 0.72f, 1.28f);
        CyclistSkelMesh->SetRelativeLocationAndRotation(FVector::ZeroVector, FRotator::ZeroRotator);
        CyclistSkelMesh->SetRelativeScale3D(FVector(ScaleH));
        ApplySkeletalMaterials();
        return;
    }

    BuildPelvisMesh();
    BuildTorsoMesh();
    BuildHeadHelmetMesh();
    BuildThighMesh(LeftThighMesh, -1.0f);
    BuildThighMesh(RightThighMesh, 1.0f);
    BuildShinMesh(LeftShinMesh, -1.0f);
    BuildShinMesh(RightShinMesh, 1.0f);
    BuildShoeMesh(LeftShoeMesh, -1.0f);
    BuildShoeMesh(RightShoeMesh, 1.0f);
    BuildUpperArmMesh(LeftUpperArmMesh, -1.0f);
    BuildUpperArmMesh(RightUpperArmMesh, 1.0f);
    BuildForearmMesh(LeftForearmMesh, -1.0f);
    BuildForearmMesh(RightForearmMesh, 1.0f);
}

void UAlpenRideCyclistComponent::BuildWheelMesh(UProceduralMeshComponent* WheelMesh, bool bIsRear)
{
    if (!WheelMesh) return;
    WheelMesh->ClearAllMeshSections();

    const double R = Anthro.WheelRadiusCm;
    FMeshSectionBuf TireBuf, RimBuf, MetalBuf;

    // Adapt tire profile, rim depth & TT solid rear carbon disc wheel to active BikeArchetype!
    const bool bIsGravel = (BikeArchetype == EBikeArchetype::SwissGravel);
    const bool bIsClimber = (BikeArchetype == EBikeArchetype::AlpineClimber);
    const bool bIsTT = (BikeArchetype == EBikeArchetype::TimeTrial);

    const double TireRad = bIsGravel ? 1.95 : (bIsClimber ? 1.32 : 1.48);
    const double TireWidth = bIsGravel ? 1.90 : (bIsClimber ? 1.28 : 1.42);
    double RimMinorR = bIsTT ? 3.1 : (bIsClimber ? 1.45 : (bIsGravel ? 1.65 : 2.55));
    if (CurrentProfile.bHasCustomAppearance)
    {
        if (CurrentProfile.WheelDepthMm == TEXT("32")) RimMinorR = 1.45;
        else if (CurrentProfile.WheelDepthMm == TEXT("50")) RimMinorR = 2.55;
        else if (CurrentProfile.WheelDepthMm == TEXT("65")) RimMinorR = 3.25;
    }
    const double RimCenterR = R - TireRad * 2.0 - RimMinorR * 0.85;

    // 1. Hollow 700c rubber road / gravel tire (outer edge touches Z = -R => ground Z = 0!)
    TireBuf.AddWheelTorus(FVector::ZeroVector, R - TireRad, TireRad, TireWidth, 36, 12);

    // 2. Carbon rim (or solid aero TT rear disc wheel!)
    RimBuf.AddWheelTorus(FVector::ZeroVector, RimCenterR, RimMinorR, bIsGravel ? 1.50 : 1.32, 36, 10);
    if (bIsTT && bIsRear)
    {
        // Solid lenticular carbon aero TT rear disc!
        RimBuf.AddWheelDisc(FVector::ZeroVector, RimCenterR - RimMinorR * 0.4, 0.95, 32);
    }

    // 3. Machined aluminum hub + flanges + 16 bladed radial/crossed spokes
    MetalBuf.AddTubeBetween(FVector(0.0, -5.2, 0.0), FVector(0.0, 5.2, 0.0), 1.65, 12, true);
    MetalBuf.AddWheelDisc(FVector(0.0, -3.4, 0.0), 2.9, 0.35, 16);
    MetalBuf.AddWheelDisc(FVector(0.0, 3.4, 0.0), 2.9, 0.35, 16);

    if (!(bIsTT && bIsRear))
    {
        const int32 NumSpokes = 16;
        for (int32 i = 0; i < NumSpokes; ++i)
        {
            const double Ang = 2.0 * PI * static_cast<double>(i) / static_cast<double>(NumSpokes);
            const double FlangeY = (i % 2 == 0) ? 3.2 : -3.2;
            const FVector HubPt(FMath::Cos(Ang) * 2.4, FlangeY, FMath::Sin(Ang) * 2.4);
            const FVector RimPt(FMath::Cos(Ang + 0.14) * (RimCenterR - RimMinorR * 0.65), 0.0, FMath::Sin(Ang + 0.14) * (RimCenterR - RimMinorR * 0.65));
            MetalBuf.AddTubeBetween(HubPt, RimPt, 0.16, 6, false);
        }
    }

    // 4. Slotted disc brake rotor on left side (-Y)
    MetalBuf.AddWheelDisc(FVector(0.0, -4.4, 0.0), bIsRear ? 7.0 : 8.0, 0.14, 22);

    // 5. Stepped 12-speed rear cassette on drive side (+Y)
    if (bIsRear)
    {
        for (int32 cog = 0; cog < 6; ++cog)
        {
            const double CogR = (bIsGravel ? 7.2 : 6.4) - cog * 0.80;
            const double CogY = 2.4 + cog * 0.44;
            MetalBuf.AddWheelDisc(FVector(0.0, CogY, 0.0), CogR, 0.12, 18);
        }
    }

    bool bUseTanWall = bIsGravel;
    if (CurrentProfile.bHasCustomAppearance)
    {
        if (CurrentProfile.TireSidewall == TEXT("tan_wall")) bUseTanWall = true;
        else if (CurrentProfile.TireSidewall == TEXT("black")) bUseTanWall = false;
    }
    TireBuf.CommitTo(WheelMesh, 0, bUseTanWall ? MatTanWallTire : MatTire);
    RimBuf.CommitTo(WheelMesh, 1, MatCarbon);
    MetalBuf.CommitTo(WheelMesh, 2, MatMetal);
}

void UAlpenRideCyclistComponent::BuildWheelBlurDisc(UProceduralMeshComponent* BlurMesh)
{
    if (!BlurMesh) return;
    BlurMesh->ClearAllMeshSections();
    if (!MatSpokeBlur) return;

    const double R = Anthro.WheelRadiusCm - 4.2;
    TArray<FVector> Verts = {
        FVector(-R, 0.0, -R),
        FVector( R, 0.0, -R),
        FVector( R, 0.0,  R),
        FVector(-R, 0.0,  R),
    };
    TArray<int32> Tris = { 0, 1, 2, 0, 2, 3 };
    TArray<FVector> Normals = { FVector(0, 1, 0), FVector(0, 1, 0), FVector(0, 1, 0), FVector(0, 1, 0) };
    TArray<FVector2D> UVs = { FVector2D(0, 0), FVector2D(1, 0), FVector2D(1, 1), FVector2D(0, 1) };
    TArray<FLinearColor> Colors;
    TArray<FProcMeshTangent> Tangents;
    BlurMesh->CreateMeshSection_LinearColor(0, Verts, Tris, Normals, UVs, Colors, Tangents, false);
    BlurMesh->SetMaterial(0, MatSpokeBlur);
}

void UAlpenRideCyclistComponent::BuildDerailleurMesh()
{
    if (!DerailleurMesh) return;
    DerailleurMesh->ClearAllMeshSections();

    FMeshSectionBuf CarbonBuf, MetalBuf;
    // Sleek Di2 / eTap rear derailleur body + long pulley cage + twin 12T jockey wheels
    CarbonBuf.AddBox(FVector(-0.4, 0.4, -1.6), FVector(1.3, 0.75, 1.8), FRotator(14.0f, 0.0f, 0.0f));
    CarbonBuf.AddTubeBetween(FVector(-0.8, 0.4, -2.5), FVector(-2.0, 0.4, -8.2), 0.75, 0.45, 0.65, 0.45, 8, true);
    MetalBuf.AddWheelDisc(FVector(-0.9, 0.4, -3.4), 1.65, 0.25, 14);
    MetalBuf.AddWheelDisc(FVector(-1.8, 0.4, -7.8), 1.85, 0.25, 14);

    CarbonBuf.CommitTo(DerailleurMesh, 0, MatCarbon);
    MetalBuf.CommitTo(DerailleurMesh, 1, MatMetal);
}

void UAlpenRideCyclistComponent::BuildDowntubeBidonMesh()
{
    if (!DowntubeBidonMesh) return;
    DowntubeBidonMesh->ClearAllMeshSections();

    // Authored centered around local origin along +Z (-9.5 cm base .. +12.5 cm nozzle!) so bottle travels cleanly in hand!
    FMeshSectionBuf BottleBuf, CapBuf;
    BottleBuf.AddTubeBetween(FVector(0.0, 0.0, -9.5), FVector(0.0, 0.0, 9.5), 3.35, 3.35, 3.15, 3.15, 14, true);
    CapBuf.AddTubeBetween(FVector(0.0, 0.0, 9.5), FVector(0.0, 0.0, 12.2), 2.85, 2.85, 1.55, 1.55, 12, true);
    BottleBuf.CommitTo(DowntubeBidonMesh, 0, MatBottle);
    CapBuf.CommitTo(DowntubeBidonMesh, 1, MatCarbon);
    DowntubeBidonMesh->SetRelativeLocationAndRotation(DowntubeBidonRestPos, DowntubeBidonRestRot);
}

void UAlpenRideCyclistComponent::InitializeRearSpray()
{
    if (bRearSprayReady || !RearSprayISM) return;
    UStaticMesh* Sphere = LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere"));
    UMaterialInterface* SprayMat = LoadObject<UMaterialInterface>(nullptr, TEXT("/Game/AlpenRide/Materials/M_TireSnowSpray.M_TireSnowSpray"));
    if (!Sphere || !SprayMat) return;

    RearSprayISM->SetStaticMesh(Sphere);
    RearSprayISM->SetMaterial(0, SprayMat);
    RearSprayISM->ClearInstances();
    TArray<FTransform> InitX;
    InitX.Reserve(8);
    for (int32 i = 0; i < 8; ++i)
    {
        InitX.Add(FTransform(FRotator::ZeroRotator, FVector(Anthro.RearAxleX - 30.0, 0.0, 10.0), FVector(0.01f)));
    }
    RearSprayISM->AddInstances(InitX, false);
    bRearSprayReady = true;
}

void UAlpenRideCyclistComponent::BuildBikeFrameMesh()
{
    if (!FrameMesh) return;
    FrameMesh->ClearAllMeshSections();

    const FVector& BB = Anthro.BottomBracket;
    const FVector& HTTop = Anthro.HeadTubeTop;
    const FVector& HTBot = Anthro.HeadTubeBot;
    const FVector& Saddle = Anthro.SaddleTop;
    const FVector RearAxle(Anthro.RearAxleX, 0.0f, Anthro.WheelRadiusCm);

    // Seat cluster sits ~14 cm below saddle top along seat-tube line
    const FVector SeatDir = (Saddle - BB).GetSafeNormal();
    const FVector SeatCluster = Saddle - SeatDir * 14.5;
    const FVector SeatStayJoin = SeatCluster - SeatDir * 7.5; // Modern dropped aero seatstays!

    FMeshSectionBuf AccentBuf, CarbonBuf, MetalBuf, BottleBuf, LightBuf, ChainBuf;

    // Archetype-tuned main triangle tube profiles (ultralight round climber vs deep Kamm aero / TT!)
    const double TubeScale = (BikeArchetype == EBikeArchetype::AlpineClimber) ? 0.78
                           : ((BikeArchetype == EBikeArchetype::TimeTrial) ? 1.24 : 1.0);
    AccentBuf.AddTubeBetween(BB, HTBot + FVector(0.0, 0.0, 2.0), 2.5 * TubeScale, 1.9, 2.6 * TubeScale, 2.0, 12, true);
    AccentBuf.AddTubeBetween(SeatCluster, HTTop - FVector(0.0, 0.0, 2.0), 1.6 * TubeScale, 1.8, 2.2 * TubeScale, 2.0, 12, true);
    AccentBuf.AddTubeBetween(HTBot, HTTop, 2.35, 2.35, 2.25, 2.25, 14, true);
    AccentBuf.AddTubeBetween(BB, SeatCluster, 2.1 * TubeScale, 1.8, 1.75 * TubeScale, 1.65, 12, true);

    // Swiss Gravel / Tremola bikepacking half-frame bag nestled cleanly underneath top tube!
    if (BikeArchetype == EBikeArchetype::SwissGravel)
    {
        const FVector BagA = FMath::Lerp(SeatCluster, HTTop, 0.16) + FVector(0.0, 0.0, -5.8);
        const FVector BagB = FMath::Lerp(SeatCluster, HTTop, 0.84) + FVector(0.0, 0.0, -4.6);
        CarbonBuf.AddTubeBetween(BagA, BagB, 4.6, 2.6, 3.8, 2.5, 10, true);
    }

    // Raw carbon rear triangle, BB shell, seatpost & sculpted racing saddle
    CarbonBuf.AddTubeBetween(BB - FVector(0.0, 4.2, 0.0), BB + FVector(0.0, 4.2, 0.0), 2.4, 14, true);
    for (const double Side : { -1.0, 1.0 })
    {
        const FVector RearDrop = RearAxle + FVector(0.0, Side * 6.5, 0.0);
        const FVector BBStay = BB + FVector(-1.5, Side * 3.4, 0.5);
        const FVector StayTop = SeatStayJoin + FVector(0.0, Side * 1.4, 0.0);
        CarbonBuf.AddTubeBetween(BBStay, RearDrop, 1.35, 1.05, 0.9, 0.85, 10, true);  // Asymmetric chainstay
        CarbonBuf.AddTubeBetween(RearDrop, StayTop, 0.8, 0.8, 0.9, 0.9, 8, true);     // Dropped aero seatstay
    }

    // Exposed D-shaped aero seatpost
    CarbonBuf.AddTubeBetween(SeatCluster, Saddle - FVector(0.0, 0.0, 2.4), 1.45, 1.2, 1.4, 1.15, 10, true);

    // Sculpted pro road saddle + metallic rails
    const FVector SaddleCenter = Saddle + FVector(1.5, 0.0, -1.2);
    CarbonBuf.AddEllipsoid(SaddleCenter + FVector(-3.5, 0.0, 0.0), FVector(9.5, 7.2, 1.6), FRotator(2.0f, 0.0f, 0.0f), 8, 14);
    CarbonBuf.AddEllipsoid(SaddleCenter + FVector(6.5, 0.0, 0.2), FVector(9.0, 3.0, 1.4), FRotator(0.0f, 0.0f, 0.0f), 8, 12);
    for (const double Side : { -1.0, 1.0 })
    {
        MetalBuf.AddTubeBetween(
            SaddleCenter + FVector(-6.0, Side * 2.1, -1.8),
            SaddleCenter + FVector(7.0, Side * 2.1, -1.8),
            0.35, 6, true);
    }

    // Carbon bottle cages + Seat-tube reserve bidon (Downtube primary bidon lives on animated DowntubeBidonMesh!)
    const FVector DTDir = (HTBot - BB).GetSafeNormal();
    const FVector DTUp = FVector(-DTDir.Z, 0.0, DTDir.X);
    // Downtube carbon cage cradle (always stays on bike even when rider lifts bidon to drink!)
    const FVector CageBase = BB + DTDir * 13.5 + DTUp * 3.0;
    CarbonBuf.AddTubeBetween(CageBase, CageBase + DTDir * 16.5, 0.7, 0.7, 0.7, 0.7, 8, true);
    CarbonBuf.AddTubeBetween(CageBase + DTDir * 2.0 + DTUp * 3.2, CageBase + DTDir * 14.0 + DTUp * 3.6, 0.55, 3.6, 0.55, 3.6, 8, false);

    // Cache exact downtube bidon rest transform for Phase 3 animated drinking!
    DowntubeBidonRestPos = BB + DTDir * 23.5 + DTUp * 5.2;
    DowntubeBidonRestRot = FRotationMatrix::MakeFromZX(DTDir, DTUp).Rotator();

    const FVector STUp = FVector(SeatDir.Z, 0.0, -SeatDir.X);
    const FVector Bot2A = BB + SeatDir * 13.5 + STUp * 5.2;
    const FVector Bot2B = Bot2A + SeatDir * 18.0;
    BottleBuf.AddTubeBetween(Bot2A, Bot2B, 3.3, 3.3, 3.1, 3.1, 12, true);
    CarbonBuf.AddTubeBetween(Bot2B, Bot2B + SeatDir * 2.6, 2.8, 2.8, 1.5, 1.5, 10, true);

    // Animated UV-scrolling tensioned drivetrain chain (upper & lower runs) on drive side (+Y)
    const FVector ChainringTop = BB + FVector(0.0, 4.6, 9.8);
    const FVector ChainringBot = BB + FVector(0.0, 4.6, -9.8);
    const FVector CassetteTop = RearAxle + FVector(0.0, 4.2, 4.4);
    const FVector DerailleurBot = RearAxle + FVector(-1.8, 4.2, -9.6);
    ChainBuf.AddTubeBetween(CassetteTop, ChainringTop, 0.42, 0.30, 0.42, 0.30, 6, false);
    ChainBuf.AddTubeBetween(ChainringBot, DerailleurBot, 0.42, 0.30, 0.42, 0.30, 6, false);

    // Seatpost rear blinking radar safety taillight
    const FVector LightPos = SeatCluster + SeatDir * 4.5 + FVector(-2.1, 0.0, 0.0);
    LightBuf.AddBox(LightPos, FVector(0.8, 1.1, 2.2), FRotator(-16.0f, 0.0f, 0.0f));

    AccentBuf.CommitTo(FrameMesh, 0, MatFrameAccent);
    CarbonBuf.CommitTo(FrameMesh, 1, MatCarbon);
    MetalBuf.CommitTo(FrameMesh, 2, MatMetal);
    BottleBuf.CommitTo(FrameMesh, 3, MatBottle);
    LightBuf.CommitTo(FrameMesh, 4, MatTaillight);
    ChainBuf.CommitTo(FrameMesh, 5, MatChain);
}

void UAlpenRideCyclistComponent::BuildCranksetMesh()
{
    if (!CranksetMesh) return;
    CranksetMesh->ClearAllMeshSections();

    const double CrankR = Anthro.CrankLenCm;
    FMeshSectionBuf CarbonBuf, MetalBuf;

    // 52T aero 4-arm spider + toothed outer chainring + 36T inner ring on drive side (+Y)
    MetalBuf.AddWheelDisc(FVector(0.0, 4.6, 0.0), 10.4, 0.22, 28);
    MetalBuf.AddWheelDisc(FVector(0.0, 3.8, 0.0), 7.4, 0.18, 22);
    for (int32 arm = 0; arm < 4; ++arm)
    {
        const double Ang = PI * 0.25 + arm * (PI * 0.5);
        CarbonBuf.AddTubeBetween(
            FVector(0.0, 4.9, 0.0),
            FVector(FMath::Cos(Ang) * 8.6, 4.9, FMath::Sin(Ang) * 8.6),
            1.2, 0.45, 0.9, 0.4, 8, true);
    }

    // Forged aero crank arms: Right arm points +Z (12 o'clock at Theta=0), Left arm points -Z (6 o'clock at Theta=0)!
    // Rotating CrankPivot by Pitch = -Deg(Theta) maps +Z -> +X (12 -> 3 o'clock forward!), matching pedal IK exactly!
    CarbonBuf.AddTubeBetween(FVector(0.0, 6.2, 0.0), FVector(0.0, 7.6, CrankR), 1.65, 0.72, 1.15, 0.65, 10, true);
    CarbonBuf.AddTubeBetween(FVector(0.0, -6.2, 0.0), FVector(0.0, -7.6, -CrankR), 1.65, 0.72, 1.15, 0.65, 10, true);

    // Pedal spindles extending outward at exact +-CrankR
    MetalBuf.AddTubeBetween(FVector(0.0, 7.2, CrankR), FVector(0.0, 12.6, CrankR), 0.55, 8, true);
    MetalBuf.AddTubeBetween(FVector(0.0, -7.2, -CrankR), FVector(0.0, -12.6, -CrankR), 0.55, 8, true);

    CarbonBuf.CommitTo(CranksetMesh, 0, MatCarbon);
    MetalBuf.CommitTo(CranksetMesh, 1, MatMetal);
}

void UAlpenRideCyclistComponent::BuildSteerCockpitMesh()
{
    if (!SteerMesh) return;
    SteerMesh->ClearAllMeshSections();

    // All coordinates here are local to SteerPivot (origin = Anthro.HeadTubeTop)
    const FVector Origin = Anthro.HeadTubeTop;
    const FVector ForkCrown = Anthro.HeadTubeBot - Origin;
    const FVector FrontAxle = FVector(Anthro.FrontAxleX, 0.0f, Anthro.WheelRadiusCm) - Origin;
    const FVector StemBase = FVector(-0.7, 0.0, 2.4);
    const FVector BarC = Anthro.BarClamp - Origin;
    const double HalfW = Anthro.BarHalfWCm;

    FMeshSectionBuf CarbonBuf, TapeBuf, MetalBuf, ScreenBuf;

    // Bladed aero carbon fork legs + crown
    CarbonBuf.AddTubeBetween(ForkCrown + FVector(0.0, -4.5, 0.0), ForkCrown + FVector(0.0, 4.5, 0.0), 2.1, 10, true);
    for (const double Side : { -1.0, 1.0 })
    {
        CarbonBuf.AddTubeBetween(
            ForkCrown + FVector(0.0, Side * 4.2, -0.5),
            FrontAxle + FVector(0.0, Side * 5.2, 0.0),
            2.1, 0.9, 1.35, 0.75, 10, true);
    }

    // Headset spacers + integrated aero stem
    CarbonBuf.AddTubeBetween(FVector::ZeroVector, StemBase, 2.1, 12, true);
    CarbonBuf.AddTubeBetween(StemBase, BarC, 1.8, 1.6, 1.7, 1.5, 10, true);

    // Out-front aero GPS head-unit (Garmin Edge / Wahoo style)
    const FVector GpsPos = BarC + FVector(7.2, 0.0, 1.5);
    CarbonBuf.AddTubeBetween(BarC, GpsPos - FVector(2.0, 0.0, 0.4), 0.7, 8, true);
    CarbonBuf.AddBox(GpsPos, FVector(4.2, 2.8, 0.75), FRotator(16.0f, 0.0f, 0.0f));
    ScreenBuf.AddBox(GpsPos + FVector(-0.15, 0.0, 0.72), FVector(3.4, 2.2, 0.18), FRotator(16.0f, 0.0f, 0.0f));

    // Flat-top aero drop handlebar + smooth curved C-shaped drops (or flared gravel drops / TT aero extensions!)
    const double GravelFlare = (BikeArchetype == EBikeArchetype::SwissGravel) ? 3.5 : 0.0;
    TapeBuf.AddTubeBetween(BarC + FVector(0.0, -HalfW, 0.0), BarC + FVector(0.0, HalfW, 0.0), 1.45, 1.15, 1.45, 1.15, 12, true);
    for (const double Side : { -1.0, 1.0 })
    {
        const FVector P0 = BarC + FVector(0.0, Side * HalfW, 0.0);
        const FVector P1 = BarC + FVector(6.5, Side * HalfW, 0.3);
        const FVector P2 = BarC + FVector(10.8, Side * (HalfW + GravelFlare * 0.3), -2.5);
        const FVector P3 = BarC + FVector(10.6, Side * (HalfW + GravelFlare * 0.7), -9.2);
        const FVector P4 = BarC + FVector(5.2, Side * (HalfW + GravelFlare), -13.2);
        const FVector P5 = BarC + FVector(-1.8, Side * (HalfW + GravelFlare), -13.4);
        TapeBuf.AddTubeBetween(P0, P1, 1.32, 10, true);
        TapeBuf.AddTubeBetween(P1, P2, 1.30, 10, true);
        TapeBuf.AddTubeBetween(P2, P3, 1.28, 10, true);
        TapeBuf.AddTubeBetween(P3, P4, 1.26, 10, true);
        TapeBuf.AddTubeBetween(P4, P5, 1.25, 10, true);

        const FVector HoodBase = BarC + FVector(9.2, Side * HalfW, 1.8);
        const FVector HoodPeak = BarC + FVector(12.2, Side * HalfW, 6.2);
        CarbonBuf.AddTubeBetween(HoodBase, HoodPeak, 2.0, 1.65, 1.5, 1.4, 10, true);
        MetalBuf.AddTubeBetween(HoodPeak + FVector(1.5, 0.0, -2.0), BarC + FVector(12.8, Side * (HalfW - 0.5), -8.8), 0.55, 0.38, 0.45, 0.32, 8, true);

        // Aero TT Clip-On Extensions + Riser Stalks + Elevated Elbow Armrest Pads (BMC Timemachine / Speedmax style!)
        if (BikeArchetype == EBikeArchetype::TimeTrial)
        {
            const FVector RiserBot = BarC + FVector(0.0, Side * 9.5, 0.8);
            const FVector PadPos = BarC + FVector(-0.5, Side * 9.5, 7.0);
            CarbonBuf.AddTubeBetween(RiserBot, PadPos - FVector(0.0, 0.0, 0.6), 1.45, 1.15, 1.45, 1.15, 8, true);
            CarbonBuf.AddBox(PadPos, FVector(4.8, 3.4, 0.95), FRotator(6.0f, 0.0f, 0.0f));
            const FVector ExtA = BarC + FVector(0.0, Side * 8.6, 6.2);
            const FVector ExtB = BarC + FVector(18.5, Side * 7.6, 8.2);
            const FVector ExtC = BarC + FVector(28.5, Side * 6.6, 13.6);
            CarbonBuf.AddTubeBetween(ExtA, ExtB, 1.15, 10, true);
            TapeBuf.AddTubeBetween(ExtB, ExtC, 1.12, 10, true);
        }
    }

    CarbonBuf.CommitTo(SteerMesh, 0, MatCarbon);
    TapeBuf.CommitTo(SteerMesh, 1, MatTape);
    MetalBuf.CommitTo(SteerMesh, 2, MatMetal);
    ScreenBuf.CommitTo(SteerMesh, 3, MatScreen);
}

void UAlpenRideCyclistComponent::BuildPelvisMesh()
{
    if (!PelvisMesh) return;
    PelvisMesh->ClearAllMeshSections();

    const double HW = Anthro.HipHalfW;
    const double WG = Anthro.WaistGirth;
    const double TG = Anthro.ThighGirth;

    FMeshSectionBuf BibBuf;
    // Sculpted anatomical glutes & pelvis in matte-black cycling bib shorts
    BibBuf.AddEllipsoid(FVector(0.0, 0.0, 0.5), FVector(10.8 * WG, HW * 1.18 + 3.5 * TG, 8.8 * TG), FRotator(-14.0f, 0.0f, 0.0f), 10, 16);
    for (const double Side : { -1.0, 1.0 })
    {
        // Sculpted gluteus maximus & hip trochanter contour
        BibBuf.AddEllipsoid(FVector(-3.6, Side * HW * 0.62, -0.8), FVector(7.8 * TG, 6.8 * TG, 7.6 * TG), FRotator::ZeroRotator, 10, 14);
        BibBuf.AddEllipsoid(FVector(1.2, Side * HW, -2.2), FVector(6.8 * TG, 5.4 * TG, 6.8 * TG), FRotator::ZeroRotator, 8, 12);
    }
    BibBuf.CommitTo(PelvisMesh, 0, MatBib);
}

void UAlpenRideCyclistComponent::BuildTorsoMesh()
{
    if (!TorsoMesh) return;
    TorsoMesh->ClearAllMeshSections();

    // RibcagePivot local space: +Z up along spine, +X toward chest/front, -X toward arched back, +Y right.
    // SpinePivot sits at PelvisPivot + (0, 0, 4); RibcagePivot sits at SpinePivot + (0, 0, 0).
    // Torso spans Z = 0 .. TorsoLenCm (arched forward gracefully in natural cycling flexion!)
    const double TL = Anthro.TorsoLenCm;
    const double WG = Anthro.WaistGirth;
    const double CG = Anthro.ChestGirth;
    const double SW = Anthro.ShoulderHalfW;
    const double Belly = Anthro.BellyDepthCm;

    FMeshSectionBuf JerseyBuf, BibTrimBuf, WhiteBuf;

    // 10-ring anatomically sculpted cyclist torso (waist -> abdomen -> lower ribs -> lats/chest -> trapezius/collar)
    TArray<FMeshSectionBuf::FLoftRing> Rings;
    Rings.Reserve(10);
    struct FTorsoProfile { double T; double ArchX; double RFwd; double RBack; double RSide; };
    const FTorsoProfile Prof[10] = {
        { 0.00,  0.0, 9.5 * WG,                  8.5 * WG,  (Anthro.HipHalfW + 3.0) * WG },
        { 0.14,  1.2, 10.6 * WG + Belly * 0.75,  8.8 * WG,  12.4 * WG },
        { 0.28,  2.2, 11.4 * WG + Belly,         9.2 * WG,  13.2 * WG },
        { 0.44,  2.6, 11.8 * CG + Belly * 0.55,  9.8 * CG,  14.8 * CG },
        { 0.60,  2.4, 12.6 * CG,                10.4 * CG,  16.6 * CG },
        { 0.74,  1.6, 12.2 * CG,                10.2 * CG,  SW * 0.96 },
        { 0.86,  0.6, 10.2 * CG,                 9.0 * CG,  SW * 0.98 },
        { 0.94, -0.4,  7.6 * CG,                 6.8 * CG,  SW * 0.62 },
        { 0.99, -0.8,  5.6 * CG,                 5.4 * CG,  6.2 * CG },
        { 1.03, -1.0,  4.8 * CG,                 4.8 * CG,  5.2 * CG },
    };

    for (int32 i = 0; i < 10; ++i)
    {
        FMeshSectionBuf::FLoftRing R;
        R.Center = FVector(Prof[i].ArchX, 0.0, Prof[i].T * TL);
        R.AxisFwd = FVector(1.0, 0.0, 0.0);
        R.AxisSide = FVector(0.0, 1.0, 0.0);
        R.RFwdPos = Prof[i].RFwd;
        R.RFwdNeg = Prof[i].RBack;
        R.RSide = Prof[i].RSide;
        Rings.Add(R);
    }
    JerseyBuf.AddLoftedShell(Rings, 18, true, true);

    // Sleek anatomical deltoid caps tucked naturally into the shoulder slope (zero protruding "shoulder pads"!)
    for (const double Side : { -1.0, 1.0 })
    {
        JerseyBuf.AddEllipsoid(
            FVector(0.8, Side * (SW * 0.87), TL * 0.805),
            FVector(5.1 * Anthro.ArmGirth, 4.7 * Anthro.ArmGirth, 4.9 * Anthro.ArmGirth),
            FRotator(0.0f, 0.0f, static_cast<float>(Side * 14.0)), 8, 12);
    }

    // Black aero jersey collar + subtle jersey-colored 3 rear cycling pockets with crisp dark top piping
    BibTrimBuf.AddTubeBetween(
        FVector(-0.8, 0.0, TL * 0.96),
        FVector(-1.2, 0.0, TL * 1.04),
        5.5 * CG, 6.2 * CG, 5.2 * CG, 5.8 * CG, 14, true);

    for (int32 p = -1; p <= 1; ++p)
    {
        const double PY = p * 4.4 * WG;
        const FVector PocketCenter(1.5 - 9.0 * WG, PY, TL * 0.22);
        JerseyBuf.AddBox(PocketCenter, FVector(0.75, 2.0 * WG, 4.2), FRotator(4.0f, 0.0f, 0.0f));
        BibTrimBuf.AddBox(PocketCenter + FVector(-0.25, 0.0, 4.0), FVector(0.6, 2.02 * WG, 0.45), FRotator(4.0f, 0.0f, 0.0f));
    }

    // Crisp Swiss national white cross flush on the arched upper back (or clean alpine stripe for pacer)
    const double BackX = -(10.3 * CG) + 1.8;
    if (bThemeSwissCross)
    {
        const FVector CrossC(BackX, 0.0, TL * 0.65);
        WhiteBuf.AddBox(CrossC, FVector(0.85, 2.2, 7.2), FRotator(-6.0f, 0.0f, 0.0f));
        WhiteBuf.AddBox(CrossC, FVector(0.85, 7.2, 2.2), FRotator(-6.0f, 0.0f, 0.0f));
    }
    else
    {
        const FVector StripeC(BackX, 0.0, TL * 0.64);
        WhiteBuf.AddBox(StripeC, FVector(0.85, 11.5 * CG, 2.6), FRotator(-6.0f, 0.0f, 0.0f));
    }

    JerseyBuf.CommitTo(TorsoMesh, 0, MatJersey);
    BibTrimBuf.CommitTo(TorsoMesh, 1, MatBib);
    WhiteBuf.CommitTo(TorsoMesh, 2, MatWhite);
}

void UAlpenRideCyclistComponent::BuildHeadHelmetMesh()
{
    if (!HeadHelmetMesh) return;
    HeadHelmetMesh->ClearAllMeshSections();

    const double HS = Anthro.HeadScale;
    FMeshSectionBuf SkinBuf, HelmetWhiteBuf, HelmetAccentBuf, DarkBuf;

    // Tapered muscular neck (0 .. +8 cm) + sculpted cranium/jaw/nose/ears
    SkinBuf.AddTubeBetween(FVector(0.0, 0.0, -1.0), FVector(1.5 * HS, 0.0, 8.2 * HS), 4.8 * HS, 4.6 * HS, 4.3 * HS, 4.1 * HS, 12, true);
    SkinBuf.AddEllipsoid(FVector(2.8 * HS, 0.0, 14.5 * HS), FVector(9.6 * HS, 7.8 * HS, 10.6 * HS), FRotator(8.0f, 0.0f, 0.0f), 12, 16);
    SkinBuf.AddEllipsoid(FVector(5.4 * HS, 0.0, 9.8 * HS), FVector(6.8 * HS, 5.4 * HS, 5.0 * HS), FRotator(16.0f, 0.0f, 0.0f), 8, 12); // Jaw/chin
    for (const double Side : { -1.0, 1.0 })
    {
        SkinBuf.AddEllipsoid(FVector(1.2 * HS, Side * 7.8 * HS, 13.8 * HS), FVector(1.8 * HS, 1.1 * HS, 2.8 * HS), FRotator::ZeroRotator, 6, 8);
    }

    // Streamlined pro aero road helmet (rounded front brow + tapered aerodynamic Kamm tail!)
    HelmetWhiteBuf.AddEllipsoid(FVector(0.8 * HS, 0.0, 19.6 * HS), FVector(14.5 * HS, 9.8 * HS, 7.8 * HS), FRotator(-12.0f, 0.0f, 0.0f), 12, 18);
    HelmetWhiteBuf.AddEllipsoid(FVector(-6.8 * HS, 0.0, 21.4 * HS), FVector(9.5 * HS, 6.2 * HS, 4.6 * HS), FRotator(-18.0f, 0.0f, 0.0f), 10, 14);
    // Swiss accent center aero spine
    HelmetAccentBuf.AddEllipsoid(FVector(0.2 * HS, 0.0, 20.5 * HS), FVector(14.0 * HS, 2.7 * HS, 7.5 * HS), FRotator(-12.0f, 0.0f, 0.0f), 10, 12);

    // Recessed dark aero vents + rear retention cradle + Y-chinstrap + wraparound mirror cycling sunglasses
    for (const double Side : { -1.0, 1.0 })
    {
        DarkBuf.AddBox(FVector(6.8 * HS, Side * 4.8 * HS, 22.8 * HS), FVector(3.4 * HS, 1.3 * HS, 1.0 * HS), FRotator(18.0f, Side * 14.0f, 0.0f));
        DarkBuf.AddBox(FVector(-4.2 * HS, Side * 4.5 * HS, 22.4 * HS), FVector(3.8 * HS, 1.2 * HS, 0.9 * HS), FRotator(-22.0f, -Side * 10.0f, 0.0f));
        // Helmet chinstrap
        DarkBuf.AddTubeBetween(FVector(1.5 * HS, Side * 8.1 * HS, 15.8 * HS), FVector(4.4 * HS, Side * 3.8 * HS, 7.2 * HS), 0.45 * HS, 6, true);
        // Glasses temples
        DarkBuf.AddTubeBetween(FVector(10.8 * HS, Side * 7.6 * HS, 15.2 * HS), FVector(1.6 * HS, Side * 8.1 * HS, 15.4 * HS), 0.55 * HS, 6, true);
    }
    // Wraparound curved sports visor lens
    DarkBuf.AddEllipsoid(FVector(11.0 * HS, 0.0, 14.8 * HS), FVector(3.4 * HS, 7.9 * HS, 2.8 * HS), FRotator::ZeroRotator, 8, 14);
    // Rear retention dial cradle
    DarkBuf.AddTubeBetween(FVector(-6.4 * HS, -5.2 * HS, 13.8 * HS), FVector(-6.4 * HS, 5.2 * HS, 13.8 * HS), 0.9 * HS, 8, true);

    SkinBuf.CommitTo(HeadHelmetMesh, 0, MatSkin);
    HelmetWhiteBuf.CommitTo(HeadHelmetMesh, 1, MatWhite);
    HelmetAccentBuf.CommitTo(HeadHelmetMesh, 2, MatFrameAccent);
    DarkBuf.CommitTo(HeadHelmetMesh, 3, MatVisor);
}

void UAlpenRideCyclistComponent::BuildThighMesh(UProceduralMeshComponent* Mesh, float Side)
{
    if (!Mesh) return;
    Mesh->ClearAllMeshSections();

    // Authored along +X from Hip (0) -> Knee (ThighLenCm), with +Z = anterior (quadriceps front!) and +Y = lateral
    const double L = Anthro.ThighLenCm;
    const double TG = Anthro.ThighGirth;

    FMeshSectionBuf BibBuf, SkinBuf;

    // Upper 68% covered by matte-black pro cycling bib shorts (sculpted quadriceps front + hamstring back)
    TArray<FMeshSectionBuf::FLoftRing> BibRings;
    struct FLimbProf { double T; double RFwd; double RBack; double RSide; };
    const FLimbProf BibP[6] = {
        { 0.00, 7.4 * TG, 7.8 * TG, 7.2 * TG },
        { 0.16, 8.2 * TG, 7.9 * TG, 7.4 * TG },
        { 0.34, 8.4 * TG, 7.4 * TG, 7.1 * TG },
        { 0.52, 7.6 * TG, 6.6 * TG, 6.4 * TG },
        { 0.66, 6.8 * TG, 5.8 * TG, 5.8 * TG },
        { 0.70, 6.6 * TG, 5.6 * TG, 5.6 * TG },
    };
    for (int32 i = 0; i < 6; ++i)
    {
        BibRings.Add({ FVector(BibP[i].T * L, 0.0, 0.0), FVector(0, 0, 1), FVector(0, 1, 0), BibP[i].RFwd, BibP[i].RBack, BibP[i].RSide });
    }
    BibBuf.AddLoftedShell(BibRings, 14, true, true);

    // Lower 32% bare skin quad taper + patella knee cap at X = L
    TArray<FMeshSectionBuf::FLoftRing> SkinRings;
    const FLimbProf SkinP[5] = {
        { 0.68, 6.4 * TG, 5.4 * TG, 5.4 * TG },
        { 0.78, 6.0 * TG, 5.1 * TG, 5.1 * TG },
        { 0.88, 5.6 * TG, 4.9 * TG, 4.9 * TG },
        { 0.96, 5.4 * TG, 4.8 * TG, 4.8 * TG },
        { 1.00, 5.0 * TG, 4.5 * TG, 4.6 * TG },
    };
    for (int32 i = 0; i < 5; ++i)
    {
        SkinRings.Add({ FVector(SkinP[i].T * L, 0.0, 0.0), FVector(0, 0, 1), FVector(0, 1, 0), SkinP[i].RFwd, SkinP[i].RBack, SkinP[i].RSide });
    }
    SkinBuf.AddLoftedShell(SkinRings, 14, true, false);
    SkinBuf.AddEllipsoid(FVector(L, Side * 0.2, 0.6), FVector(5.2 * TG, 4.8 * TG, 5.3 * TG), FRotator::ZeroRotator, 8, 12);

    BibBuf.CommitTo(Mesh, 0, MatBib);
    SkinBuf.CommitTo(Mesh, 1, MatSkin);
}

void UAlpenRideCyclistComponent::BuildShinMesh(UProceduralMeshComponent* Mesh, float Side)
{
    if (!Mesh) return;
    Mesh->ClearAllMeshSections();

    // Authored along +X from Knee (0) -> Ankle (ShinLenCm), with +Z = anterior (shinbone front), -Z = posterior (gastrocnemius calf!)
    const double L = Anthro.ShinLenCm;
    const double CG = Anthro.CalfGirth;

    FMeshSectionBuf SkinBuf, SockBuf, StripeBuf;

    TArray<FMeshSectionBuf::FLoftRing> SkinRings;
    struct FLimbProf { double T; double RFwd; double RBack; double RSide; };
    const FLimbProf SkinP[6] = {
        { 0.00, 4.7 * CG, 4.7 * CG, 4.6 * CG },
        { 0.14, 4.6 * CG, 5.7 * CG, 5.0 * CG },
        { 0.28, 4.4 * CG, 6.8 * CG, 5.4 * CG }, // Muscular gastrocnemius calf bulge on -Z back!
        { 0.44, 4.1 * CG, 6.0 * CG, 4.8 * CG },
        { 0.58, 3.8 * CG, 4.7 * CG, 4.1 * CG },
        { 0.66, 3.6 * CG, 4.2 * CG, 3.8 * CG },
    };
    for (int32 i = 0; i < 6; ++i)
    {
        SkinRings.Add({ FVector(SkinP[i].T * L, 0.0, 0.0), FVector(0, 0, 1), FVector(0, 1, 0), SkinP[i].RFwd, SkinP[i].RBack, SkinP[i].RSide });
    }
    SkinBuf.AddLoftedShell(SkinRings, 14, true, false);

    // Pro high-cuff white Swiss cycling sock (64% -> 100% down to ankle malleoli!) + thin accent cuff stripe
    TArray<FMeshSectionBuf::FLoftRing> SockRings;
    const FLimbProf SockP[5] = {
        { 0.64, 3.75 * CG, 4.35 * CG, 3.95 * CG },
        { 0.74, 3.55 * CG, 4.00 * CG, 3.65 * CG },
        { 0.85, 3.45 * CG, 3.75 * CG, 3.45 * CG },
        { 0.95, 3.55 * CG, 3.85 * CG, 3.55 * CG },
        { 1.00, 3.60 * CG, 3.80 * CG, 3.60 * CG },
    };
    for (int32 i = 0; i < 5; ++i)
    {
        SockRings.Add({ FVector(SockP[i].T * L, 0.0, 0.0), FVector(0, 0, 1), FVector(0, 1, 0), SockP[i].RFwd, SockP[i].RBack, SockP[i].RSide });
    }
    SockBuf.AddLoftedShell(SockRings, 14, true, true);
    SockBuf.AddEllipsoid(FVector(L, Side * 0.2, 0.0), FVector(3.8 * CG, 3.7 * CG, 3.8 * CG), FRotator::ZeroRotator, 8, 10);

    // Subtle accent top band around sock cuff
    StripeBuf.AddTubeBetween(
        FVector(0.65 * L, 0.0, 0.0),
        FVector(0.685 * L, 0.0, 0.0),
        3.95 * CG, 4.45 * CG, 3.90 * CG, 4.40 * CG, 14, false);

    SkinBuf.CommitTo(Mesh, 0, MatSkin);
    SockBuf.CommitTo(Mesh, 1, MatWhite);
    StripeBuf.CommitTo(Mesh, 2, MatFrameAccent);
}

void UAlpenRideCyclistComponent::BuildShoeMesh(UProceduralMeshComponent* Mesh, float Side)
{
    if (!Mesh) return;
    Mesh->ClearAllMeshSections();

    // Local origin = Cleat / Pedal spindle contact center! +X = toe forward, -X = heel backward, +Z = up
    const double SL = Anthro.ShoeLenCm;
    const double HeelBack = Anthro.CleatToAnkleCm + 3.4;
    const double ToeFwd = FMath::Max(6.5, SL - HeelBack);
    const double HalfW = 4.55 * FMath::Pow(Anthro.CalfGirth, 0.35f);

    FMeshSectionBuf UpperBuf, CarbonSoleBuf, MetalBuf;

    // Rigid carbon clipless pedal platform + carbon shoe soleplate
    CarbonSoleBuf.AddBox(FVector(0.0, 0.0, -0.4), FVector(3.6, 3.1, 0.75)); // Clipless pedal body
    CarbonSoleBuf.AddEllipsoid(FVector((ToeFwd - HeelBack) * 0.5, 0.0, 1.2), FVector(SL * 0.5, HalfW, 1.0), FRotator::ZeroRotator, 8, 14);

    // Sleek sculpted pro road shoe upper (heel counter, instep arch, low aerodynamic toebox)
    UpperBuf.AddEllipsoid(FVector(-HeelBack * 0.68, 0.0, 4.4), FVector(5.2, HalfW * 0.88, 3.9), FRotator(-10.0f, 0.0f, 0.0f), 10, 14);
    UpperBuf.AddEllipsoid(FVector(-1.2, 0.0, 4.2), FVector(7.2, HalfW * 0.96, 3.6), FRotator(-14.0f, 0.0f, 0.0f), 10, 14);
    UpperBuf.AddEllipsoid(FVector(ToeFwd * 0.52, 0.0, 2.6), FVector(ToeFwd * 0.62, HalfW * 0.92, 2.2), FRotator(-6.0f, 0.0f, 0.0f), 10, 14);

    // Dual metallic BOA fit dials on lateral instep
    MetalBuf.AddEllipsoid(FVector(-1.5, Side * (HalfW * 0.92), 5.6), FVector(1.0, 0.55, 1.0), FRotator::ZeroRotator, 6, 10);
    MetalBuf.AddEllipsoid(FVector(2.2, Side * (HalfW * 0.88), 4.6), FVector(0.95, 0.55, 0.95), FRotator::ZeroRotator, 6, 10);

    UpperBuf.CommitTo(Mesh, 0, MatWhite);
    CarbonSoleBuf.CommitTo(Mesh, 1, MatCarbon);
    MetalBuf.CommitTo(Mesh, 2, MatMetal);
}

void UAlpenRideCyclistComponent::BuildUpperArmMesh(UProceduralMeshComponent* Mesh, float Side)
{
    if (!Mesh) return;
    Mesh->ClearAllMeshSections();

    // Authored along +X from Shoulder (0) -> Elbow (UpperArmLenCm)
    const double L = Anthro.UpperArmLenCm;
    const double AG = Anthro.ArmGirth;

    FMeshSectionBuf SleeveBuf, CuffBuf, SkinBuf;

    // Aero cycling jersey short sleeve (0% -> 62%)
    TArray<FMeshSectionBuf::FLoftRing> SleeveRings;
    SleeveRings.Add({ FVector(0.00 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 5.3 * AG, 5.2 * AG, 5.1 * AG });
    SleeveRings.Add({ FVector(0.26 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 5.1 * AG, 5.1 * AG, 4.9 * AG });
    SleeveRings.Add({ FVector(0.50 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 4.8 * AG, 4.9 * AG, 4.6 * AG });
    SleeveRings.Add({ FVector(0.62 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 4.5 * AG, 4.6 * AG, 4.4 * AG });
    SleeveBuf.AddLoftedShell(SleeveRings, 12, true, true);

    // Sleek black laser-cut sleeve gripper band
    CuffBuf.AddTubeBetween(FVector(0.59 * L, 0, 0), FVector(0.64 * L, 0, 0), 4.65 * AG, 4.55 * AG, 4.55 * AG, 4.45 * AG, 12, false);

    // Lower bare bicep/tricep + rounded elbow joint at X = L
    TArray<FMeshSectionBuf::FLoftRing> SkinRings;
    SkinRings.Add({ FVector(0.62 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 4.35 * AG, 4.45 * AG, 4.2 * AG });
    SkinRings.Add({ FVector(0.82 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 4.05 * AG, 4.15 * AG, 3.9 * AG });
    SkinRings.Add({ FVector(1.00 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 3.85 * AG, 3.95 * AG, 3.8 * AG });
    SkinBuf.AddLoftedShell(SkinRings, 12, true, false);
    SkinBuf.AddEllipsoid(FVector(L, Side * 0.1, 0.0), FVector(4.0 * AG, 3.9 * AG, 4.0 * AG), FRotator::ZeroRotator, 8, 10);

    SleeveBuf.CommitTo(Mesh, 0, MatJersey);
    CuffBuf.CommitTo(Mesh, 1, MatBib);
    SkinBuf.CommitTo(Mesh, 2, MatSkin);
}

void UAlpenRideCyclistComponent::BuildForearmMesh(UProceduralMeshComponent* Mesh, float Side)
{
    if (!Mesh) return;
    Mesh->ClearAllMeshSections();

    // Authored along +X from Elbow (0) -> Wrist/Gloved Hand (ForearmLenCm)
    const double L = Anthro.ForearmLenCm;
    const double AG = Anthro.ArmGirth;

    FMeshSectionBuf SkinBuf, GloveBuf;

    // Tapered muscular forearm (brachioradialis bulge -> slender wrist)
    TArray<FMeshSectionBuf::FLoftRing> ArmRings;
    ArmRings.Add({ FVector(0.00 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 3.85 * AG, 3.85 * AG, 3.7 * AG });
    ArmRings.Add({ FVector(0.24 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 4.10 * AG, 3.95 * AG, 3.8 * AG });
    ArmRings.Add({ FVector(0.56 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 3.35 * AG, 3.30 * AG, 3.1 * AG });
    ArmRings.Add({ FVector(0.84 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 2.75 * AG, 2.70 * AG, 2.7 * AG });
    ArmRings.Add({ FVector(0.94 * L, 0, 0), FVector(0, 0, 1), FVector(0, 1, 0), 2.65 * AG, 2.60 * AG, 2.7 * AG });
    SkinBuf.AddLoftedShell(ArmRings, 12, true, true);

    // Matte-black cycling glove wrapping cleanly around brake hood / curved drop bar at X = L
    GloveBuf.AddEllipsoid(FVector(L, -Side * 0.4, -0.3), FVector(4.4 * FMath::Pow(AG, 0.4f), 2.9 * FMath::Pow(AG, 0.4f), 3.4 * FMath::Pow(AG, 0.4f)), FRotator::ZeroRotator, 8, 12);
    GloveBuf.AddEllipsoid(FVector(L + 2.8, -Side * 0.8, -1.6), FVector(2.8, 2.4, 2.2), FRotator(-24.0f, 0.0f, 0.0f), 6, 10); // Curled fingers around lever/bar

    SkinBuf.CommitTo(Mesh, 0, MatSkin);
    GloveBuf.CommitTo(Mesh, 1, MatBib);
}

void UAlpenRideCyclistComponent::OrientSegmentBetween(
    USceneComponent* Comp,
    const FVector& StartPos,
    const FVector& EndPos,
    const FVector& HintUpAxis)
{
    if (!Comp) return;
    const FVector Dir = (EndPos - StartPos).GetSafeNormal();
    if (Dir.IsNearlyZero()) return;
    const FRotator Rot = FRotationMatrix::MakeFromXZ(Dir, HintUpAxis).Rotator();
    Comp->SetRelativeLocationAndRotation(StartPos, Rot);
}

void UAlpenRideCyclistComponent::UpdateKinematics(
    float DeltaTime,
    const FVector& BikeWorldPos,
    const FRotator& RoadRot,
    float SpeedMs,
    float CadenceRpm,
    float PowerW,
    float Grade,
    float LeanAngleRad,
    const FString& Posture)
{
    if (!RootPivot || !bInitialized) return;

    const float Dt = FMath::Clamp(DeltaTime, 0.001f, 0.1f);
    State.ElapsedSec += Dt;

    const float SafeSpeed = FMath::Clamp(SpeedMs, 0.0f, 36.0f);
    const float SafeCadence = FMath::Clamp(CadenceRpm, 0.0f, 150.0f);
    const float SafePower = FMath::Clamp(PowerW, 0.0f, 2000.0f);

    // 1. Continuous wheel spin + crank rotation with authentic freewheel coasting & outside-foot corner drop!
    const float WheelOmegaDeg = FMath::RadiansToDegrees(SafeSpeed / (Anthro.WheelRadiusCm * 0.01f));
    State.WheelAngleDeg = FMath::Fmod(State.WheelAngleDeg + WheelOmegaDeg * Dt, 360.0f);

    const bool bStandstill = (SafeSpeed < 0.45f && SafeCadence < 5.0f);
    State.StandstillWeight += ((bStandstill ? 1.0f : 0.0f) - State.StandstillWeight) * (1.0f - FMath::Exp(-Dt * (bStandstill ? 3.2f : 5.8f)));

    const bool bCoasting = !bStandstill && (SafeCadence < 8.0f && SafeSpeed > 1.2f);
    State.CoastWeight += ((bCoasting ? 1.0f : 0.0f) - State.CoastWeight) * (1.0f - FMath::Exp(-Dt * 5.5f));

    if (bStandstill)
    {
        // Park right pedal cleanly at 2 o'clock launch readiness (+0.85 rad) while left foot unclips to road!
        const float DeltaAng = ShortestAngleDeltaRad(State.CrankAngleRad, 0.85f);
        State.CrankAngleRad += DeltaAng * (1.0f - FMath::Exp(-Dt * 3.8f));
    }
    else if (!bCoasting && SafeCadence > 0.5f)
    {
        const float CadenceRadS = (SafeCadence / 60.0f) * 2.0f * PI;
        State.CrankAngleRad = FMath::Fmod(State.CrankAngleRad + CadenceRadS * Dt, 2.0f * PI);
    }
    else if (bCoasting)
    {
        // Level 3-and-9 o'clock coasting stance (Theta = PI/2), OR drop outside pedal to 6 o'clock in banked corners!
        float TargetCoastTheta = PI * 0.5f;
        if (FMath::Abs(LeanAngleRad) > 0.07f && State.SuperTuckWeight < 0.4f)
        {
            TargetCoastTheta = (LeanAngleRad > 0.0f) ? 0.0f : PI;
        }
        const float DeltaAng = ShortestAngleDeltaRad(State.CrankAngleRad, TargetCoastTheta);
        State.CrankAngleRad += DeltaAng * (1.0f - FMath::Exp(-Dt * 4.2f));
    }

    // 2. 5-State Aerodynamic & Effort Posture Machine:
    //    Standstill <-> Seated Tops <-> Seated Hoods <-> Aero Drops <-> Standing Danseuse <-> Aero Super-Tuck (>56 km/h)!
    const float RefFtp = FMath::Max(120.0f, CurrentProfile.FtpW);
    const float WPerKg = SafePower / FMath::Max(35.0f, Anthro.WeightKg);

    const bool bWantsSuperTuck =
        !bStandstill && State.CelebrateElapsedSec < 0.0f && State.DrinkElapsedSec < 0.0f &&
        (SafeSpeed > 15.5f && (bCoasting || Grade < -0.055f));
    const bool bWantsStand =
        !bStandstill && !bCoasting && !bWantsSuperTuck && State.CelebrateElapsedSec < 0.0f && State.DrinkElapsedSec < 0.0f &&
        SafeCadence > 30.0f &&
        ((Grade > 0.068f && SafeSpeed < 7.2f) ||
         (WPerKg > 5.0f && SafeCadence < 86.0f) ||
         (Posture == TEXT("climbing") && Grade > 0.055f && SafeSpeed < 6.8f));
    const bool bWantsDrops =
        !bStandstill && !bWantsStand && !bWantsSuperTuck && State.CelebrateElapsedSec < 0.0f &&
        (Posture == TEXT("drops") || Posture == TEXT("aero_tuck") ||
         SafeSpeed > 11.6f || (bCoasting && SafeSpeed > 8.5f));
    const bool bWantsTops =
        !bStandstill && !bWantsStand && !bWantsDrops && !bWantsSuperTuck && State.CelebrateElapsedSec < 0.0f &&
        (Grade > 0.045f && SafePower < RefFtp * 0.68f);

    const float PostureAlpha = 1.0f - FMath::Exp(-Dt * 3.4f);
    State.StandWeight += ((bWantsStand ? 1.0f : 0.0f) - State.StandWeight) * PostureAlpha;
    State.DropsWeight += ((bWantsDrops ? 1.0f : 0.0f) - State.DropsWeight) * PostureAlpha;
    State.TopsWeight += ((bWantsTops ? 1.0f : 0.0f) - State.TopsWeight) * PostureAlpha;
    State.SuperTuckWeight += ((bWantsSuperTuck ? 1.0f : 0.0f) - State.SuperTuckWeight) * PostureAlpha;

    // Effort & Z5-Z7 Physiological Fatigue state
    const float EffortTarget = FMath::Clamp((SafePower - RefFtp * 0.30f) / (RefFtp * 1.15f), 0.05f, 1.0f);
    State.EffortLevel += (EffortTarget - State.EffortLevel) * (1.0f - FMath::Exp(-Dt * 2.5f));
    const bool bHardZone = (SafePower > RefFtp * 1.02f) || (CurrentHeartRateBpm > 168);
    const float FatigueTarget = bHardZone ? FMath::Clamp((SafePower / RefFtp - 0.90f) * 2.2f, 0.35f, 1.0f) : 0.0f;
    State.FatigueLevel += (FatigueTarget - State.FatigueLevel) * (1.0f - FMath::Exp(-Dt * (bHardZone ? 0.35f : 0.22f)));
    State.SmoothLeanRad += (LeanAngleRad - State.SmoothLeanRad) * (1.0f - FMath::Exp(-Dt * 7.5f));

    // Advance Phase 3 Expressive Gesture Timers (Drink, Celebrate, Shoulder Check, Wave, Climbing Brow Wipe & Summit Crest!)
    if (State.DrinkElapsedSec >= 0.0f)
    {
        State.DrinkElapsedSec += Dt;
        if (State.DrinkElapsedSec >= 4.6f) State.DrinkElapsedSec = -1.0f;
    }
    if (State.CelebrateElapsedSec >= 0.0f)
    {
        State.CelebrateElapsedSec += Dt;
        if (State.CelebrateElapsedSec >= 3.6f) State.CelebrateElapsedSec = -1.0f;
    }
    State.ShoulderCheckTimer = FMath::Max(0.0f, State.ShoulderCheckTimer - Dt);
    State.WaveTimer = FMath::Max(0.0f, State.WaveTimer - Dt);
    State.BrowWipeTimer = FMath::Max(0.0f, State.BrowWipeTimer - Dt);

    // Periodic automatic low-grade hydration sip on steady recovery stretches
    if (State.DrinkElapsedSec < 0.0f && State.CelebrateElapsedSec < 0.0f && State.ElapsedSec >= State.NextAutoDrinkSec &&
        SafeSpeed > 4.2f && FMath::Abs(Grade) < 0.035f && State.EffortLevel < 0.72f && State.StandWeight < 0.15f && FMath::Abs(LeanAngleRad) < 0.08f)
    {
        TriggerDrink();
    }

    // Track sustained climb gain -> Passhöhe summit crest auto-celebration & climbing brow wipe!
    if (Grade > 0.040f && SafeSpeed > 1.5f)
    {
        State.ClimbEffortAccumSec += Dt;
        State.ClimbElevGainApproxM += SafeSpeed * Grade * Dt;
        if (State.ClimbEffortAccumSec > 48.0f && State.BrowWipeTimer <= 0.0f && State.DrinkElapsedSec < 0.0f && State.StandWeight < 0.2f)
        {
            State.BrowWipeTimer = 1.65f;
            State.ClimbEffortAccumSec = 10.0f;
        }
    }
    else
    {
        if (State.ClimbElevGainApproxM > 38.0f && Grade < 0.008f && SafeSpeed > 2.5f && State.CelebrateElapsedSec < 0.0f)
        {
            TriggerCelebrate(); // Crossed a real Alpine Passhöhe crest!
        }
        State.ClimbElevGainApproxM = FMath::Max(0.0f, State.ClimbElevGainApproxM - Dt * 6.0f);
        State.ClimbEffortAccumSec = FMath::Max(0.0f, State.ClimbEffortAccumSec - Dt * 2.0f);
    }

    // Phase 1 Physiology: Dynamic Sweat Sheen (scales with sustained %FTP & warm temps) + Descent Wind Flutter!
    const float TempSweatMult = FMath::Clamp((CurrentTempC - 4.0f) / 18.0f, 0.0f, 1.15f);
    const float SweatTarget = FMath::Clamp((State.EffortLevel - 0.18f) * 1.35f * TempSweatMult, 0.0f, 1.0f);
    const float SweatRate = (SweatTarget > State.SweatLevel) ? 0.18f : 0.08f; // Builds steadily on climbs, evaporates gently on descents
    State.SweatLevel += (SweatTarget - State.SweatLevel) * (1.0f - FMath::Exp(-Dt * SweatRate));

    const float ApparentAirspeedMs = SafeSpeed + CurrentWindSpeedMs * 0.55f;
    const float FlutterTarget = FMath::Clamp((ApparentAirspeedMs - 6.8f) / 11.5f, 0.0f, 1.0f);
    State.WindFlutter += (FlutterTarget - State.WindFlutter) * (1.0f - FMath::Exp(-Dt * 4.5f));

    if (SkinDynMat) SkinDynMat->SetScalarParameterValue(TEXT("SweatLevel"), State.SweatLevel);
    if (JerseyDynMat) JerseyDynMat->SetScalarParameterValue(TEXT("WindFlutter"), State.WindFlutter);
    if (WarmerDynMat) WarmerDynMat->SetScalarParameterValue(TEXT("WindFlutter"), State.WindFlutter);
    if (RainShellDynMat) RainShellDynMat->SetScalarParameterValue(TEXT("WindFlutter"), State.WindFlutter);
    if (WinterThermalDynMat) WinterThermalDynMat->SetScalarParameterValue(TEXT("WindFlutter"), State.WindFlutter);

    // Authentic respiratory rhythm: 18 breaths/min easy -> 54 breaths/min threshold/climb
    const float BreathHz = 0.30f + State.EffortLevel * 0.60f;
    State.BreathPhaseRad = FMath::Fmod(State.BreathPhaseRad + Dt * BreathHz * 2.0f * PI, 2.0f * PI);
    const float BreathWave = FMath::Sin(State.BreathPhaseRad);

    // 3. Crank-synced biomechanics:
    // Right downstroke peaks near Theta = +PI/2 (+1); Left downstroke peaks near Theta = +3PI/2 (-1)
    // PedalPushWave = +1 on LEFT downstroke (bike leans RIGHT, +Roll), -1 on RIGHT downstroke (bike leans LEFT, -Roll)
    const float PedalPushWave = -FMath::Sin(State.CrankAngleRad);
    const float DoubleFreqBob = -FMath::Cos(State.CrankAngleRad * 2.0f); // Peaks twice per crank revolution
    const float ActiveFactor = (1.0f - State.CoastWeight) * FMath::Clamp(SafeCadence / 45.0f, 0.0f, 1.0f);

    // Weight-calibrated bike counter-rocking + authentic -8.5 deg left lean when standstill foot-unclipped!
    const float StandRockDeg = 6.6f * Anthro.SwayInertiaScale * State.StandWeight;
    const float SeatedRockDeg = (0.85f + State.FatigueLevel * 0.95f) * Anthro.SwayInertiaScale * State.EffortLevel * (1.0f - State.StandWeight);
    const float RideRockDeg = PedalPushWave * (StandRockDeg + SeatedRockDeg) * ActiveFactor;
    const float BikeRockDeg = FMath::Lerp(RideRockDeg, -8.5f, State.StandstillWeight);

    // Subtle front-fork steering into corners + out-of-saddle bar counter-pull
    const float CornerSteerDeg = FMath::Clamp(FMath::RadiansToDegrees(State.SmoothLeanRad) * 0.22f, -10.0f, 10.0f);
    const float ClimbBarWiggleDeg = FMath::Cos(State.CrankAngleRad) * 2.4f * State.StandWeight * ActiveFactor;
    const float SteerYawDeg = CornerSteerDeg + ClimbBarWiggleDeg;

    // 4. World root transform (corner banking roll) + local BikeRig counter-rocking around ground contact patch!
    const float CornerBankDeg = FMath::RadiansToDegrees(State.SmoothLeanRad * 0.72f);
    RootPivot->SetWorldLocationAndRotation(BikeWorldPos, FRotator(RoadRot.Pitch, RoadRot.Yaw, CornerBankDeg));
    BikeRigPivot->SetRelativeRotation(FRotator(0.0f, 0.0f, BikeRockDeg));

    // Wheel spin & crank rotation
    if (RearWheelPivot) RearWheelPivot->SetRelativeRotation(FRotator(-State.WheelAngleDeg, 0.0f, 0.0f));
    if (FrontWheelPivot) FrontWheelPivot->SetRelativeRotation(FRotator(-State.WheelAngleDeg, 0.0f, 0.0f));
    if (CrankPivot) CrankPivot->SetRelativeRotation(FRotator(-FMath::RadiansToDegrees(State.CrankAngleRad), 0.0f, 0.0f));

    // Steer around authentic 73° head-tube axis
    const FQuat HeadAxisSteerQ(FVector(-0.29237, 0.0, 0.95630).GetSafeNormal(), FMath::DegreesToRadians(SteerYawDeg));
    if (SteerPivot) SteerPivot->SetRelativeRotation(HeadAxisSteerQ.Rotator());

    // Phase 2: Drive animated scrolling roller chain, 12-speed lateral derailleur, spoke blur, radar pulse & rear spray!
    UpdateDrivetrainAndEffects(Dt, SafeSpeed, SafeCadence, bCoasting);

    // 5. Pelvis, Multi-Segment Spine, Breathing Ribcage & Vestibular-Stabilized Head
    // Seated pelvis sits naturally over SaddleTop; standing moves pelvis +13.5 cm forward over BB and only +2.4 cm up
    // so bottom leg reaches a strong ~19° standing extension without ever hyperextending!
    const FVector SeatedPelvis = Anthro.SaddleTop + FVector(2.6, 0.0, 3.8);
    const float BikeRockRad = FMath::DegreesToRadians(BikeRockDeg);
    const FVector PelvisPos(
        SeatedPelvis.X + State.StandWeight * 13.5 + State.DropsWeight * 2.2,
        -FMath::Sin(BikeRockRad) * 58.0 + PedalPushWave * 1.4 * State.StandWeight * ActiveFactor,
        SeatedPelvis.Z + State.StandWeight * 2.4 - State.DropsWeight * 1.4 + DoubleFreqBob * (0.45 + State.StandWeight * 1.65) * ActiveFactor);

    const FRotator PelvisRot(
        -State.DropsWeight * 7.5f + State.StandWeight * 5.0f,                                          // Pitch (+ = back up, - = forward tilt)
        -PedalPushWave * (1.8f + State.StandWeight * 2.2f) * ActiveFactor,                             // Subtle pelvic yaw
        -BikeRockDeg * 0.72f + PedalPushWave * 1.9f * (1.0f - State.StandWeight) * ActiveFactor);      // Counter-roll stabilization

    // Torso pitch angle measured from vertical (+Z) forward toward handlebars (-Pitch tilts +Z toward +X? Let's verify!)
    // In UE left-handed: FRotator(Pitch, 0, 0) maps (0,0,1) -> (-sin(P), 0, cos(P))!
    // Therefore NEGATIVE Pitch tilts local +Z FORWARD toward +X!!
    // Back angle from horizontal: Hoods ~36° (+ BMI upright offset), Aero Drops ~18°, Standing Climb ~45°
    const float BackAngleHorizDeg =
        FMath::Lerp(36.0f + Anthro.UprightsOffsetDeg, 18.0f + Anthro.UprightsOffsetDeg * 0.55f, State.DropsWeight)
        + State.StandWeight * 9.5f;
    const float SpineForwardLeanFromVertDeg = FMath::Clamp(90.0f - BackAngleHorizDeg, 30.0f, 76.0f);
    const float SpinePitchDeg =
        -SpineForwardLeanFromVertDeg
        - BreathWave * (0.45f + State.EffortLevel * 0.85f)
        - DoubleFreqBob * 1.1f * State.StandWeight * ActiveFactor;
    const float SpineTwistYawDeg = PedalPushWave * (1.6f + State.EffortLevel * 2.0f + State.StandWeight * 2.4f) * ActiveFactor;
    const float SpineCounterRollDeg = -BikeRockDeg * 0.34f - PedalPushWave * 1.4f * State.EffortLevel * ActiveFactor;

    const FRotator SpineRot(SpinePitchDeg, SpineTwistYawDeg, SpineCounterRollDeg);
    const FVector BreathScaleVec(1.0 + BreathWave * (0.012 + State.EffortLevel * 0.028), 1.0 + BreathWave * (0.010 + State.EffortLevel * 0.022), 1.0);

    // Vestibular Head Stabilization + Corner Look-Ahead: cancels spine forward lean so rider looks straight ahead down the road!
    const float HeadPitchDeg = SpineForwardLeanFromVertDeg - 8.5f - State.DropsWeight * 4.0f + DoubleFreqBob * 0.7f * State.EffortLevel * ActiveFactor;
    const float HeadYawDeg = FMath::Clamp(FMath::RadiansToDegrees(State.SmoothLeanRad) * 0.52f, -18.0f, 18.0f);
    const float HeadRollDeg = -(BikeRockDeg + PelvisRot.Roll + SpineCounterRollDeg) * 0.75f;
    const FRotator HeadRot(HeadPitchDeg, HeadYawDeg, HeadRollDeg);

    const FVector SpineLocalOff(0.0, 0.0, 3.0);
    const FVector HeadLocalOff(-1.0, 0.0, Anthro.TorsoLenCm * 0.99);

    if (PelvisPivot) PelvisPivot->SetRelativeLocationAndRotation(PelvisPos, PelvisRot);
    if (SpinePivot) SpinePivot->SetRelativeLocationAndRotation(SpineLocalOff, SpineRot);
    if (RibcagePivot) RibcagePivot->SetRelativeScale3D(BreathScaleVec);
    if (HeadPivot) HeadPivot->SetRelativeLocationAndRotation(HeadLocalOff, HeadRot);

    // Compute exact analytic transforms in BikeRig space (ZERO frame delay!)
    const FTransform PelvisXf(PelvisRot, PelvisPos);
    const FTransform SpineXf = FTransform(SpineRot, SpineLocalOff) * PelvisXf;
    const FTransform RibXf = FTransform(FRotator::ZeroRotator, FVector::ZeroVector, BreathScaleVec) * SpineXf;
    const FTransform SteerXf(HeadAxisSteerQ, Anthro.HeadTubeTop);

    if (bUsingSkeletalRider && CyclistSkelMesh)
    {
        UpdateSkeletalRiderPose(
            SafeSpeed,
            ActiveFactor,
            BreathWave,
            DoubleFreqBob,
            PedalPushWave,
            BikeRockDeg,
            PelvisPos,
            PelvisRot,
            SpineForwardLeanFromVertDeg,
            SpinePitchDeg,
            SpineTwistYawDeg,
            SpineCounterRollDeg,
            HeadYawDeg,
            HeadRollDeg,
            SteerXf);
        return;
    }

    // 6. Solve Exact Analytical 2-Bone Leg IK + Biomechanical Ankling Locked to Rotating Crank Pedals!
    const double CrankR = Anthro.CrankLenCm;
    const double BBX = Anthro.BottomBracket.X;
    const double BBZ = Anthro.BottomBracket.Z;
    const double CleatToAnkleUp = 7.4;

    auto SolveLeg = [&](
        float Side,
        float LegTheta,
        UProceduralMeshComponent* ThighMesh,
        UProceduralMeshComponent* ShinMesh,
        UProceduralMeshComponent* ShoeMesh)
    {
        // Exact hip socket on pelvis in BikeRig space
        const FVector HipPos = PelvisXf.TransformPosition(FVector(1.0, Side * Anthro.HipHalfW, -2.5));

        // Exact pedal spindle coordinates matching CrankPivot rotation!
        const double PedalX = BBX + FMath::Sin(LegTheta) * CrankR;
        const double PedalY = Side * 11.8;
        const double PedalZ = BBZ + FMath::Cos(LegTheta) * CrankR;
        const FVector PedalPos(PedalX, PedalY, PedalZ);

        // Biomechanical ankling pitch (radians: + = heel down / toe up)
        const float AnklePitchRad = ComputeAnklePitchRad(LegTheta, State.EffortLevel, State.StandWeight, State.CoastWeight);
        const double AnkleX = PedalX - FMath::Cos(AnklePitchRad) * Anthro.CleatToAnkleCm;
        const double AnkleZ = PedalZ + CleatToAnkleUp - FMath::Sin(AnklePitchRad) * Anthro.CleatToAnkleCm;

        double KneeX = 0.0, KneeZ = 0.0;
        SolveLegKneeIK_XZ(HipPos.X, HipPos.Z, AnkleX, AnkleZ, Anthro.ThighLenCm, Anthro.ShinLenCm, KneeX, KneeZ);

        // Subtle anatomical knee tracking: tracks smoothly between hip & pedal + BMI TDC clearance + fast-corner inside-knee flare!
        const double TdcFactor = FMath::Max(0.0, static_cast<double>(FMath::Cos(LegTheta))); // 1 at 12 o'clock TDC
        const double BmiOutFlare = Side * Anthro.KneeTdcClearanceCm * TdcFactor;
        const double CornerFlare = Side * FMath::Max(0.0, static_cast<double>(Side * State.SmoothLeanRad)) * 16.0 * FMath::Clamp(SafeSpeed / 12.0, 0.0, 1.0);
        const double KneeY = FMath::Lerp(HipPos.Y, PedalY, 0.56) + BmiOutFlare + CornerFlare;

        const FVector KneePos(KneeX, KneeY, KneeZ);
        const FVector AnklePos(AnkleX, PedalY, AnkleZ);

        // Orient anatomically sculpted Thigh (Hip -> Knee, +Z anterior quad faces up/forward, never collinear at TDC!)
        // and Shin (Knee -> Ankle, +Z shinbone faces strictly forward, -Z gastrocnemius calf faces strictly back!)
        OrientSegmentBetween(ThighMesh, HipPos, KneePos, FVector(0.35, 0.0, 0.94));
        OrientSegmentBetween(ShinMesh, KneePos, AnklePos, FVector(1.0, 0.0, 0.0));

        // Lock cycling shoe cleat directly onto pedal spindle with exact ankling pitch!
        if (ShoeMesh)
        {
            ShoeMesh->SetRelativeLocationAndRotation(
                PedalPos,
                FRotator(FMath::RadiansToDegrees(AnklePitchRad), 0.0f, 0.0f));
        }
    };

    // Right leg = CrankAngleRad; Left leg = CrankAngleRad + PI (180° opposite)
    SolveLeg(1.0f, State.CrankAngleRad, RightThighMesh, RightShinMesh, RightShoeMesh);
    SolveLeg(-1.0f, State.CrankAngleRad + PI, LeftThighMesh, LeftShinMesh, LeftShoeMesh);

    // 7. Solve Exact 3D 2-Bone Arm IK Locked onto Steered Brake Hoods / Curved Aero Drops!
    const FVector LocalBarC = Anthro.BarClamp - Anthro.HeadTubeTop;
    auto SolveArm = [&](
        float Side,
        UProceduralMeshComponent* UpperArmMesh,
        UProceduralMeshComponent* ForearmMesh)
    {
        const FVector ShoulderPos = RibXf.TransformPosition(FVector(0.8, Side * (Anthro.ShoulderHalfW * 0.91), Anthro.TorsoLenCm * 0.805));
        const FVector LocalHood = LocalBarC + FVector(10.8, Side * Anthro.BarHalfWCm, 4.4);
        const FVector LocalDrop = LocalBarC + FVector(7.8, Side * Anthro.BarHalfWCm, -11.4);
        const FVector HandPos = SteerXf.TransformPosition(FMath::Lerp(LocalHood, LocalDrop, static_cast<double>(State.DropsWeight)));

        const FVector ElbowPos = SolveArmElbowIK_3D(
            ShoulderPos, HandPos, Side,
            Anthro.UpperArmLenCm, Anthro.ForearmLenCm, State.DropsWeight);

        OrientSegmentBetween(UpperArmMesh, ShoulderPos, ElbowPos, FVector(0.2, Side * 0.3, 1.0));
        OrientSegmentBetween(ForearmMesh, ElbowPos, HandPos, FVector(0.2, Side * 0.2, 1.0));
    };

    SolveArm(-1.0f, LeftUpperArmMesh, LeftForearmMesh);
    SolveArm(1.0f, RightUpperArmMesh, RightForearmMesh);
}

void UAlpenRideCyclistComponent::UpdateSkeletalRiderPose(
    float SafeSpeed,
    float ActiveFactor,
    float BreathWave,
    float DoubleFreqBob,
    float PedalPushWave,
    float BikeRockDeg,
    const FVector& /*LegacyPelvisPos*/,
    const FRotator& PelvisRot,
    float SpineForwardLeanFromVertDeg,
    float SpinePitchDeg,
    float SpineTwistYawDeg,
    float SpineCounterRollDeg,
    float HeadYawDeg,
    float HeadRollDeg,
    const FTransform& SteerXf)
{
    UAlpenRideCyclistAnimInstance* AnimInst = Cast<UAlpenRideCyclistAnimInstance>(CyclistSkelMesh->GetAnimInstance());
    if (!AnimInst || RefBoneCS.Num() == 0) return;

    const int32 NumBones = RefBoneCS.Num();
    const float ScaleH = FMath::Clamp(Anthro.HeightCm / 178.0f, 0.72f, 1.28f);
    const double InvS = 1.0 / static_cast<double>(ScaleH);

    // Initialize working Component-Space transforms from Reference Pose
    for (int32 i = 0; i < NumBones; ++i)
    {
        WorkPoseCS[i] = RefBoneCS[i];
    }

    // Helper: align any bone segment (Parent -> Child) using exact MakeFromXY(BoneDir, HingeNormal).
    // Sharing the exact anatomical HingeNormal across parent & child guarantees 0.000 deg axial twist at knees & elbows!
    auto AlignBoneCS_XY = [&](
        int32 BoneIdx,
        const FVector& RefEndCS,
        const FVector& RestYHint,
        const FVector& TargetStartCS,
        const FVector& TargetEndCS,
        const FVector& TargetYHint) -> FQuat
    {
        const FVector RestDir = (RefEndCS - RefBoneCS[BoneIdx].GetLocation()).GetSafeNormal();
        const FVector TargetDir = (TargetEndCS - TargetStartCS).GetSafeNormal();
        if (RestDir.IsNearlyZero() || TargetDir.IsNearlyZero())
        {
            WorkPoseCS[BoneIdx] = FTransform(RefBoneCS[BoneIdx].GetRotation(), TargetStartCS, RefBoneCS[BoneIdx].GetScale3D());
            return FQuat::Identity;
        }
        const FQuat RestBasis = FRotationMatrix::MakeFromXY(RestDir, RestYHint).ToQuat();
        const FQuat TargetBasis = FRotationMatrix::MakeFromXY(TargetDir, TargetYHint).ToQuat();
        const FQuat DeltaQ = TargetBasis * RestBasis.Inverse();
        WorkPoseCS[BoneIdx] = FTransform(DeltaQ * RefBoneCS[BoneIdx].GetRotation(), TargetStartCS, RefBoneCS[BoneIdx].GetScale3D());
        return DeltaQ;
    };

    // Helper: chain a child bone rigidly from parent's DeltaQ + local rotational delta (preserves exact bone length!)
    auto ChainBoneCS = [&](int32 ChildIdx, int32 ParentIdx, const FQuat& ParentDeltaQ, const FQuat& LocalDeltaQ) -> FQuat
    {
        const FVector RefOff = RefBoneCS[ChildIdx].GetLocation() - RefBoneCS[ParentIdx].GetLocation();
        const FVector NewPos = WorkPoseCS[ParentIdx].GetLocation() + ParentDeltaQ.RotateVector(RefOff);
        const FQuat NewDeltaQ = ParentDeltaQ * LocalDeltaQ;
        WorkPoseCS[ChildIdx] = FTransform(NewDeltaQ * RefBoneCS[ChildIdx].GetRotation(), NewPos, RefBoneCS[ChildIdx].GetScale3D());
        return NewDeltaQ;
    };

    // Smooth expressive celebration, TT aero & standstill spine weights
    const float CelebBlend = (State.CelebrateElapsedSec >= 0.0f)
        ? (FMath::SmoothStep(0.0f, 0.55f, State.CelebrateElapsedSec) * (1.0f - FMath::SmoothStep(2.95f, 3.60f, State.CelebrateElapsedSec)))
        : 0.0f;
    const float TTBlend = (BikeArchetype == EBikeArchetype::TimeTrial)
        ? FMath::Clamp(1.0f - FMath::Max3(State.StandWeight * 2.2f, State.StandstillWeight * 2.5f, CelebBlend * 3.0f), 0.0f, 1.0f)
        : 0.0f;

    // 1 & 2. Pelvis + Smooth 3-Segment Spine with Closed-Form Handlebar Reach Closure!
    // Guarantees 0.00 mm gap between gloved hands <-> brake hoods/drops/tops AND elbows <-> TT armrest pads!
    const float BikeRockRad = FMath::DegreesToRadians(BikeRockDeg);
    const FVector LocalBarC = Anthro.BarClamp - Anthro.HeadTubeTop;
    const FVector SeatedPelvisBase = Anthro.SaddleTop + FVector(3.4 * ScaleH, 0.0, 8.2 * ScaleH);

    // Pre-compute exact arm lengths & handlebar anchor target so spine pitch automatically reaches the bars!
    const double PreUpArmLenBike = (IdxUpArmR != INDEX_NONE && IdxLoArmR != INDEX_NONE)
        ? ((RefBoneCS[IdxLoArmR].GetLocation() - RefBoneCS[IdxUpArmR].GetLocation()).Size() * static_cast<double>(ScaleH))
        : (27.5 * static_cast<double>(ScaleH));
    const double PreLoArmLenBike = (IdxLoArmR != INDEX_NONE && IdxHandR != INDEX_NONE)
        ? ((RefBoneCS[IdxHandR].GetLocation() - RefBoneCS[IdxLoArmR].GetLocation()).Size() * static_cast<double>(ScaleH))
        : (25.4 * static_cast<double>(ScaleH));
    const double PalmGripOffsetBike = 5.2 * static_cast<double>(ScaleH);

    const bool bSolveBarReach = (CelebBlend < 0.05f && State.StandstillWeight < 0.35f);
    FVector NominalAnchorBike = FVector::ZeroVector;
    double MaxComfyAnchorDist = (PreUpArmLenBike + PreLoArmLenBike) * 0.90;
    if (bSolveBarReach)
    {
        if (TTBlend > 0.5f)
        {
            // TT Aero: shoulder reaches straight down to elbow pressing FLUSH onto elevated TT carbon armrest pad!
            NominalAnchorBike = SteerXf.TransformPosition(LocalBarC + FVector(-0.5, 9.5, 8.1));
            MaxComfyAnchorDist = PreUpArmLenBike * 0.96;
        }
        else
        {
            const FVector LocalHood = LocalBarC + FVector(10.2, Anthro.BarHalfWCm, 4.2);
            const FVector LocalTops = LocalBarC + FVector(0.8, Anthro.BarHalfWCm * 0.56, 1.5);
            const double GravelFlare = (BikeArchetype == EBikeArchetype::SwissGravel) ? 3.5 : 0.0;
            const FVector LocalDrop = LocalBarC + FVector(8.2, Anthro.BarHalfWCm + GravelFlare, -10.8);
            const FVector LocalTuck = LocalBarC + FVector(5.0, 9.0, 2.2);
            FVector LocalGrip = FMath::Lerp(LocalHood, LocalDrop, static_cast<double>(State.DropsWeight));
            LocalGrip = FMath::Lerp(LocalGrip, LocalTops, static_cast<double>(State.TopsWeight));
            LocalGrip = FMath::Lerp(LocalGrip, LocalTuck, static_cast<double>(State.SuperTuckWeight));
            const FVector GripFwd = SteerXf.TransformVector(FVector(1.0, 0.0, State.DropsWeight > 0.5f ? -0.15 : 0.32)).GetSafeNormal();
            NominalAnchorBike = SteerXf.TransformPosition(LocalGrip) - GripFwd * PalmGripOffsetBike;
            MaxComfyAnchorDist = (PreUpArmLenBike + PreLoArmLenBike) * 0.905;
        }
    }

    const float FatigueSway = PedalPushWave * State.FatigueLevel * 2.8f * ActiveFactor;
    float SkelPelvisPitchDeg = 0.0f;
    float RemSpinePitchDeg = 0.0f;
    FQuat DeltaPelvis = FQuat::Identity;
    FQuat DeltaS1 = FQuat::Identity;
    FQuat DeltaS2 = FQuat::Identity;
    FQuat DeltaS3 = FQuat::Identity;

    auto EvaluatePelvisAndSpine = [&](float ExtraReachPitchDeg, float ExtraPelvisFwdCm) -> FVector
    {
        const FVector SkelPelvisBike(
            SeatedPelvisBase.X
                + ExtraPelvisFwdCm * ScaleH
                + TTBlend * 8.5 * ScaleH
                + State.StandWeight * 14.0 * ScaleH
                + State.DropsWeight * 2.6 * ScaleH
                + State.SuperTuckWeight * 9.5 * ScaleH
                + State.StandstillWeight * 11.5 * ScaleH,
            -FMath::Sin(BikeRockRad) * 58.0 * (1.0 - State.StandstillWeight * 0.82)
                + PedalPushWave * 1.4 * State.StandWeight * ActiveFactor
                - State.StandstillWeight * 6.5 * ScaleH,
            SeatedPelvisBase.Z
                - TTBlend * 1.5 * ScaleH
                + State.StandWeight * 2.4 * ScaleH
                - State.DropsWeight * 1.4 * ScaleH
                - State.SuperTuckWeight * 4.5 * ScaleH
                - State.StandstillWeight * 4.5 * ScaleH
                + DoubleFreqBob * (0.45 + State.StandWeight * 1.55) * ActiveFactor);

        SkelPelvisPitchDeg =
            -25.0f - State.DropsWeight * 10.0f - State.SuperTuckWeight * 14.0f - TTBlend * 15.0f
            + ExtraReachPitchDeg * 0.35f
            + State.StandWeight * 9.0f + State.TopsWeight * 6.0f
            + PelvisRot.Pitch * 0.25f;
        SkelPelvisPitchDeg = FMath::Lerp(SkelPelvisPitchDeg, -8.0f, State.StandstillWeight);
        SkelPelvisPitchDeg = FMath::Lerp(SkelPelvisPitchDeg, -5.0f, CelebBlend);

        const FRotator SkelPelvisRot(SkelPelvisPitchDeg, PelvisRot.Yaw, FMath::Lerp(PelvisRot.Roll, 5.5f, State.StandstillWeight));
        DeltaPelvis = FQuat(SkelPelvisRot);

        WorkPoseCS[IdxPelvis] = FTransform(
            DeltaPelvis * RefBoneCS[IdxPelvis].GetRotation(),
            SkelPelvisBike * InvS,
            RefBoneCS[IdxPelvis].GetScale3D());

        float TargetSpinePitchDeg = SpinePitchDeg
            + ExtraReachPitchDeg
            + State.TopsWeight * 10.5f
            - State.SuperTuckWeight * 22.0f;
        TargetSpinePitchDeg = FMath::Lerp(TargetSpinePitchDeg, -74.0f + ExtraReachPitchDeg * 0.5f, TTBlend);
        TargetSpinePitchDeg = FMath::Lerp(TargetSpinePitchDeg, -26.0f, State.StandstillWeight);
        TargetSpinePitchDeg = FMath::Lerp(TargetSpinePitchDeg, -11.0f, CelebBlend);
        TargetSpinePitchDeg = FMath::Clamp(TargetSpinePitchDeg, -82.0f, -8.0f);

        RemSpinePitchDeg = FMath::Clamp(TargetSpinePitchDeg - SkelPelvisPitchDeg, -66.0f, -4.0f);
        DeltaS1 = ChainBoneCS(
            IdxSpine1, IdxPelvis, DeltaPelvis,
            FQuat(FRotator(RemSpinePitchDeg * 0.36f, (SpineTwistYawDeg + FatigueSway) * 0.38f, SpineCounterRollDeg * 0.38f)));
        DeltaS2 = ChainBoneCS(
            IdxSpine2, IdxSpine1, DeltaS1,
            FQuat(FRotator(RemSpinePitchDeg * 0.35f, (SpineTwistYawDeg + FatigueSway) * 0.35f, SpineCounterRollDeg * 0.35f)));
        DeltaS3 = ChainBoneCS(
            IdxSpine3, IdxSpine2, DeltaS2,
            FQuat(FRotator(RemSpinePitchDeg * 0.29f, (SpineTwistYawDeg + FatigueSway) * 0.27f, SpineCounterRollDeg * 0.27f)));

        if (IdxClavR != INDEX_NONE && IdxUpArmR != INDEX_NONE)
        {
            const FVector ClavS = WorkPoseCS[IdxSpine3].GetLocation()
                + DeltaS3.RotateVector(RefBoneCS[IdxClavR].GetLocation() - RefBoneCS[IdxSpine3].GetLocation());
            const FVector ClavSpan = RefBoneCS[IdxUpArmR].GetLocation() - RefBoneCS[IdxClavR].GetLocation();
            const FVector Protract(3.6 + State.DropsWeight * 2.2 + TTBlend * 4.0, -(1.2 + TTBlend * 2.2), 0.5 + State.StandWeight * 2.0);
            return (ClavS + DeltaS3.RotateVector(ClavSpan + Protract)) * static_cast<double>(ScaleH);
        }
        return WorkPoseCS[IdxSpine3].GetLocation() * static_cast<double>(ScaleH);
    };

    FVector TestShoulderBike = EvaluatePelvisAndSpine(0.0f, 0.0f);
    if (bSolveBarReach)
    {
        float ExtraPitch = 0.0f;
        float ExtraFwd = 0.0f;
        for (int32 Iter = 0; Iter < 8; ++Iter)
        {
            const double Dist = (NominalAnchorBike - TestShoulderBike).Size();
            if (Dist <= MaxComfyAnchorDist) break;
            const double Excess = Dist - MaxComfyAnchorDist;
            ExtraPitch = FMath::Clamp(ExtraPitch - static_cast<float>(Excess * 1.65), -26.0f, 0.0f);
            ExtraFwd   = FMath::Clamp(ExtraFwd   + static_cast<float>(Excess * 0.30), 0.0f, 5.5f);
            TestShoulderBike = EvaluatePelvisAndSpine(ExtraPitch, ExtraFwd);
        }
    }

    // 3. Neck, Vestibular-Stabilized Head, Drink Tilt, Fatigue Drop, Shoulder-Check Glance & Idle Look-Around!
    const float TotalTorsoPitchDeg = -(SkelPelvisPitchDeg + RemSpinePitchDeg);
    const float DrinkTiltBack = (State.DrinkElapsedSec >= 0.0f)
        ? (FMath::SmoothStep(1.15f, 1.75f, State.DrinkElapsedSec) * (1.0f - FMath::SmoothStep(2.90f, 3.45f, State.DrinkElapsedSec)) * 15.0f)
        : 0.0f;
    const float ShoulderGlanceAlpha = (State.ShoulderCheckTimer > 0.0f)
        ? FMath::Sin(FMath::Clamp(State.ShoulderCheckTimer / 1.25f, 0.0f, 1.0f) * PI)
        : 0.0f;
    const float WaveNodDeg = (State.WaveTimer > 0.0f)
        ? (-FMath::Sin(FMath::Clamp(State.WaveTimer / 1.35f, 0.0f, 1.0f) * PI) * 8.5f)
        : 0.0f;
    const float IdleLookYawDeg = State.StandstillWeight * FMath::Sin(State.ElapsedSec * 0.65f) * 14.0f;
    const float TotalHeadYawDeg = HeadYawDeg + IdleLookYawDeg + State.ShoulderCheckSide * ShoulderGlanceAlpha * 46.0f;

    const float NeckLiftDeg = TotalTorsoPitchDeg * 0.42f + DrinkTiltBack * 0.35f + CelebBlend * 5.0f;
    const float HeadLiftDeg = TotalTorsoPitchDeg * 0.58f - 6.5f
        - State.DropsWeight * 3.5f
        - State.SuperTuckWeight * 4.5f
        - TTBlend * 4.0f
        - State.FatigueLevel * 6.5f
        + DrinkTiltBack * 0.65f
        + CelebBlend * 11.0f
        + WaveNodDeg
        + DoubleFreqBob * 0.65f * State.EffortLevel * ActiveFactor;

    const FQuat DeltaNeck = ChainBoneCS(
        IdxNeck, IdxSpine3, DeltaS3,
        FQuat(FRotator(NeckLiftDeg, TotalHeadYawDeg * 0.36f, HeadRollDeg * 0.35f)));
    const FQuat DeltaHead = ChainBoneCS(
        IdxHead, IdxNeck, DeltaNeck,
        FQuat(FRotator(HeadLiftDeg, TotalHeadYawDeg * 0.64f, HeadRollDeg * 0.65f)));

    // Compute exact Rider Mouth World/BikeRig position for Bidon Hydration Target!
    const FVector MouthBike = (WorkPoseCS[IdxHead].GetLocation() + DeltaHead.RotateVector(FVector(14.5, 0.0, 2.5))) * static_cast<double>(ScaleH);
    const FVector BrowBike  = (WorkPoseCS[IdxHead].GetLocation() + DeltaHead.RotateVector(FVector(13.5, 2.5, 9.5))) * static_cast<double>(ScaleH);

    if (IdxPonytail != INDEX_NONE)
    {
        const float WindLiftDeg = FMath::Clamp(SafeSpeed * 1.4f, 0.0f, 22.0f) + DoubleFreqBob * 3.5f * ActiveFactor;
        const float WindSwayDeg = FMath::Clamp(FMath::RadiansToDegrees(-State.SmoothLeanRad) * 0.45f, -14.0f, 14.0f)
            + FMath::Sin(State.ElapsedSec * (4.0f + SafeSpeed * 0.45f)) * FMath::Clamp(SafeSpeed * 0.35f, 0.5f, 5.5f);
        ChainBoneCS(IdxPonytail, IdxHead, DeltaHead, FQuat(FRotator(WindLiftDeg, WindSwayDeg, 0.0f)));
    }

    // 4. Exact 3D 2-Bone Leg IK + ZERO-TWIST Knee Hinge Alignment + Millimeter-Locked Cleat!
    const double CrankR = Anthro.CrankLenCm;
    const double BBX = Anthro.BottomBracket.X;
    const double BBZ = Anthro.BottomBracket.Z;
    // Exact ankle-to-cleat vector in MakeHuman hm08 cycling shoe (ankle=(0.8,±21.9,7.5), cleat=(11.8,±21.9,0.0))
    const FVector CleatOffsetBike = FVector(11.0, 0.0, -7.5) * static_cast<double>(ScaleH);

    auto SolveSkelLeg = [&](
        float Side,
        float LegTheta,
        int32 IdxThigh,
        int32 IdxCalf,
        int32 IdxFoot,
        int32 IdxToe)
    {
        if (IdxThigh == INDEX_NONE || IdxCalf == INDEX_NONE || IdxFoot == INDEX_NONE) return;

        // Exact skeletal bone lengths from SK_AlpenCyclist -> ZERO bone stretching or knee gap!
        const double RefThighLenBike = (RefBoneCS[IdxCalf].GetLocation() - RefBoneCS[IdxThigh].GetLocation()).Size() * static_cast<double>(ScaleH);
        const double RefShinLenBike  = (RefBoneCS[IdxFoot].GetLocation() - RefBoneCS[IdxCalf].GetLocation()).Size() * static_cast<double>(ScaleH);

        // Exact anatomical hip joint anchored rigidly to Pelvis (no detached hip drift!)
        const FVector HipOffCS = RefBoneCS[IdxThigh].GetLocation() - RefBoneCS[IdxPelvis].GetLocation();
        const FVector HipCS = WorkPoseCS[IdxPelvis].GetLocation() + DeltaPelvis.RotateVector(HipOffCS);
        const FVector HipBike = HipCS * static_cast<double>(ScaleH);

        const double PedalX = BBX + FMath::Sin(LegTheta) * CrankR;
        const double PedalY = Side * 11.8;
        const double PedalZ = BBZ + FMath::Cos(LegTheta) * CrankR;
        FVector PedalBike(PedalX, PedalY, PedalZ);

        float AnklePitchRad = ComputeAnklePitchRad(LegTheta, State.EffortLevel, State.StandWeight, State.CoastWeight);

        // Phase 3 Standstill Unclip: Left foot cleanly unclips and plants flat on asphalt while bike tilts -8.5 deg!
        const bool bUnclipLeft = (Side < 0.0f && State.StandstillWeight > 0.01f);
        if (bUnclipLeft)
        {
            const float U = State.StandstillWeight;
            const FVector GroundPlantBike(Anthro.BottomBracket.X - 6.0 * ScaleH, -25.5 * ScaleH, 2.2);
            PedalBike = FMath::Lerp(PedalBike, GroundPlantBike, static_cast<double>(U));
            AnklePitchRad = FMath::Lerp(AnklePitchRad, 0.0f, U);
        }

        const float AnklePitchDeg = FMath::RadiansToDegrees(AnklePitchRad);
        const FQuat FootDeltaQ = FQuat(FRotator(AnklePitchDeg, bUnclipLeft ? (-12.0f * State.StandstillWeight) : 0.0f, bUnclipLeft ? (8.5f * State.StandstillWeight) : 0.0f));
        const FVector AnkleBike = PedalBike - FootDeltaQ.RotateVector(CleatOffsetBike);

        // Exact 3D 2-bone Knee IK preserving exact RefThighLenBike & RefShinLenBike!
        const double TdcFactor = FMath::Max(0.0, static_cast<double>(FMath::Cos(LegTheta)));
        const double LatFlare = static_cast<double>(Side) * (
            0.03 + Anthro.KneeTdcClearanceCm * 0.018 * TdcFactor
            + FMath::Max(0.0, static_cast<double>(Side * State.SmoothLeanRad)) * 0.35 * FMath::Clamp(static_cast<double>(SafeSpeed) / 12.0, 0.0, 1.0)
            - 0.14 * State.SuperTuckWeight);
        const FVector KneePole = FVector(1.0, LatFlare, 0.18).GetSafeNormal();

        const FVector HipToAnkle = AnkleBike - HipBike;
        const double RawDist = HipToAnkle.Size();
        const double MaxLegD = RefThighLenBike + RefShinLenBike - 0.8;
        const double MinLegD = FMath::Abs(RefThighLenBike - RefShinLenBike) + 2.5;
        const double D = FMath::Clamp(RawDist, MinLegD, MaxLegD);
        const FVector LegDir = (RawDist > 1e-4) ? (HipToAnkle / RawDist) : FVector(0.0, 0.0, -1.0);
        const double CosA = FMath::Clamp(
            (RefThighLenBike * RefThighLenBike + D * D - RefShinLenBike * RefShinLenBike) / (2.0 * RefThighLenBike * D),
            -1.0, 1.0);
        const double SinA = FMath::Sqrt(FMath::Max(0.0, 1.0 - CosA * CosA));
        FVector BendDir = KneePole - LegDir * FVector::DotProduct(KneePole, LegDir);
        if (!BendDir.Normalize()) BendDir = FVector(1.0, 0.0, 0.0);
        const FVector KneeBike = HipBike + LegDir * (RefThighLenBike * CosA) + BendDir * (RefThighLenBike * SinA);

        const FVector KneeCS = KneeBike * InvS;
        const FVector AnkleCS = AnkleBike * InvS;

        // Shared sagittal knee hinge axis (+Y right) across BOTH Thigh & Calf -> 0.000 deg knee twist!
        FVector LiveKneeAxis = FVector::CrossProduct((KneeCS - HipCS).GetSafeNormal(), (AnkleCS - KneeCS).GetSafeNormal());
        if (LiveKneeAxis.SizeSquared() < 1e-4)
        {
            LiveKneeAxis = FVector(0.0, 1.0, 0.0);
        }
        else
        {
            LiveKneeAxis.Normalize();
            if (FVector::DotProduct(LiveKneeAxis, FVector(0.0, 1.0, 0.0)) < 0.0) LiveKneeAxis = -LiveKneeAxis;
        }

        AlignBoneCS_XY(IdxThigh, RefBoneCS[IdxCalf].GetLocation(), FVector(0.0, 1.0, 0.0), HipCS, KneeCS, LiveKneeAxis);
        AlignBoneCS_XY(IdxCalf,  RefBoneCS[IdxFoot].GetLocation(), FVector(0.0, 1.0, 0.0), KneeCS, AnkleCS, LiveKneeAxis);

        // Align cycling shoe dead-straight along bike forward (+X) at exact ankling pitch (removes rest-pose toe-out!)
        if (IdxToe != INDEX_NONE)
        {
            const FVector RefFootDir = (RefBoneCS[IdxToe].GetLocation() - RefBoneCS[IdxFoot].GetLocation()).GetSafeNormal();
            const double RefFootPitchDown = FMath::Asin(FMath::Clamp(RefFootDir.Z, -0.9, 0.9));
            const FVector CleanFootDir = FootDeltaQ.RotateVector(FVector(FMath::Cos(RefFootPitchDown), 0.0, FMath::Sin(RefFootPitchDown)));
            const FVector CleanFootY = FootDeltaQ.RotateVector(FVector(0.0, 1.0, 0.0));
            const FQuat CleanFootDeltaQ = AlignBoneCS_XY(
                IdxFoot, RefBoneCS[IdxToe].GetLocation(), FVector(0.0, 1.0, 0.0),
                AnkleCS, AnkleCS + CleanFootDir * 15.0, CleanFootY);
            ChainBoneCS(IdxToe, IdxFoot, CleanFootDeltaQ, FQuat::Identity);
        }
        else
        {
            WorkPoseCS[IdxFoot] = FTransform(FootDeltaQ * RefBoneCS[IdxFoot].GetRotation(), AnkleCS, RefBoneCS[IdxFoot].GetScale3D());
        }
    };

    SolveSkelLeg( 1.0f, State.CrankAngleRad,      IdxThighR, IdxCalfR, IdxFootR, IdxToeR);
    SolveSkelLeg(-1.0f, State.CrankAngleRad + PI, IdxThighL, IdxCalfL, IdxFootL, IdxToeL);

    // 5. Clavicular Protraction + ZERO-TWIST 3D Arm IK + 0.00 mm Handlebar & TT Pad Lock!
    auto SolveSkelArm = [&](
        float Side,
        int32 IdxClav,
        int32 IdxUpArm,
        int32 IdxLoArm,
        int32 IdxHand,
        int32 IdxIndex)
    {
        if (IdxClav == INDEX_NONE || IdxUpArm == INDEX_NONE || IdxLoArm == INDEX_NONE || IdxHand == INDEX_NONE) return;

        // Exact skeletal arm segment lengths from SK_AlpenCyclist (MakeHuman hm08)!
        const FVector RefUpVec = RefBoneCS[IdxLoArm].GetLocation() - RefBoneCS[IdxUpArm].GetLocation();
        const FVector RefLoVec = RefBoneCS[IdxHand].GetLocation()  - RefBoneCS[IdxLoArm].GetLocation();
        const double RefUpperArmLenBike = RefUpVec.Size() * static_cast<double>(ScaleH);
        const double RefForearmLenBike  = RefLoVec.Size() * static_cast<double>(ScaleH);

        // Exact anatomical elbow hinge normal in hm08 Rest Pose (non-zero because hm08 has natural ~45 deg rest elbow bend!)
        FVector RefElbowAxis = FVector::CrossProduct(RefUpVec.GetSafeNormal(), RefLoVec.GetSafeNormal());
        if (RefElbowAxis.SizeSquared() < 1e-4)
        {
            RefElbowAxis = FVector(0.0, -1.0, -Side * 0.25);
        }
        RefElbowAxis.Normalize();

        // Clavicle anchored rigidly to Spine3 with natural athletic forward protraction toward handlebars
        const FVector ClavStartCS = WorkPoseCS[IdxSpine3].GetLocation()
            + DeltaS3.RotateVector(RefBoneCS[IdxClav].GetLocation() - RefBoneCS[IdxSpine3].GetLocation());
        const FVector ClavLocalSpan = RefBoneCS[IdxUpArm].GetLocation() - RefBoneCS[IdxClav].GetLocation();
        const FVector ProtractOffset(
            3.6 + State.DropsWeight * 2.2 + TTBlend * 4.0,
            -Side * (1.2 + TTBlend * 2.2),
            0.5 + State.StandWeight * 2.0 + PedalPushWave * Side * 0.6 * State.StandWeight * ActiveFactor);
        const FVector ShoulderCS = ClavStartCS + DeltaS3.RotateVector(ClavLocalSpan + ProtractOffset);

        AlignBoneCS_XY(IdxClav, RefBoneCS[IdxUpArm].GetLocation(), FVector(0.0, 0.0, 1.0),
            ClavStartCS, ShoulderCS, DeltaS3.RotateVector(FVector(0.0, 0.0, 1.0)));

        const FVector ShoulderBike = ShoulderCS * static_cast<double>(ScaleH);

        // Compute exact handlebar grip target (Hoods/Drops/Tops/Tuck) matching BuildSteerCockpitMesh() millimeter-for-millimeter!
        const FVector LocalHood = LocalBarC + FVector(10.2, Side * Anthro.BarHalfWCm, 4.2);
        const FVector LocalTops = LocalBarC + FVector(0.8, Side * (Anthro.BarHalfWCm * 0.56), 1.5);
        const double GravelFlare = (BikeArchetype == EBikeArchetype::SwissGravel) ? 3.5 : 0.0;
        const FVector LocalDrop = LocalBarC + FVector(8.2, Side * (Anthro.BarHalfWCm + GravelFlare), -10.8);
        const FVector LocalTuck = LocalBarC + FVector(5.0, Side * 9.0, 2.2);
        FVector LocalTarget = FMath::Lerp(LocalHood, LocalDrop, static_cast<double>(State.DropsWeight));
        LocalTarget = FMath::Lerp(LocalTarget, LocalTops, static_cast<double>(State.TopsWeight));
        LocalTarget = FMath::Lerp(LocalTarget, LocalTuck, static_cast<double>(State.SuperTuckWeight));

        FVector PalmTargetBike = SteerXf.TransformPosition(LocalTarget);
        bool bHasGesture = false;

        // Phase 3 Expressive Upper-Body Gestures:
        if (CelebBlend > 0.005f)
        {
            bHasGesture = true;
            const FVector SaluteBike = ShoulderBike + FVector(
                6.0 * ScaleH,
                Side * (24.0 * ScaleH),
                44.0 * ScaleH + FMath::Sin(State.ElapsedSec * 9.0f) * 3.5);
            PalmTargetBike = FMath::Lerp(PalmTargetBike, SaluteBike, static_cast<double>(CelebBlend));
        }
        else if (Side > 0.0f && State.DrinkElapsedSec >= 0.0f)
        {
            bHasGesture = true;
            const float T = State.DrinkElapsedSec;
            const FVector CageGripBike = DowntubeBidonRestPos + FVector(2.0, 3.0, 2.0);
            const FVector MouthDrinkBike = MouthBike + FVector(10.5 * ScaleH, 3.5 * ScaleH, -5.5 * ScaleH);
            if (T < 0.85f)
            {
                PalmTargetBike = FMath::Lerp(PalmTargetBike, CageGripBike, static_cast<double>(FMath::SmoothStep(0.0f, 0.85f, T)));
            }
            else if (T < 1.65f)
            {
                PalmTargetBike = FMath::Lerp(CageGripBike, MouthDrinkBike, static_cast<double>(FMath::SmoothStep(0.85f, 1.65f, T)));
            }
            else if (T < 3.05f)
            {
                PalmTargetBike = MouthDrinkBike + FVector(0.0, 0.0, FMath::Sin((T - 1.65f) * 6.5f) * 1.1);
            }
            else if (T < 3.90f)
            {
                PalmTargetBike = FMath::Lerp(MouthDrinkBike, CageGripBike, static_cast<double>(FMath::SmoothStep(3.05f, 3.90f, T)));
            }
            else
            {
                PalmTargetBike = FMath::Lerp(CageGripBike, PalmTargetBike, static_cast<double>(FMath::SmoothStep(3.90f, 4.60f, T)));
            }

            if (DowntubeBidonMesh)
            {
                if (T >= 0.85f && T <= 3.90f)
                {
                    const float TiltW = FMath::SmoothStep(1.25f, 1.75f, T) * (1.0f - FMath::SmoothStep(2.90f, 3.35f, T));
                    const FVector BottlePos = PalmTargetBike + FVector(-2.5 * TiltW, -1.8, 3.5 + 3.0 * TiltW);
                    const FRotator BottleRot = FMath::Lerp(DowntubeBidonRestRot, FRotator(128.0f, 0.0f, -12.0f), TiltW);
                    DowntubeBidonMesh->SetRelativeLocationAndRotation(BottlePos, BottleRot);
                }
                else
                {
                    DowntubeBidonMesh->SetRelativeLocationAndRotation(DowntubeBidonRestPos, DowntubeBidonRestRot);
                }
            }
        }
        else if (Side > 0.0f && State.BrowWipeTimer > 0.0f)
        {
            bHasGesture = true;
            const float W = FMath::Sin(FMath::Clamp(State.BrowWipeTimer / 1.65f, 0.0f, 1.0f) * PI);
            const FVector WipeTarget = BrowBike + FVector(4.0, FMath::Sin(State.ElapsedSec * 12.0f) * 5.0, 0.0);
            PalmTargetBike = FMath::Lerp(PalmTargetBike, WipeTarget, static_cast<double>(W));
        }
        else if (Side < 0.0f && State.WaveTimer > 0.0f)
        {
            bHasGesture = true;
            const float W = FMath::Sin(FMath::Clamp(State.WaveTimer / 1.35f, 0.0f, 1.0f) * PI);
            const FVector WaveTarget = PalmTargetBike + FVector(-2.0, -7.0 * ScaleH, 16.0 * ScaleH);
            PalmTargetBike = FMath::Lerp(PalmTargetBike, WaveTarget, static_cast<double>(W));
        }
        else if (Side > 0.0f && DowntubeBidonMesh)
        {
            DowntubeBidonMesh->SetRelativeLocationAndRotation(DowntubeBidonRestPos, DowntubeBidonRestRot);
        }

        FVector ElbowBike, WristTargetBike;
        if (TTBlend > 0.5f && !bHasGesture)
        {
            // TRUE TIME-TRIAL AERO POSITION: Elbows press FLUSH into elevated carbon TT armrest pads (Z=7.0+0.95),
            // forearms rest straight along carbon extensions, gloved hands wrap around upturned tips!
            const FVector PadElbowTarget = SteerXf.TransformPosition(LocalBarC + FVector(-0.5, Side * 9.5, 8.1));
            const FVector ExtTipTarget   = SteerXf.TransformPosition(LocalBarC + FVector(28.5, Side * 6.6, 13.6));

            // Keep exact humerus length from shoulder down onto the pad (closed-form spine guarantees 0.00 mm pad gap!)
            const FVector ShToPad = PadElbowTarget - ShoulderBike;
            const double PadD = ShToPad.Size();
            ElbowBike = (PadD > 1e-4)
                ? (ShoulderBike + (ShToPad / PadD) * FMath::Min(PadD, RefUpperArmLenBike))
                : (ShoulderBike + FVector(0.0, 0.0, -RefUpperArmLenBike));

            // Forearm runs straight along the carbon aero extension from elbow pad forward to upturned shifter tip!
            const FVector ExtDir = (ExtTipTarget - ElbowBike).GetSafeNormal();
            WristTargetBike = ElbowBike + ExtDir * RefForearmLenBike;
            PalmTargetBike  = WristTargetBike + ExtDir * PalmGripOffsetBike;
        }
        else
        {
            // Road / Climber / Gravel: Gloved palm center locks DIRECTLY onto the brake hood / drop / tops tube!
            const FVector GripFwdDir = SteerXf.TransformVector(FVector(1.0, 0.0, State.DropsWeight > 0.5f ? -0.15 : 0.32)).GetSafeNormal();
            WristTargetBike = PalmTargetBike - GripFwdDir * PalmGripOffsetBike;

            // Safety bound only at 99.2% physical arm span (closed-form spine solver keeps actual reach ~88-90%!)
            const FVector ShToWr = WristTargetBike - ShoulderBike;
            const double MaxSafeReach = (RefUpperArmLenBike + RefForearmLenBike) * 0.992;
            if (ShToWr.Size() > MaxSafeReach)
            {
                WristTargetBike = ShoulderBike + ShToWr.GetSafeNormal() * MaxSafeReach;
                PalmTargetBike = WristTargetBike + GripFwdDir * PalmGripOffsetBike;
            }

            ElbowBike = SolveArmElbowIK_3D(
                ShoulderBike, WristTargetBike, Side,
                RefUpperArmLenBike, RefForearmLenBike, State.DropsWeight);
        }

        const FVector ElbowCS = ElbowBike * InvS;
        const FVector WristCS = WristTargetBike * InvS;
        const FVector PalmCS  = PalmTargetBike * InvS;

        // Shared anatomical elbow hinge normal across BOTH UpperArm & LowerArm -> 0.000 deg elbow twist!
        const FVector LiveUpDir = (ElbowCS - ShoulderCS).GetSafeNormal();
        const FVector LiveLoDir = (WristCS - ElbowCS).GetSafeNormal();
        FVector LiveElbowAxis = FVector::CrossProduct(LiveUpDir, LiveLoDir);
        if (LiveElbowAxis.SizeSquared() < 1e-4)
        {
            LiveElbowAxis = FVector(0.0, -1.0, -Side * 0.25);
        }
        LiveElbowAxis.Normalize();

        AlignBoneCS_XY(IdxUpArm, RefBoneCS[IdxLoArm].GetLocation(), RefElbowAxis, ShoulderCS, ElbowCS, LiveElbowAxis);
        const FQuat LoArmDeltaQ = AlignBoneCS_XY(
            IdxLoArm, RefBoneCS[IdxHand].GetLocation(), RefElbowAxis, ElbowCS, WristCS, LiveElbowAxis);

        // Continuous shortest-arc wrist alignment from LowerArm -> 0.000 deg wrist candy-wrapper pinch!
        const FVector HandRefEndCS = (IdxIndex != INDEX_NONE)
            ? RefBoneCS[IdxIndex].GetLocation()
            : (RefBoneCS[IdxHand].GetLocation() + FVector(8.0, 0.0, -3.0));
        const FVector RefHandDir = (HandRefEndCS - RefBoneCS[IdxHand].GetLocation()).GetSafeNormal();
        const FVector CurHandDir = LoArmDeltaQ.RotateVector(RefHandDir).GetSafeNormal();
        const FVector TargetHandDir = (PalmCS - WristCS).GetSafeNormal();
        const FQuat WristBendQ = (!CurHandDir.IsNearlyZero() && !TargetHandDir.IsNearlyZero())
            ? FQuat::FindBetweenNormals(CurHandDir, TargetHandDir)
            : FQuat::Identity;
        const FQuat HandDeltaQ = WristBendQ * LoArmDeltaQ;
        WorkPoseCS[IdxHand] = FTransform(HandDeltaQ * RefBoneCS[IdxHand].GetRotation(), WristCS, RefBoneCS[IdxHand].GetScale3D());
        if (IdxIndex != INDEX_NONE)
        {
            ChainBoneCS(IdxIndex, IdxHand, HandDeltaQ, FQuat(FRotator(-12.0f, 0.0f, 0.0f)));
        }
    };

    SolveSkelArm(-1.0f, IdxClavL, IdxUpArmL, IdxLoArmL, IdxHandL, IdxIndexL);
    SolveSkelArm( 1.0f, IdxClavR, IdxUpArmR, IdxLoArmR, IdxHandR, IdxIndexR);

    // 6. Convert Component-Space Pose -> RefSkeleton Local Space & Push to Native C++ AnimInstance!
    for (int32 i = 0; i < NumBones; ++i)
    {
        const int32 ParentIdx = RefBoneParents[i];
        WorkPoseLocal[i] = (ParentIdx == INDEX_NONE)
            ? WorkPoseCS[i]
            : WorkPoseCS[i].GetRelativeTransform(WorkPoseCS[ParentIdx]);
        WorkPoseLocal[i].NormalizeRotation();
    }
    AnimInst->SetTargetLocalBoneTransforms(WorkPoseLocal);

    // 7. Drive All 6 Native UE5 Morph Targets (Sex, BMI Volume, Power-Stroke Quad Flex, Breathing, Ponytail)!
    const float SexFemWeight = (CurrentProfile.Sex == TEXT("female"))
        ? 1.0f
        : ((CurrentProfile.Sex == TEXT("other")) ? 0.5f : 0.0f);
    const float BmiWeight = FMath::Clamp((Anthro.Bmi - 22.2f) / 7.5f, -0.80f, 1.05f);
    const float PowerFlexScale = FMath::Clamp(State.EffortLevel * 1.10f + State.StandWeight * 0.35f, 0.0f, 1.0f) * ActiveFactor;
    const float QuadRWeight = FMath::Max(0.0f, FMath::Sin(State.CrankAngleRad)) * PowerFlexScale;
    const float QuadLWeight = FMath::Max(0.0f, FMath::Sin(State.CrankAngleRad + PI)) * PowerFlexScale;
    const float BreathMorph = BreathWave * (0.28f + State.EffortLevel * 0.72f + State.FatigueLevel * 0.35f);
    const float PonytailWeight =
        (CurrentProfile.HairStyle == TEXT("ponytail")) ? 1.0f :
        ((CurrentProfile.HairStyle == TEXT("short")) ? 0.0f :
        ((CurrentProfile.Sex == TEXT("female")) ? 1.0f : 0.0f));

    const float WinterPuffWeight =
        (ActiveApparelTier == ECyclistApparelTier::WinterThermal) ? 1.0f :
        ((ActiveApparelTier == ECyclistApparelTier::RainShell) ? 0.38f :
        ((ActiveApparelTier == ECyclistApparelTier::CoolSpringAutumn) ? 0.15f : 0.0f));

    CyclistSkelMesh->SetMorphTarget(TEXT("SexFem"), SexFemWeight, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("BmiVolume"), BmiWeight, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("QuadFlexL"), QuadLWeight, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("QuadFlexR"), QuadRWeight, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("BreathExpand"), BreathMorph, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("PonytailShow"), PonytailWeight, false);
    CyclistSkelMesh->SetMorphTarget(TEXT("WinterKitPuff"), WinterPuffWeight, false);
}

void UAlpenRideCyclistComponent::UpdateDrivetrainAndEffects(float Dt, float SafeSpeed, float SafeCadence, bool bCoasting)
{
    // 1. UV-Scrolling Linked Roller Chain (advances strictly at crank RPM x front chainring teeth; stops when coasting!)
    if (!bCoasting && SafeCadence > 0.5f)
    {
        const float LinksPerSec = (SafeCadence / 60.0f) * (static_cast<float>(FrontChainringTeeth) / 36.0f) * 1.85f;
        ChainScrollPhase = FMath::Fmod(ChainScrollPhase + LinksPerSec * Dt, 100.0f);
    }
    if (ChainDynMat)
    {
        ChainDynMat->SetScalarParameterValue(TEXT("ChainPhase"), ChainScrollPhase);
    }

    // 2. Live 12-Speed Shifting Rear Derailleur (translates laterally across 11T..34T cassette cogs + tilts cage!)
    const float TargetCogNorm = FMath::Clamp((static_cast<float>(RearCassetteTeeth) - 11.0f) / 23.0f, 0.0f, 1.0f);
    SmoothDerailleurNorm += (TargetCogNorm - SmoothDerailleurNorm) * (1.0f - FMath::Exp(-Dt * 12.0f));
    if (DerailleurPivot)
    {
        // 11T outer small cog sits at Y = +5.0 cm; 34T inner climbing cog sits at Y = +2.3 cm
        const float CageY = FMath::Lerp(5.0f, 2.3f, SmoothDerailleurNorm);
        const float CagePitchDeg = FMath::Lerp(-14.0f, 12.0f, SmoothDerailleurNorm);
        DerailleurPivot->SetRelativeLocationAndRotation(
            FVector(Anthro.RearAxleX, CageY, Anthro.WheelRadiusCm - 2.0f),
            FRotator(CagePitchDeg, 0.0f, 0.0f));
    }

    // 3. High-Speed Motion-Blurred Wheel Spoke Disc (smooth cross-fade above 18-32 km/h to eliminate video strobing!)
    if (SpokeBlurDynMat)
    {
        const float BlurOp = FMath::Clamp((SafeSpeed - 4.8f) / 5.5f, 0.0f, 1.0f);
        SpokeBlurDynMat->SetScalarParameterValue(TEXT("BlurOpacity"), BlurOp);
        SpokeBlurDynMat->SetScalarParameterValue(TEXT("SpinPhase"), State.ElapsedSec * (6.0f + SafeSpeed * 1.4f));
    }
    const bool bShowBlur = (SafeSpeed > 4.6f) && bIsVisible;
    if (RearSpokeBlurMesh)
    {
        const bool bRearBlur = bShowBlur && (BikeArchetype != EBikeArchetype::TimeTrial);
        if (RearSpokeBlurMesh->IsVisible() != bRearBlur) RearSpokeBlurMesh->SetVisibility(bRearBlur);
    }
    if (FrontSpokeBlurMesh && FrontSpokeBlurMesh->IsVisible() != bShowBlur)
    {
        FrontSpokeBlurMesh->SetVisibility(bShowBlur);
    }

    // 4. Dual-Mode 3D Rear Radar / Taillight Pulse (calm 1.2 Hz cruise -> rapid 4.5 Hz radar traffic alert!)
    if (TaillightDynMat)
    {
        const float PulseHz = bTrafficApproaching ? 4.5f : (bWeatherWantsClearLens ? 1.8f : 1.15f);
        const float Wave = 0.5f + 0.5f * FMath::Sin(State.ElapsedSec * PulseHz * 2.0f * PI);
        const float Pulse = bTrafficApproaching ? (0.35f + 0.95f * FMath::Pow(Wave, 2.0f)) : (0.45f + 0.55f * Wave);
        TaillightDynMat->SetScalarParameterValue(TEXT("PulseIntensity"), Pulse);
    }

    // 5. Dynamic Rear-Wheel Wet/Slush Spray Rooster-Tail (active on wet/rainy/slushy asphalt > 14 km/h!)
    const bool bSprayActive = bRearSprayReady && RearSprayISM && bIsVisible && (CurrentWetness > 0.28f) && (SafeSpeed > 3.8f);
    if (RearSprayISM)
    {
        if (RearSprayISM->IsVisible() != bSprayActive)
        {
            RearSprayISM->SetVisibility(bSprayActive);
        }
        if (bSprayActive)
        {
            RearSprayTimeSec += Dt * (1.2f + SafeSpeed * 0.14f);
            const float Intensity = FMath::Clamp(CurrentWetness * ((SafeSpeed - 3.5f) / 10.0f), 0.15f, 1.0f);
            TArray<FTransform> SX;
            SX.SetNumUninitialized(8);
            for (int32 i = 0; i < 8; ++i)
            {
                const float Life = FMath::Fmod(RearSprayTimeSec + static_cast<float>(i) / 8.0f, 1.0f);
                const float BackX = Anthro.RearAxleX - Anthro.WheelRadiusCm - 4.0f - Life * (32.0f + SafeSpeed * 4.5f);
                const float LiftZ = 14.0f + Life * (44.0f * Intensity) - Life * Life * 18.0f;
                const float SpreadY = FMath::Sin(Life * 14.0f + i * 2.1f) * (2.5f + Life * 8.0f);
                const float Sc = FMath::Lerp(0.05f, 0.28f * Intensity, Life) * FMath::Clamp((1.0f - Life) * 2.5f, 0.0f, 1.0f);
                SX[i] = FTransform(FRotator::ZeroRotator, FVector(BackX, SpreadY, FMath::Max(4.0f, LiftZ)), FVector(FMath::Max(0.005f, Sc)));
            }
            RearSprayISM->BatchUpdateInstancesTransforms(0, SX, false, true, true);
        }
    }
}
