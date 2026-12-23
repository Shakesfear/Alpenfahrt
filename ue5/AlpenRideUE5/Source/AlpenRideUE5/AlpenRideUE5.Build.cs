using UnrealBuildTool;

public class AlpenRideUE5 : ModuleRules
{
    public AlpenRideUE5(ReadOnlyTargetRules Target) : base(Target)
    {
        PCHUsage = PCHUsageMode.UseExplicitOrSharedPCHs;

        PublicDependencyModuleNames.AddRange(new string[]
        {
            "Core",
            "CoreUObject",
            "Engine",
            "SlateCore",
            "InputCore",
            "HTTP",
            "WebSockets",
            "Json",
            "JsonUtilities",
            "ProceduralMeshComponent",
            "CesiumRuntime",
            "RHI"
        });
    }
}
