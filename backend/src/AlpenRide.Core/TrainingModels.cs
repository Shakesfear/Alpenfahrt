namespace AlpenRide.Core;

public sealed class RiderAppearanceDto
{
    public string KitPreset { get; set; } = "swiss_national";
    public string JerseyHex { get; set; } = "#d6141a";
    public string AccentHex { get; set; } = "#d6141a";
    public bool ShowSwissCross { get; set; } = true;
    public string SkinToneHex { get; set; } = "#d6a488";
    public string HairColorHex { get; set; } = "#3b281c";
    public string HairStyle { get; set; } = "auto";
    public string HelmetHex { get; set; } = "#f0f2f5";
    public string EyewearTint { get; set; } = "auto";
    public string BikeArchetype { get; set; } = "aero_road";
    public string BikePaintHex { get; set; } = "#d6141a";
    public string WheelDepthMm { get; set; } = "auto";
    public string TireSidewall { get; set; } = "auto";
    public string WeatherKitMode { get; set; } = "auto";
}

public sealed class AthleteProfile
{
    public double WeightKg { get; set; } = 75.0;
    public double HeightCm { get; set; } = 178.0;
    public double BikeWeightKg { get; set; } = 8.2;
    public double FtpW { get; set; } = 260.0;
    public int Age { get; set; } = 38;
    public string Sex { get; set; } = "male"; // male | female | other
    public int RestingHrBpm { get; set; } = 55;
    public int? MaxHrBpm { get; set; }
    public int? LthrBpm { get; set; }
    public RiderAppearanceDto? Appearance { get; set; }
    public long UpdatedAtUnixMs { get; set; }

    public int EffectiveMaxHrBpm() =>
        MaxHrBpm is >= 120 and <= 225 ? MaxHrBpm.Value : (int)Math.Round(208.0 - 0.7 * Math.Clamp(Age, 14, 90));

    public int EffectiveLthrBpm()
    {
        var maxHr = EffectiveMaxHrBpm();
        return LthrBpm is >= 100 ? Math.Min(maxHr - 3, LthrBpm.Value) : (int)Math.Round(maxHr * 0.88);
    }

    public double TrimpSexFactor() => Sex.ToLowerInvariant() switch
    {
        "female" or "f" => 1.67,
        "other" => 1.80,
        _ => 1.92,
    };
}

public sealed class StoredWorkout
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Author { get; set; } = "AlpenRide";
    public string Description { get; set; } = string.Empty;
    public string Category { get; set; } = "Custom";
    public List<string> Tags { get; set; } = new();
    public double DurationSec { get; set; }
    public double EstimatedTss { get; set; }
    public double IntensityFactor { get; set; }
    public string ZwoXml { get; set; } = string.Empty;
    public string Source { get; set; } = "custom"; // custom | builtin | plan
    public long CreatedAtUnixMs { get; set; }
}

public sealed class StravaAuthRecord
{
    public string ClientId { get; set; } = string.Empty;
    public string ClientSecret { get; set; } = string.Empty;
    public string AccessToken { get; set; } = string.Empty;
    public string RefreshToken { get; set; } = string.Empty;
    public long ExpiresAtUnixSec { get; set; }
    public long? AthleteId { get; set; }
    public string? AthleteName { get; set; }
    public double? AthleteWeightKg { get; set; }
    public double? AthleteFtpW { get; set; }
    public string? AthleteSex { get; set; }
    public bool AutoUpload { get; set; }
    public long? LastSyncAtUnixMs { get; set; }
    public int RateLimitShortUsage { get; set; }
    public int RateLimitShortCap { get; set; } = 200;
    public int RateLimitDailyUsage { get; set; }
    public int RateLimitDailyCap { get; set; } = 2000;
}

public sealed class StravaStatusDto
{
    public bool Configured { get; set; }
    public bool Connected { get; set; }
    public string ClientId { get; set; } = string.Empty;
    public bool HasClientSecret { get; set; }
    public long? AthleteId { get; set; }
    public string? AthleteName { get; set; }
    public double? AthleteWeightKg { get; set; }
    public double? AthleteFtpW { get; set; }
    public string? AthleteSex { get; set; }
    public bool AutoUpload { get; set; }
    public long? LastSyncAtUnixMs { get; set; }
    public int SyncedRideCount { get; set; }
    public int RateLimitShortUsage { get; set; }
    public int RateLimitShortCap { get; set; } = 200;
    public int RateLimitDailyUsage { get; set; }
    public int RateLimitDailyCap { get; set; } = 2000;
}

public sealed class StravaSyncStateDto
{
    public bool Running { get; set; }
    public string Phase { get; set; } = "idle";
    public int TotalActivitiesFound { get; set; }
    public int SummariesSaved { get; set; }
    public int StreamsFetched { get; set; }
    public int StreamsSkippedCached { get; set; }
    public bool HitRateLimitGuard { get; set; }
    public string? Error { get; set; }
    public long? CompletedAtUnixMs { get; set; }
}

public sealed class PmcDailyPoint
{
    public string Date { get; set; } = string.Empty; // yyyy-MM-dd
    public double Tss { get; set; }
    public double Ctl { get; set; }
    public double Atl { get; set; }
    public double Tsb { get; set; }
    public double DurationHours { get; set; }
    public int RideCount { get; set; }
}

public sealed class PowerDurationPoint
{
    public int DurationSec { get; set; }
    public string Label { get; set; } = string.Empty;
    public double Watts { get; set; }
    public double WattsPerKg { get; set; }
    public string? SourceRideId { get; set; }
    public string? SourceDate { get; set; }
}

public sealed class ZoneDistributionBucket
{
    public string Label { get; set; } = string.Empty;
    public double Minutes { get; set; }
    public double Percent { get; set; }
    public string Color { get; set; } = "#94a3b8";
}

public sealed class FitnessTrendPoint
{
    public string Date { get; set; } = string.Empty; // yyyy-MM-dd
    public string RideId { get; set; } = string.Empty;
    public string RideName { get; set; } = string.Empty;
    public double? Vo2MaxRaw { get; set; }
    public double? Vo2MaxSmoothed { get; set; }
    public string? Vo2MaxMethod { get; set; } // power_hr | map_5m | ftp_est
    public double? EstimatedFtpW { get; set; }
    public double? EfficiencyFactor { get; set; } // NP / AvgHR
    public double Ctl { get; set; }
    public double Atl { get; set; }
    public double Tsb { get; set; }
}

public sealed class TrainingAnalyticsReport
{
    public int WindowDays { get; set; } = 180;
    public int TotalRides { get; set; }
    public int PowerRides { get; set; }
    public int HrOnlyRides { get; set; }
    public double TotalHours { get; set; }
    public double TotalDistanceKm { get; set; }
    public double TotalAscentM { get; set; }
    public double TotalTss { get; set; }
    public double AvgWeeklyHours28d { get; set; }
    public double AvgWeeklyTss28d { get; set; }
    public double CurrentCtl { get; set; }
    public double CurrentAtl { get; set; }
    public double CurrentTsb { get; set; }
    public double Acwr { get; set; }
    public double RampRate4Wk { get; set; }
    public double ConsistencyPct { get; set; }
    public bool IsColdStart { get; set; }
    public double ConfiguredFtpW { get; set; }
    public double? EstimatedFtpW { get; set; }
    public double? FtpDelta30dW { get; set; }
    public double FtpWkg { get; set; }
    public string CogganCategory { get; set; } = "Untrained";
    public double? CriticalPowerW { get; set; }
    public double? WPrimeKj { get; set; }
    // Comprehensive Fitness, VO2max, Fatigue & Training Readiness Assessment
    public double? CurrentVo2Max { get; set; }
    public double? Vo2MaxDelta30d { get; set; }
    public string Vo2MaxClassification { get; set; } = "Baseline";
    public string FitnessTrendLabel { get; set; } = "Building";
    public double FitnessDelta28d { get; set; }
    public int FatigueScore { get; set; } // 0 (fresh) .. 100 (exhausted)
    public string FatigueLabel { get; set; } = "Fresh";
    public double Recent48hTss { get; set; }
    public int TrainingReadinessScore { get; set; } // 0 .. 100
    public string TrainingReadinessLabel { get; set; } = "Ready";
    public string TrainingReadinessAdvice { get; set; } = string.Empty;
    public double? LatestEfficiencyFactor { get; set; }
    public double? EfficiencyFactorDelta30d { get; set; }
    public double? AvgAerobicDecouplingPct { get; set; } // Pw:Hr cardiac drift (<5% = strong aerobic durability)
    public double? FractionalUtilizationPct { get; set; } // eFTP / 5-min MAP %
    public double? AvgVariabilityIndex { get; set; }      // NP / AvgPower
    public double? AvgIntensityFactor { get; set; }
    public double? AvgCadenceRpm { get; set; }
    public double? ObservedMaxHrBpm { get; set; }
    public double TotalWorkKj { get; set; }
    public double Last7dHours { get; set; }
    public double Last7dTss { get; set; }
    public double TrainingMonotony7d { get; set; }        // Foster monotony (Mean / SD of daily TSS; >2.0 = monotonous stress)
    public double TrainingStrain7d { get; set; }          // Foster strain (Weekly TSS * Monotony)
    public int? DaysSinceLastRide { get; set; }
    public int ActiveDaysLast28d { get; set; }
    public double LongestRideKm { get; set; }
    public double LongestRideHours { get; set; }
    public double BiggestTssRide { get; set; }
    public List<string> ExecutiveSummaryParagraphs { get; set; } = new();
    public List<string> AnalysisInsights { get; set; } = new();
    public List<FitnessTrendPoint> FitnessTrend { get; set; } = new();
    public string Phenotype { get; set; } = "All-Rounder";
    public string PrimaryLimiter { get; set; } = string.Empty;
    public string IntensityDiagnosis { get; set; } = string.Empty;
    public List<PmcDailyPoint> PmcHistory { get; set; } = new();
    public List<PowerDurationPoint> PowerCurve { get; set; } = new();
    public List<ZoneDistributionBucket> SeilerZones { get; set; } = new();
    public List<ZoneDistributionBucket> CogganZones { get; set; } = new();
    public List<RideSummary> RecentRides { get; set; } = new();
}

public sealed class TrainingPlanRequest
{
    /** ftp_increase | gran_fondo | road_race | alpine_climber | time_trial | base_fitness */
    public string Goal { get; set; } = "ftp_increase";
    public double HoursPerWeek { get; set; } = 7.0;
    public int Weeks { get; set; } = 8;
    /** auto | polarized | pyramidal | sweet_spot */
    public string Methodology { get; set; } = "auto";
    /** 0 = Sunday .. 6 = Saturday */
    public int LongRideDayOfWeek { get; set; } = 0;
    public int? TrainingDaysPerWeek { get; set; }
    public string? StartDateIso { get; set; }
    public string? CustomTitle { get; set; }
}

public sealed class TrainingPlanSession
{
    public string Id { get; set; } = string.Empty;
    public int WeekNumber { get; set; }
    public int DayIndex { get; set; } // 0 = Mon .. 6 = Sun
    public string DateIso { get; set; } = string.Empty;
    public string DayLabel { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string SessionType { get; set; } = "endurance"; // rest | recovery | endurance | tempo | sweet_spot | threshold | vo2max | anaerobic | ftp_test | opener | event
    public string ZoneFocus { get; set; } = "Z2";
    public string ZoneColor { get; set; } = "#38bdf8";
    public int DurationMin { get; set; }
    public double TargetTss { get; set; }
    public double TargetIf { get; set; }
    public string Rationale { get; set; } = string.Empty;
    public string RecommendedRouteId { get; set; } = "swiss-gotthard-tremola";
    public string RecommendedRouteName { get; set; } = "St. Gotthard Pass — Via Tremola";
    public string? ZwoXml { get; set; }
    public bool Completed { get; set; }
    public string? CompletedRideId { get; set; }
}

public sealed class TrainingPlanWeek
{
    public int WeekNumber { get; set; }
    public string Phase { get; set; } = "Base"; // Adaptation | Base | Build | Peak | Recovery | Taper
    public string StartDateIso { get; set; } = string.Empty;
    public double PlannedHours { get; set; }
    public double PlannedTss { get; set; }
    public double ProjectedCtl { get; set; }
    public double ProjectedAtl { get; set; }
    public double ProjectedTsb { get; set; }
    public string FocusSummary { get; set; } = string.Empty;
    public List<TrainingPlanSession> Sessions { get; set; } = new();
}

public sealed class TrainingPlan
{
    public string Id { get; set; } = string.Empty;
    public string Title { get; set; } = string.Empty;
    public string Goal { get; set; } = "ftp_increase";
    public string GoalLabel { get; set; } = "FTP Increase";
    public string Methodology { get; set; } = "polarized";
    public string MesocyclePattern { get; set; } = "3:1";
    public double HoursPerWeek { get; set; }
    public int TotalWeeks { get; set; }
    public double BaselineCtl { get; set; }
    public double BaselineAtl { get; set; }
    public double BaselineTsb { get; set; }
    public double BaselineFtpW { get; set; }
    public double ProjectedPeakCtl { get; set; }
    public double ProjectedEventTsb { get; set; }
    public double TargetRampRate { get; set; }
    public string ScientificRationale { get; set; } = string.Empty;
    public List<string> GuardrailNotes { get; set; } = new();
    public long CreatedAtUnixMs { get; set; }
    public List<TrainingPlanWeek> Weeks { get; set; } = new();
    public List<PmcDailyPoint> ProjectedPmc { get; set; } = new();
}
