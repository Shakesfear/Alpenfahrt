using UnrealBuildTool;

public class AlpenRideUE5Target : TargetRules
{
    public AlpenRideUE5Target(TargetInfo Target) : base(Target)
    {
        Type = TargetType.Game;
        DefaultBuildSettings = BuildSettingsVersion.Latest;
        IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
        ExtraModuleNames.Add("AlpenRideUE5");
    }
}
