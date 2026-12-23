#include "AlpenRideCyclistAnimInstance.h"
#include "Animation/AnimNodeBase.h"
#include "BoneContainer.h"

void FAlpenRideCyclistAnimInstanceProxy::PreUpdate(UAnimInstance* InAnimInstance, float DeltaSeconds)
{
    FAnimInstanceProxy::PreUpdate(InAnimInstance, DeltaSeconds);

    if (const UAlpenRideCyclistAnimInstance* CyclistAnim = Cast<UAlpenRideCyclistAnimInstance>(InAnimInstance))
    {
        bHasCustomPose = CyclistAnim->HasTargetPose();
        if (bHasCustomPose)
        {
            LocalBoneTransforms = CyclistAnim->GetTargetLocalBoneTransforms();
        }
    }
}

bool FAlpenRideCyclistAnimInstanceProxy::Evaluate(FPoseContext& Output)
{
    Output.ResetToRefPose();
    if (!bHasCustomPose || LocalBoneTransforms.Num() == 0)
    {
        return true;
    }

    const TArray<FBoneIndexType>& MeshBoneIndices = Output.Pose.GetBoneContainer().GetBoneIndicesArray();
    for (FCompactPoseBoneIndex CompactIdx : Output.Pose.ForEachBoneIndex())
    {
        const int32 MeshBoneIdx = MeshBoneIndices[CompactIdx.GetInt()];
        if (LocalBoneTransforms.IsValidIndex(MeshBoneIdx))
        {
            Output.Pose[CompactIdx] = LocalBoneTransforms[MeshBoneIdx];
        }
    }
    return true;
}
