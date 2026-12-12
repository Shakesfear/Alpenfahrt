namespace AlpenRide.Core;

public sealed class RideSample
{
    /** Elapsed seconds since ride start */
    public double ElapsedSec { get; set; }
    public double Lat { get; set; }
    public double Lon { get; set; }
    public double ElevationM { get; set; }
    public double DistanceM { get; set; }
    public double SpeedMs { get; set; }
    public double PowerW { get; set; }
    public double CadenceRpm { get; set; }
    public double? HeartRateBpm { get; set; }
    public double Grade { get; set; }
}

public sealed class RideSession
{
    public string Id { get; set; } = string.Empty;
    public string RouteId { get; set; } = string.Empty;
    public string RouteName { get; set; } = string.Empty;
    public long StartedAtUnixMs { get; set; }
    public double DurationSec { get; set; }
    public double TotalDistanceM { get; set; }
    public double TotalAscentM { get; set; }
    public double AvgPowerW { get; set; }
    public double MaxPowerW { get; set; }
    public double AvgSpeedKmh { get; set; }
    public double? AvgHeartRateBpm { get; set; }
    public double AvgCadenceRpm { get; set; }
    public List<RideSample> Samples { get; set; } = new();
}

public sealed class RideSummary
{
    public string Id { get; set; } = string.Empty;
    public string RouteId { get; set; } = string.Empty;
    public string RouteName { get; set; } = string.Empty;
    public long StartedAtUnixMs { get; set; }
    public double DurationSec { get; set; }
    public double TotalDistanceM { get; set; }
    public double TotalAscentM { get; set; }
    public double AvgPowerW { get; set; }
    public double AvgSpeedKmh { get; set; }
    public double? AvgHeartRateBpm { get; set; }
    public int SampleCount { get; set; }
}
