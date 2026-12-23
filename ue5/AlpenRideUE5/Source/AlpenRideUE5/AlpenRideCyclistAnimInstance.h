#pragma once

#include "CoreMinimal.h"
#include "Animation/AnimInstance.h"
#include "Animation/AnimInstanceProxy.h"
#include "AlpenRideCyclistAnimInstance.generated.h"

/**
 * Thread-safe evaluation proxy that writes exact analytical bike-fit IK local bone transforms
 * directly into UE 5.9's FCompactPose while preserving native Morph Targets and Skeletal LODs.
 */
USTRUCT()
struct FAlpenRideCyclistAnimInstanceProxy : public FAnimInstanceProxy
{
    GENERATED_BODY()

    FAlpenRideCyclistAnimInstanceProxy() = default;
    explicit FAlpenRideCyclistAnimInstanceProxy(UAnimInstance* InAnimInstance)
        : FAnimInstanceProxy(InAnimInstance)
    {}

    virtual void PreUpdate(UAnimInstance* InAnimInstance, float DeltaSeconds) override;
    virtual bool Evaluate(FPoseContext& Output) override;

    TArray<FTransform> LocalBoneTransforms;
    bool bHasCustomPose = false;
};

/**
 * Lightweight native C++ AnimInstance for SK_AlpenCyclist (zero AnimBP overhead,
 * supports all 6 Morph Targets + LOD0/LOD1/LOD2 on a single USkeletalMeshComponent).
 */
UCLASS(Transient)
class ALPENRIDEUE5_API UAlpenRideCyclistAnimInstance : public UAnimInstance
{
    GENERATED_BODY()

public:
    /** Called on GameThread by UAlpenRideCyclistComponent every frame with RefSkeleton-indexed local poses. */
    void SetTargetLocalBoneTransforms(const TArray<FTransform>& InLocalTransforms)
    {
        TargetLocalBoneTransforms = InLocalTransforms;
        bHasTargetPose = (TargetLocalBoneTransforms.Num() > 0);
    }

    const TArray<FTransform>& GetTargetLocalBoneTransforms() const { return TargetLocalBoneTransforms; }
    bool HasTargetPose() const { return bHasTargetPose; }

protected:
    virtual FAnimInstanceProxy* CreateAnimInstanceProxy() override
    {
        return new FAlpenRideCyclistAnimInstanceProxy(this);
    }

    virtual void DestroyAnimInstanceProxy(FAnimInstanceProxy* InProxy) override
    {
        delete InProxy;
    }

private:
    TArray<FTransform> TargetLocalBoneTransforms;
    bool bHasTargetPose = false;
};
