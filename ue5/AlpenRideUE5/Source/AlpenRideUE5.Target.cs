using UnrealBuildTool;

public class AlpenRideUE5Target : TargetRules
{
    public AlpenRideUE5Target(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.V5;
        IncludeOrderVersion = EngineIncludeOrderVersion.Unreal5_5;
        ExtraModuleNames.Add("AlpenRideUE5");
    }
}
