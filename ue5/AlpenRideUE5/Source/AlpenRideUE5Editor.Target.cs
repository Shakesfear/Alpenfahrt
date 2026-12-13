using UnrealBuildTool;

public class AlpenRideUE5EditorTarget : TargetRules
{
    public AlpenRideUE5EditorTarget(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Editor;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("AlpenRideUE5");
    }
}
