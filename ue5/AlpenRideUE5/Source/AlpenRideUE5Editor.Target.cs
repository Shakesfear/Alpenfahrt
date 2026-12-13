using UnrealBuildTool;

public class AlpenRideUE5EditorTarget : TargetRules
{
    public AlpenRideUE5EditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_5;
        ExtraModuleNames.Add("AlpenRideUE5");
    }
}
