using System.Globalization;
using System.Security;
using System.Text;
using AlpenRide.Core;

namespace AlpenRide.Api.Services;

/// <summary>
/// Evidence-based cycling macrocycle periodization engine:
/// - Anchors training load strictly to the athlete's 6-month Banister CTL/ATL/TSB baseline
/// - Enforces safe progressive CTL ramp rates (age- & fitness-calibrated) and >= 48h hard-day spacing
/// - Applies 3:1 load:recovery mesocycles (< 45 yrs) or 2:1 Masters mesocycles (>= 45 yrs)
/// - Partitions weeks into Adaptation (if overreached) -> Base -> Build -> Peak/Specialty -> Taper (TSB +8..+15)
/// - Emits a complete, valid Zwift `.zwo` workout XML tailored to progression week, duration, and goal for every session
/// </summary>
public sealed class TrainingPlanService
{
    private static readonly string[] DayLabels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

    public TrainingPlan GeneratePlan(
        TrainingPlanRequest req,
        TrainingAnalyticsReport analytics,
        AthleteProfile profile)
    {
        var goal = NormalizeGoal(req.Goal);
        var goalLabel = GoalDisplayName(goal);
        double hoursPerWeek = Math.Round(Math.Clamp(req.HoursPerWeek, 3.0, 20.0), 1);
        int totalWeeks = Math.Clamp(req.Weeks, 4, 16);
        int longRideDayIdx = req.LongRideDayOfWeek switch
        {
            0 => 6, // Sunday -> Mon=0..Sun=6 index 6
            >= 1 and <= 6 => req.LongRideDayOfWeek - 1,
            _ => 6,
        };

        // 1. Choose optimal scientific methodology if 'auto'
        string methodology = req.Methodology?.ToLowerInvariant() switch
        {
            "polarized" => "polarized",
            "pyramidal" => "pyramidal",
            "sweet_spot" => "sweet_spot",
            _ => AutoSelectMethodology(goal, hoursPerWeek, analytics),
        };

        // 2. Age-calibrated mesocycle (3:1 standard, 2:1 Masters >= 45 yrs)
        bool isMasters = profile.Age >= 45;
        int loadWeeksPerCycle = isMasters ? 2 : 3;
        string mesocyclePattern = isMasters ? "2:1 (Masters)" : "3:1 (Standard)";

        // 3. Baseline CTL/ATL/TSB anchoring & safety guardrails
        var guardrails = new List<string>();
        double startCtl = analytics.CurrentCtl;
        double startAtl = analytics.CurrentAtl;
        double startTsb = analytics.CurrentTsb;

        if (analytics.IsColdStart)
        {
            // Conservative cold-start anchor derived from target weekly hours (~42 TSS/hr base)
            startCtl = Math.Round(Math.Clamp(hoursPerWeek * 42.0 / 7.0 * 0.65, 16.0, 42.0), 1);
            startAtl = startCtl;
            startTsb = 0.0;
            guardrails.Add($"Limited 6-month history ({analytics.TotalRides} rides) — anchored safely at conservative baseline CTL {startCtl:F0}.");
        }

        bool needsAdaptationIntro = !analytics.IsColdStart && (analytics.CurrentTsb < -20.0 || analytics.Acwr > 1.30);
        if (needsAdaptationIntro)
        {
            guardrails.Add($"Elevated baseline fatigue detected (TSB {analytics.CurrentTsb:F0}, ACWR {analytics.Acwr:F2}) — inserted Week 1 Adaptation unloading block before overload.");
        }

        // Age & CTL-calibrated safe ramp rate (TSS/day gained per week)
        double maxRampRate = profile.Age >= 55 ? 3.2 : profile.Age >= 45 ? 4.0 : 5.2;
        if (startCtl >= 75) maxRampRate = Math.Min(maxRampRate, 3.8);
        guardrails.Add($"Weekly CTL ramp capped at <= +{maxRampRate:F1} TSS/day/week ({mesocyclePattern} recovery cadence, >=48 h hard-session spacing).");

        // Determine sustainable weekly TSS ceiling from hoursPerWeek and methodology IF
        double avgTssPerHour = methodology switch
        {
            "sweet_spot" => 66.0,
            "pyramidal" => 59.0,
            _ => 55.0, // Polarized 80/20 has high Z2 share -> lower TSS/hr, higher aerobic durability
        };
        double budgetWeeklyTssCap = hoursPerWeek * avgTssPerHour;

        // 4. Determine Macrocycle Phases across Weeks 1..totalWeeks
        var phases = AssignMacrocyclePhases(totalWeeks, loadWeeksPerCycle, needsAdaptationIntro);

        // 5. Select training days per week (enforcing >= 48h between hard days!)
        int sessionsPerWeek = req.TrainingDaysPerWeek.HasValue
            ? Math.Clamp(req.TrainingDaysPerWeek.Value, 3, 6)
            : hoursPerWeek < 4.5 ? 3 : hoursPerWeek < 7.0 ? 4 : hoursPerWeek < 11.5 ? 5 : 6;

        DateOnly startDate = DateOnly.TryParse(req.StartDateIso, CultureInfo.InvariantCulture, DateTimeStyles.None, out var parsedStart)
            ? parsedStart
            : NextMonday(DateOnly.FromDateTime(DateTime.UtcNow));

        // 6. Simulate forward week-by-week with live Banister PMC projection & generate full .zwo for every session
        double ctl = startCtl;
        double atl = startAtl;
        double peakCtl = ctl;
        var weeks = new List<TrainingPlanWeek>(totalWeeks);
        var projectedPmc = new List<PmcDailyPoint>(totalWeeks * 7);

        double baseWeeklyTss = Math.Max(startCtl * 7.0, Math.Min(budgetWeeklyTssCap * 0.72, 220.0));
        int buildStep = 0;

        for (int w = 0; w < totalWeeks; w++)
        {
            int weekNum = w + 1;
            string phase = phases[w];
            var weekStart = startDate.AddDays(w * 7);

            // Compute progressive weekly TSS target honoring BOTH hours cap AND safe ramp rate!
            double safeProgressiveTss = (ctl + maxRampRate * 0.85) * 7.0;
            double weekTargetTss;
            if (phase == "Adaptation")
            {
                weekTargetTss = Math.Min(budgetWeeklyTssCap * 0.75, Math.Max(140.0, ctl * 7.0 * 0.78));
            }
            else if (phase == "Recovery")
            {
                weekTargetTss = Math.Max(130.0, Math.Min(budgetWeeklyTssCap * 0.64, ctl * 7.0 * 0.66));
            }
            else if (phase == "Taper")
            {
                // Taper week: drop volume 40-50% while preserving crisp openers so TSB climbs cleanly to +8..+15!
                bool isFinalEventWeek = weekNum == totalWeeks;
                double taperMult = isFinalEventWeek ? 0.50 : 0.64;
                weekTargetTss = Math.Max(110.0, Math.Min(budgetWeeklyTssCap * taperMult, ctl * 7.0 * taperMult));
            }
            else
            {
                buildStep++;
                double rampFrac = Math.Min(1.0, 0.76 + buildStep * 0.055);
                double desired = Math.Min(budgetWeeklyTssCap * rampFrac, safeProgressiveTss);
                weekTargetTss = Math.Max(baseWeeklyTss * 0.88, Math.Min(budgetWeeklyTssCap * 1.05, desired));
            }

            double weekTargetHours = phase switch
            {
                "Recovery" => Math.Round(hoursPerWeek * 0.65, 1),
                "Adaptation" => Math.Round(hoursPerWeek * 0.75, 1),
                "Taper" => Math.Round(hoursPerWeek * (weekNum == totalWeeks ? 0.52 : 0.68), 1),
                // Allow ramp-rate-capped weeks to drop below 78% of target hours for low-CTL athletes
                _ => Math.Round(Math.Clamp(weekTargetTss / avgTssPerHour, Math.Min(3.0, hoursPerWeek * 0.45), hoursPerWeek * 1.04), 1),
            };

            var sessions = BuildWeekSessions(
                weekNum,
                totalWeeks,
                weekStart,
                phase,
                goal,
                methodology,
                sessionsPerWeek,
                longRideDayIdx,
                weekTargetHours,
                weekTargetTss,
                profile,
                analytics);

            double actualWeekHours = 0;
            double actualWeekTss = 0;
            for (int d = 0; d < 7; d++)
            {
                var sess = sessions[d];
                double tssDay = sess.TargetTss;
                actualWeekHours += sess.DurationMin / 60.0;
                actualWeekTss += tssDay;

                double tsbDay = ctl - atl;
                ctl = ctl + (tssDay - ctl) / 42.0;
                atl = atl + (tssDay - atl) / 7.0;
                if (ctl > peakCtl) peakCtl = ctl;

                projectedPmc.Add(new PmcDailyPoint
                {
                    Date = sess.DateIso,
                    Tss = Math.Round(tssDay, 1),
                    Ctl = Math.Round(ctl, 1),
                    Atl = Math.Round(atl, 1),
                    Tsb = Math.Round(tsbDay, 1),
                    DurationHours = Math.Round(sess.DurationMin / 60.0, 2),
                    RideCount = sess.SessionType == "rest" ? 0 : 1,
                });
            }

            weeks.Add(new TrainingPlanWeek
            {
                WeekNumber = weekNum,
                Phase = phase,
                StartDateIso = weekStart.ToString("yyyy-MM-dd"),
                PlannedHours = Math.Round(actualWeekHours, 1),
                PlannedTss = Math.Round(actualWeekTss, 0),
                ProjectedCtl = Math.Round(ctl, 1),
                ProjectedAtl = Math.Round(atl, 1),
                ProjectedTsb = Math.Round(ctl - atl, 1),
                FocusSummary = WeekFocusText(phase, goal, methodology, weekNum, totalWeeks),
                Sessions = sessions,
            });
        }

        double eventTsb = projectedPmc.Count > 0 ? projectedPmc[^1].Tsb : 0;
        if (goal is "gran_fondo" or "road_race" or "time_trial" or "alpine_climber")
        {
            guardrails.Add($"Final Taper projects Event-Day Form (TSB) of {(eventTsb >= 0 ? "+" : "")}{eventTsb:F1} with Peak Fitness (CTL) {peakCtl:F1}.");
        }

        string rationale = BuildScientificRationale(goal, goalLabel, methodology, mesocyclePattern, hoursPerWeek, totalWeeks, analytics, profile);

        return new TrainingPlan
        {
            Id = $"plan-{DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()}",
            Title = string.IsNullOrWhiteSpace(req.CustomTitle) ? $"{totalWeeks}-Week {goalLabel} Plan ({hoursPerWeek:F1}h/wk)" : req.CustomTitle.Trim(),
            Goal = goal,
            GoalLabel = goalLabel,
            Methodology = methodology,
            MesocyclePattern = mesocyclePattern,
            HoursPerWeek = hoursPerWeek,
            TotalWeeks = totalWeeks,
            BaselineCtl = Math.Round(startCtl, 1),
            BaselineAtl = Math.Round(startAtl, 1),
            BaselineTsb = Math.Round(startTsb, 1),
            BaselineFtpW = profile.FtpW,
            ProjectedPeakCtl = Math.Round(peakCtl, 1),
            ProjectedEventTsb = Math.Round(eventTsb, 1),
            TargetRampRate = Math.Round(maxRampRate, 1),
            ScientificRationale = rationale,
            GuardrailNotes = guardrails,
            CreatedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(),
            Weeks = weeks,
            ProjectedPmc = projectedPmc,
        };
    }

    private static List<string> AssignMacrocyclePhases(int totalWeeks, int loadWeeksPerCycle, bool needsAdaptationIntro)
    {
        var phases = new List<string>(totalWeeks);
        int taperWeeks = totalWeeks >= 10 ? 2 : 1;
        int activeWeeks = totalWeeks - taperWeeks;
        int baseEnd = Math.Max(1, (int)Math.Round(activeWeeks * 0.42));
        int buildEnd = Math.Max(baseEnd + 1, (int)Math.Round(activeWeeks * 0.80));

        int loadCounter = 0;
        for (int w = 1; w <= totalWeeks; w++)
        {
            if (w == 1 && needsAdaptationIntro)
            {
                phases.Add("Adaptation");
                loadCounter = 0;
                continue;
            }
            if (w > activeWeeks)
            {
                phases.Add("Taper");
                continue;
            }

            // Insert recovery week at mesocycle boundary (never right before Taper!)
            if (loadCounter >= loadWeeksPerCycle && w < activeWeeks)
            {
                phases.Add("Recovery");
                loadCounter = 0;
                continue;
            }

            loadCounter++;
            if (w <= baseEnd) phases.Add("Base");
            else if (w <= buildEnd) phases.Add("Build");
            else phases.Add("Peak");
        }
        return phases;
    }

    private static List<TrainingPlanSession> BuildWeekSessions(
        int weekNum,
        int totalWeeks,
        DateOnly weekStart,
        string phase,
        string goal,
        string methodology,
        int sessionsPerWeek,
        int longRideDayIdx,
        double weekHours,
        double weekTargetTss,
        AthleteProfile profile,
        TrainingAnalyticsReport analytics)
    {
        // Choose 2 key hard days strictly >= 48h apart (and separated from Long Ride day when possible!)
        int keyDay1 = (longRideDayIdx + 2) % 7; // e.g., Tue if Long Ride is Sun (6 -> 1)
        int keyDay2 = (longRideDayIdx + 4) % 7; // e.g., Thu if Long Ride is Sun (6 -> 3)
        int medDay = (longRideDayIdx + 6) % 7;  // e.g., Sat if Long Ride is Sun (6 -> 5)
        int easyDay1 = (longRideDayIdx + 3) % 7; // e.g., Wed
        int easyDay2 = (longRideDayIdx + 5) % 7; // e.g., Fri

        var activeDays = new HashSet<int> { longRideDayIdx, keyDay1, keyDay2 };
        if (sessionsPerWeek >= 4) activeDays.Add(medDay);
        if (sessionsPerWeek >= 5) activeDays.Add(easyDay1);
        if (sessionsPerWeek >= 6) activeDays.Add(easyDay2);

        // Scale total weekly minutes softly if individual session clamps diverge substantially from weekTargetTss
        double estTssPerMin = phase is "Recovery" or "Taper" or "Adaptation" ? 0.85 : 1.02;
        int tssBoundMin = weekTargetTss > 0
            ? Math.Max(120, (int)Math.Round(weekTargetTss / estTssPerMin))
            : int.MaxValue;
        int totalMin = Math.Max(120, Math.Min((int)Math.Round(weekHours * 60.0), (int)Math.Round(tssBoundMin * 1.15)));
        bool isRecoveryOrTaper = phase is "Recovery" or "Taper" or "Adaptation";
        bool isFinalEventWeek = phase == "Taper" && weekNum == totalWeeks;

        // Assign session types per day while guaranteeing >= 48h between hard Z4/Z5/Z6 sessions
        var dayTypes = new string[7];
        for (int d = 0; d < 7; d++) dayTypes[d] = "rest";

        if (isFinalEventWeek)
        {
            dayTypes[keyDay1] = "vo2max"; // crisp short sharpness
            dayTypes[keyDay2] = "opener"; // short pre-event openers
            dayTypes[longRideDayIdx] = goal == "ftp_increase" ? "ftp_test" : "event";
            if (sessionsPerWeek >= 4) dayTypes[medDay] = "recovery";
            if (sessionsPerWeek >= 5) dayTypes[easyDay1] = "recovery";
        }
        else if (phase is "Recovery" or "Adaptation")
        {
            dayTypes[keyDay1] = (weekNum == 1 && analytics.IsColdStart) ? "ftp_test" : "endurance";
            dayTypes[keyDay2] = "opener";
            dayTypes[longRideDayIdx] = "endurance";
            if (sessionsPerWeek >= 4) dayTypes[medDay] = "recovery";
            if (sessionsPerWeek >= 5) dayTypes[easyDay1] = "recovery";
        }
        else if (phase == "Taper")
        {
            dayTypes[keyDay1] = PickPrimaryKeyType(goal, "Peak", methodology);
            dayTypes[keyDay2] = "opener";
            dayTypes[longRideDayIdx] = "endurance";
            if (sessionsPerWeek >= 4) dayTypes[medDay] = "recovery";
        }
        else
        {
            dayTypes[keyDay1] = PickPrimaryKeyType(goal, phase, methodology);
            dayTypes[keyDay2] = PickSecondaryKeyType(goal, phase, methodology, analytics);
            dayTypes[longRideDayIdx] = (phase == "Peak" && goal is "gran_fondo" or "alpine_climber") ? "tempo" : "endurance";
            if (sessionsPerWeek >= 4) dayTypes[medDay] = "endurance";
            if (sessionsPerWeek >= 5) dayTypes[easyDay1] = "recovery";
            if (sessionsPerWeek >= 6) dayTypes[easyDay2] = "endurance";
        }

        // Allocate minutes across active days (Long Ride ~36% of weekly volume!)
        var rawWeights = new double[7];
        double wSum = 0;
        for (int d = 0; d < 7; d++)
        {
            if (dayTypes[d] == "rest") continue;
            rawWeights[d] = d == longRideDayIdx
                ? (isFinalEventWeek ? 1.4 : 1.85)
                : dayTypes[d] == "recovery" ? 0.65
                : dayTypes[d] == "opener" ? 0.60
                : 1.0;
            wSum += rawWeights[d];
        }

        var result = new List<TrainingPlanSession>(7);
        double progression = Math.Clamp((double)(weekNum - 1) / Math.Max(1, totalWeeks - 2), 0.0, 1.0);

        for (int d = 0; d < 7; d++)
        {
            var date = weekStart.AddDays(d);
            string type = dayTypes[d];
            if (type == "rest")
            {
                result.Add(new TrainingPlanSession
                {
                    Id = $"w{weekNum}-d{d + 1}-rest",
                    WeekNumber = weekNum,
                    DayIndex = d,
                    DateIso = date.ToString("yyyy-MM-dd"),
                    DayLabel = DayLabels[d],
                    Title = "Rest & Supercompensation",
                    SessionType = "rest",
                    ZoneFocus = "Rest",
                    ZoneColor = "#475569",
                    DurationMin = 0,
                    TargetTss = 0,
                    TargetIf = 0,
                    Rationale = "Full neuromuscular and glycogen recovery so your previous training load translates into fitness.",
                    RecommendedRouteId = "swiss-gotthard-tremola",
                    RecommendedRouteName = "Rest Day",
                    ZwoXml = null,
                });
                continue;
            }

            int durMin = Math.Clamp((int)Math.Round(totalMin * (rawWeights[d] / Math.Max(0.1, wSum)) / 5.0) * 5, 35, 240);
            if (type == "opener") durMin = Math.Clamp(durMin, 35, 45);
            else if (type == "recovery") durMin = Math.Clamp(durMin, 35, 50);
            else if (type == "ftp_test") durMin = 55;
            else if (type is "vo2max" or "anaerobic") durMin = Math.Clamp(durMin, 50, 75);
            else if (type is "threshold" or "sweet_spot") durMin = Math.Clamp(durMin, 55, 85);

            var built = BuildSessionAndZwo(weekNum, d, date, type, phase, goal, durMin, progression, profile);
            result.Add(built);
        }

        return result;
    }

    private static string PickPrimaryKeyType(string goal, string phase, string methodology) => (goal, phase, methodology) switch
    {
        ("road_race", "Peak", _) => "anaerobic",
        ("road_race", "Build", _) => "vo2max",
        ("road_race", _, _) => "threshold",
        ("ftp_increase", "Peak", _) => "threshold",
        ("ftp_increase", "Build", _) => "vo2max",
        ("ftp_increase", _, _) => "sweet_spot",
        ("time_trial", "Base", _) => "sweet_spot",
        ("time_trial", _, _) => "threshold",
        ("alpine_climber", "Base", _) => "sweet_spot",
        ("alpine_climber", "Build", _) => "threshold",
        ("alpine_climber", _, _) => "vo2max",
        ("gran_fondo", "Base", _) => "sweet_spot",
        ("gran_fondo", _, _) => "threshold",
        ("base_fitness", "Build", "polarized") => "vo2max",
        ("base_fitness", _, "polarized") => "vo2max",
        _ => "sweet_spot",
    };

    private static string PickSecondaryKeyType(string goal, string phase, string methodology, TrainingAnalyticsReport analytics)
    {
        if (methodology == "polarized" && phase == "Base") return "endurance";
        if (analytics.Phenotype.Contains("Time Trialist", StringComparison.OrdinalIgnoreCase) && phase != "Base")
            return "vo2max";
        return (goal, phase) switch
        {
            ("ftp_increase", "Base") => "sweet_spot",
            ("ftp_increase", _) => "threshold",
            ("road_race", "Base") => "vo2max",
            ("road_race", _) => "anaerobic",
            ("alpine_climber", _) => "sweet_spot",
            ("gran_fondo", _) => "tempo",
            ("time_trial", _) => "sweet_spot",
            _ => "tempo",
        };
    }

    private static TrainingPlanSession BuildSessionAndZwo(
        int weekNum, int dayIdx, DateOnly date, string type, string phase, string goal,
        int durMin, double progression, AthleteProfile profile)
    {
        int totalSec = durMin * 60;
        var (title, zoneFocus, zoneColor, rationale, routeId, routeName, zwoXml, estIf, estTss) = type switch
        {
            "recovery" => BuildRecoveryZwo(weekNum, durMin),
            "opener" => BuildOpenerZwo(weekNum, durMin),
            "endurance" => BuildEnduranceZwo(weekNum, durMin, phase),
            "tempo" => BuildTempoClimbZwo(weekNum, durMin, progression),
            "sweet_spot" => BuildSweetSpotZwo(weekNum, durMin, progression),
            "threshold" => BuildThresholdZwo(weekNum, durMin, progression, goal),
            "vo2max" => BuildVo2MaxZwo(weekNum, durMin, progression),
            "anaerobic" => BuildAnaerobicZwo(weekNum, durMin, progression),
            "ftp_test" => BuildFtpTestZwo(weekNum),
            "event" => BuildEventDayZwo(goal, durMin),
            _ => BuildEnduranceZwo(weekNum, durMin, phase),
        };

        return new TrainingPlanSession
        {
            Id = $"w{weekNum}-d{dayIdx + 1}-{type}",
            WeekNumber = weekNum,
            DayIndex = dayIdx,
            DateIso = date.ToString("yyyy-MM-dd"),
            DayLabel = DayLabels[dayIdx],
            Title = title,
            SessionType = type,
            ZoneFocus = zoneFocus,
            ZoneColor = zoneColor,
            DurationMin = durMin,
            TargetTss = Math.Round(estTss, 0),
            TargetIf = Math.Round(estIf, 2),
            Rationale = rationale,
            RecommendedRouteId = routeId,
            RecommendedRouteName = routeName,
            ZwoXml = zwoXml,
        };
    }

    private static (string, string, string, string, string, string, string, double, double) BuildRecoveryZwo(int wk, int durMin)
    {
        int mainSec = Math.Max(600, durMin * 60 - 600);
        string title = $"W{wk} Active Recovery Flush ({durMin}m)";
        string xml = WrapZwo(title, "Low-torque Zone 1 recovery spin to promote capillary perfusion without adding fatigue.", "Recovery", $"""
    <Warmup Duration="300" PowerLow="0.40" PowerHigh="0.52" Cadence="88">
      <textevent timeoffset="10" message="Keep legs light and easy — zero muscular strain today." />
    </Warmup>
    <SteadyState Duration="{mainSec}" Power="0.53" Cadence="90">
      <textevent timeoffset="20" message="Spin smoothly at ~53% FTP. Stay firmly in Zone 1." />
    </SteadyState>
    <Cooldown Duration="300" PowerLow="0.50" PowerHigh="0.38" Cadence="85" />
""");
        double ifVal = 0.53;
        return (title, "Z1", "#94a3b8", "Active recovery increases blood flow and clears residual soreness while preserving TSB freshness.",
            "swiss-albula-bergun", "Albulapass — Bergün", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildOpenerZwo(int wk, int durMin)
    {
        int z2Sec = Math.Max(600, durMin * 60 - 1140);
        string title = $"W{wk} Neuromuscular Openers ({durMin}m)";
        string xml = WrapZwo(title, "Easy aerobic spin with 3x30s crisp leg-openers to maintain plasma volume & neuromuscular snap without fatigue.", "Opener", $"""
    <Warmup Duration="480" PowerLow="0.45" PowerHigh="0.65" Cadence="88">
      <textevent timeoffset="15" message="Easy warmup before 3 crisp 30-second openers." />
    </Warmup>
    <IntervalsT Repeat="3" OnDuration="30" OffDuration="90" OnPower="1.12" OffPower="0.52" Cadence="102" CadenceResting="85">
      <textevent timeoffset="5" message="Fast legs (100+ rpm), smooth controlled acceleration!" />
    </IntervalsT>
    <SteadyState Duration="{z2Sec}" Power="0.62" Cadence="88" />
    <Cooldown Duration="300" PowerLow="0.58" PowerHigh="0.40" Cadence="85" />
""");
        double ifVal = 0.65;
        return (title, "Z2/Z5", "#38bdf8", "Maintains neuromuscular activation and aerobic enzyme activity during recovery/taper while allowing TSB to rebound.",
            "swiss-albula-bergun", "Albulapass — Bergün", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildEnduranceZwo(int wk, int durMin, string phase)
    {
        double pBase = phase == "Base" ? 0.66 : 0.69;
        int warmSec = 480, coolSec = 360;
        int mainSec = Math.Max(900, durMin * 60 - warmSec - coolSec);
        int blockA = mainSec / 2;
        int blockB = mainSec - blockA;
        string title = $"W{wk} Polarized Z2 Endurance ({durMin}m)";
        string xml = WrapZwo(title, "Seiler low-intensity aerobic base session targeting mitochondrial biogenesis, fat oxidation, and cardiac stroke volume.", "Endurance", $"""
    <Warmup Duration="{warmSec}" PowerLow="0.45" PowerHigh="{pBase:F2}" Cadence="86">
      <textevent timeoffset="15" message="Ease smoothly into Zone 2 below LT1 — nasal/conversational breathing." />
    </Warmup>
    <SteadyState Duration="{blockA}" Power="{pBase:F2}" Cadence="88">
      <textevent timeoffset="30" message="Steady aerobic discipline: resist drifting into Tempo!" />
    </SteadyState>
    <SteadyState Duration="{blockB}" Power="{(pBase + 0.03):F2}" Cadence="90">
      <textevent timeoffset="20" message="Second half: slight lift to {(pBase + 0.03) * 100:F0}% FTP while staying relaxed." />
    </SteadyState>
    <Cooldown Duration="{coolSec}" PowerLow="0.60" PowerHigh="0.40" Cadence="85" />
""");
        double ifVal = pBase + 0.01;
        return (title, "Z2", "#38bdf8", "Builds capillary density, mitochondrial volume, and fat-oxidation efficiency with minimal autonomic stress.",
            "swiss-furka-east", "Furka Pass — East Ascent", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildTempoClimbZwo(int wk, int durMin, double prog)
    {
        double tempoP = Math.Round(0.80 + prog * 0.04, 2);
        int reps = durMin >= 95 ? 3 : 2;
        int repMin = Math.Clamp((durMin - 24) / reps - 4, 14, 28);
        string title = $"W{wk} Alpine Tempo Durability ({reps}x{repMin}m)";
        string xml = WrapZwo(title, "Sustained Zone 3 tempo climbing blocks building muscular glycogen sparing and long-climb durability.", "Tempo", $"""
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.74" Cadence="88">
      <textevent timeoffset="15" message="Gradual warmup ahead of {reps}x{repMin}m Alpine Tempo blocks." />
    </Warmup>
    <IntervalsT Repeat="{reps}" OnDuration="{repMin * 60}" OffDuration="240" OnPower="{tempoP:F2}" OffPower="0.56" Cadence="82" CadenceResting="90">
      <textevent timeoffset="15" message="Settle into steady Swiss climb rhythm at {tempoP * 100:F0}% FTP (80-85 rpm)." />
    </IntervalsT>
    <Cooldown Duration="420" PowerLow="0.62" PowerHigh="0.40" Cadence="88" />
""");
        double ifVal = tempoP - 0.04;
        return (title, "Z3", "#4ade80", "Enhances fatigue resistance and sustained climbing economy for multi-hour Alpine passes and Gran Fondos.",
            "swiss-susten-east", "Susten Pass — East Ascent", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildSweetSpotZwo(int wk, int durMin, double prog)
    {
        double ssP = Math.Round(0.88 + prog * 0.04, 2);
        int reps = durMin >= 70 ? 3 : 2;
        int repMin = Math.Clamp((durMin - 20) / reps - 4, 12, 20);
        string title = $"W{wk} Progressive Sweet Spot ({reps}x{repMin}m @ {ssP * 100:F0}%)";
        string xml = WrapZwo(title, "High-yield sub-threshold aerobic power blocks maximizing stimulus-to-fatigue ratio for FTP growth.", "Sweet Spot", $"""
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.78" Cadence="88">
      <textevent timeoffset="15" message="10-min progressive warmup before {reps}x{repMin}m Sweet Spot." />
    </Warmup>
    <IntervalsT Repeat="{reps}" OnDuration="{repMin * 60}" OffDuration="240" OnPower="{ssP:F2}" OffPower="0.52" Cadence="90" CadenceResting="85">
      <textevent timeoffset="15" message="Hold steady {ssP * 100:F0}% FTP — smooth pedal stroke, relaxed upper body!" />
    </IntervalsT>
    <Cooldown Duration="360" PowerLow="0.62" PowerHigh="0.40" Cadence="85" />
""");
        double ifVal = ssP - 0.06;
        return (title, "Z3/Z4", "#facc15", "Sweet Spot (88-92% FTP) delivers strong threshold and muscular endurance gains with faster recovery than 100% FTP blocks.",
            "swiss-gotthard-tremola", "St. Gotthard Pass — Via Tremola", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildThresholdZwo(int wk, int durMin, double prog, string goal)
    {
        bool useOverUnders = (wk % 2 == 0) || goal == "road_race";
        if (useOverUnders)
        {
            int sets = durMin >= 65 ? 3 : 2;
            string title = $"W{wk} Lactate Over-Unders ({sets}x12m)";
            var sb = new StringBuilder();
            sb.AppendLine("""    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.80" Cadence="90">""");
            sb.AppendLine("""      <textevent timeoffset="15" message="Warmup well — Over-Unders train lactate clearance right at FTP!" />""");
            sb.AppendLine("""    </Warmup>""");
            for (int s = 1; s <= sets; s++)
            {
                sb.AppendLine($"""    <IntervalsT Repeat="4" OnDuration="60" OffDuration="120" OnPower="{(1.05 + prog * 0.03):F2}" OffPower="0.93" Cadence="94" CadenceResting="88">""");
                sb.AppendLine($"""      <textevent timeoffset="10" message="Set {s}/{sets}: Surge above FTP, then clear lactate at 93%!" />""");
                sb.AppendLine("""    </IntervalsT>""");
                if (s < sets)
                    sb.AppendLine("""    <SteadyState Duration="300" Power="0.50" Cadence="85" />""");
            }
            sb.AppendLine("""    <Cooldown Duration="360" PowerLow="0.60" PowerHigh="0.40" Cadence="85" />""");
            double ifVal = 0.87;
            return (title, "Z4", "#facc15", "Over-Unders improve MCT1/MCT4 lactate transport capacity right across your maximal lactate steady state (MLSS).",
                "swiss-gotthard-tremola", "St. Gotthard Pass — Via Tremola",
                WrapZwo(title, "Alternating supra-threshold surges and sub-threshold clearance blocks.", "Threshold", sb.ToString()),
                ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
        }
        else
        {
            double thrP = Math.Round(0.97 + prog * 0.04, 2);
            int reps = durMin >= 70 ? 3 : 2;
            int repMin = Math.Clamp((durMin - 24) / reps - 4, 10, 18);
            string title = $"W{wk} Threshold Cruise ({reps}x{repMin}m @ {thrP * 100:F0}%)";
            string xml = WrapZwo(title, "Sustained MLSS threshold intervals directly raising functional threshold power and time-to-exhaustion (TTE).", "Threshold", $"""
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.80" Cadence="90">
      <textevent timeoffset="15" message="Progressive warmup before {reps}x{repMin}m Threshold intervals." />
    </Warmup>
    <IntervalsT Repeat="{reps}" OnDuration="{repMin * 60}" OffDuration="300" OnPower="{thrP:F2}" OffPower="0.50" Cadence="92" CadenceResting="85">
      <textevent timeoffset="10" message="Lock in {thrP * 100:F0}% FTP — controlled breathing and even torque." />
    </IntervalsT>
    <Cooldown Duration="360" PowerLow="0.60" PowerHigh="0.40" Cadence="85" />
""");
            double ifVal = 0.88;
            return (title, "Z4", "#facc15", "Extends time-to-exhaustion at MLSS and lifts fractional utilization of VO2max.",
                "swiss-susten-east", "Susten Pass — East Ascent", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
        }
    }

    private static (string, string, string, string, string, string, string, double, double) BuildVo2MaxZwo(int wk, int durMin, double prog)
    {
        double vo2P = Math.Round(1.10 + prog * 0.06, 2);
        int reps = durMin >= 62 ? 5 : 4;
        int onSec = 240; // classic 4-minute Seiler VO2max interval
        int offSec = 240;
        string title = $"W{wk} Seiler {reps}x4m VO2max (@ {vo2P * 100:F0}%)";
        string xml = WrapZwo(title, "Gold-standard Seiler 4-minute maximal aerobic uptake intervals (1:1 work:rest) proven to raise VO2max & FTP ceiling.", "VO2max", $"""
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.78" Cadence="90">
      <textevent timeoffset="15" message="Warmup + brief openers before {reps}x4m VO2max intervals." />
    </Warmup>
    <IntervalsT Repeat="2" OnDuration="30" OffDuration="60" OnPower="1.08" OffPower="0.50" Cadence="100" CadenceResting="85" />
    <IntervalsT Repeat="{reps}" OnDuration="{onSec}" OffDuration="{offSec}" OnPower="{vo2P:F2}" OffPower="0.48" Cadence="96" CadenceResting="85">
      <textevent timeoffset="15" message="Drive high cadence (95+ rpm) at {vo2P * 100:F0}% FTP to maximize cardiac output!" />
    </IntervalsT>
    <Cooldown Duration="420" PowerLow="0.58" PowerHigh="0.38" Cadence="85" />
""");
        double ifVal = 0.89;
        return (title, "Z5", "#fb923c", "4-minute Z5 intervals maximize accumulated time >90% VO2max — the highest-leverage driver of aerobic ceiling gains (Seiler 2013).",
            "swiss-susten-east", "Susten Pass — East Ascent", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildAnaerobicZwo(int wk, int durMin, double prog)
    {
        double onP = Math.Round(1.22 + prog * 0.08, 2);
        int sets = durMin >= 55 ? 2 : 1;
        string title = $"W{wk} 40/20 Race Micro-Intervals ({sets}x10)";
        var sb = new StringBuilder();
        sb.AppendLine("""    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.80" Cadence="90">""");
        sb.AppendLine("""      <textevent timeoffset="15" message="Build snap for 40/20 race surges!" />""");
        sb.AppendLine("""    </Warmup>""");
        for (int s = 1; s <= sets; s++)
        {
            sb.AppendLine($"""    <IntervalsT Repeat="10" OnDuration="40" OffDuration="20" OnPower="{onP:F2}" OffPower="0.55" Cadence="100" CadenceResting="85">""");
            sb.AppendLine($"""      <textevent timeoffset="5" message="Set {s}/{sets}: Explosive 40s at {onP * 100:F0}% FTP — spin smoothly during 20s float!" />""");
            sb.AppendLine("""    </IntervalsT>""");
            if (s < sets) sb.AppendLine("""    <SteadyState Duration="360" Power="0.50" Cadence="85" />""");
        }
        sb.AppendLine("""    <Cooldown Duration="420" PowerLow="0.58" PowerHigh="0.38" Cadence="85" />""");
        double ifVal = 0.90;
        return (title, "Z6", "#f43f5e", "Short-interval 40/20s build W' anaerobic capacity, rapid phosphocreatine recovery, and race-surge repeatability (Rønnestad 2015).",
            "swiss-furka-east", "Furka Pass — East Ascent",
            WrapZwo(title, "High-intensity 40/20 micro-intervals for race sharpness and VO2 kinetics.", "Anaerobic", sb.ToString()),
            ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildFtpTestZwo(int wk)
    {
        string title = $"W{wk} 20-Min Standard FTP Assessment";
        string xml = WrapZwo(title, "Allen & Coggan 20-minute FTP protocol (5m blowout + 20m all-out FreeRide) to recalibrate training zones.", "FTP Test", """
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.68" Cadence="88" />
    <IntervalsT Repeat="3" OnDuration="60" OffDuration="60" OnPower="0.85" OffPower="0.55" Cadence="102" CadenceResting="85" />
    <SteadyState Duration="300" Power="1.10" Cadence="95">
      <textevent timeoffset="10" message="5-minute blowout to clear anaerobic W' prior to the 20m test." />
    </SteadyState>
    <SteadyState Duration="420" Power="0.50" Cadence="85">
      <textevent timeoffset="390" message="30s to 20-minute FreeRide test! ERG will turn OFF automatically." />
    </SteadyState>
    <FreeRide Duration="1200" FlatRoad="1">
      <textevent timeoffset="10" message="20-MIN FTP TEST — Pace evenly and empty the tank in the final 5 minutes!" />
    </FreeRide>
    <Cooldown Duration="360" PowerLow="0.55" PowerHigh="0.38" Cadence="85" />
""");
        return (title, "Test", "#f43f5e", "Recalibrates FTP (0.95 x 20-min average) so all subsequent training zones stay physiologically accurate.",
            "swiss-gotthard-tremola", "St. Gotthard Pass — Via Tremola", xml, 0.85, 66.0);
    }

    private static (string, string, string, string, string, string, string, double, double) BuildEventDayZwo(string goal, int durMin)
    {
        string title = $"Peak Event / Target Simulation ({GoalDisplayName(goal)})";
        int mainSec = Math.Max(1800, durMin * 60 - 900);
        string xml = WrapZwo(title, "Peak race/event FreeRide simulation on your chosen Swiss pass with fresh Tapered legs (TSB +8..+15).", "Event", $"""
    <Warmup Duration="600" PowerLow="0.45" PowerHigh="0.74" Cadence="90">
      <textevent timeoffset="15" message="Event day! You arrived tapered and fresh — execute your pacing strategy!" />
    </Warmup>
    <FreeRide Duration="{mainSec}" FlatRoad="0">
      <textevent timeoffset="15" message="ERG is OFF — ride the Swiss pass freely at event pace!" />
    </FreeRide>
    <Cooldown Duration="300" PowerLow="0.55" PowerHigh="0.38" Cadence="85" />
""");
        double ifVal = 0.84;
        return (title, "Peak", "#c084fc", "Target event execution day scheduled at peak Taper freshness (positive TSB).",
            "swiss-gotthard-tremola", "St. Gotthard Pass — Via Tremola", xml, ifVal, (durMin / 60.0) * ifVal * ifVal * 100.0);
    }

    private static string WrapZwo(string name, string desc, string tag, string innerBody) =>
        $"""
<?xml version="1.0" encoding="UTF-8"?>
<workout_file>
  <author>AlpenRide Scientific Coach</author>
  <name>{SecurityElement.Escape(name)}</name>
  <description>{SecurityElement.Escape(desc)}</description>
  <sportType>bike</sportType>
  <tags><tag name="{SecurityElement.Escape(tag)}" /><tag name="TrainingPlan" /></tags>
  <workout>
{innerBody.TrimEnd()}
  </workout>
</workout_file>
""";

    private static string AutoSelectMethodology(string goal, double hoursPerWeek, TrainingAnalyticsReport analytics)
    {
        if (hoursPerWeek < 5.0) return "sweet_spot"; // Time-crunched athletes maximize yield with Sweet Spot/Pyramidal
        if (goal is "road_race" or "base_fitness") return "polarized";
        if (goal is "gran_fondo" or "alpine_climber" or "time_trial") return "pyramidal";
        // FTP Increase: use Polarized if >= 7h/wk or if athlete's 6-month history was already stuck in the grey zone
        if (hoursPerWeek >= 7.0 || (analytics.SeilerZones.Count >= 2 && analytics.SeilerZones[1].Percent > 28))
            return "polarized";
        return "pyramidal";
    }

    private static string NormalizeGoal(string? raw) => (raw ?? "ftp_increase").Trim().ToLowerInvariant() switch
    {
        "gran_fondo" or "fondo" => "gran_fondo",
        "road_race" or "race" or "crit" => "road_race",
        "alpine_climber" or "climber" or "climbing" => "alpine_climber",
        "time_trial" or "tt" => "time_trial",
        "base_fitness" or "base" => "base_fitness",
        _ => "ftp_increase",
    };

    private static string GoalDisplayName(string goal) => goal switch
    {
        "gran_fondo" => "Gran Fondo / Endurance",
        "road_race" => "Road Race / Crit Sharpness",
        "alpine_climber" => "Alpine Climber (High-Pass W/kg)",
        "time_trial" => "Time Trial / Sustained Power",
        "base_fitness" => "Aerobic Base Foundation",
        _ => "FTP Increase (Threshold Builder)",
    };

    private static string WeekFocusText(string phase, string goal, string methodology, int wk, int total) => phase switch
    {
        "Adaptation" => "Unload residual fatigue & reset hormonal/autonomic freshness before progressive build.",
        "Base" => $"Expand aerobic capillary & mitochondrial base ({methodology}) while reinforcing pedaling efficiency.",
        "Build" => $"Progressive {GoalDisplayName(goal)} overload with controlled CTL ramp and 48h hard-day recovery.",
        "Peak" => "Event-specific intensity & pacing specificity at highest fitness (CTL) of the macrocycle.",
        "Recovery" => "Supercompensation unloading week (~65% volume) to absorb recent overload and shed ATL fatigue.",
        "Taper" => wk == total
            ? "Final race/test week — maintain sharpness via short openers while TSB peaks (+8..+15)."
            : "Taper Phase 1 — reduce volume ~35% while retaining brief high-intensity touchpoints.",
        _ => "Structured progressive training week.",
    };

    private static string BuildScientificRationale(
        string goal, string goalLabel, string methodology, string mesocycle,
        double hours, int weeks, TrainingAnalyticsReport analytics, AthleteProfile profile)
    {
        string methDesc = methodology switch
        {
            "polarized" => "Seiler Polarized 80/20 distribution (~80% below LT1 Zone 2 + ~20% high-yield Z4/Z5/Z6 intervals, minimizing 'grey zone' autonomic fatigue)",
            "sweet_spot" => "Time-Crunched Sweet Spot & Threshold emphasis (88–94% FTP blocks delivering high aerobic yield within limited weekly hours)",
            _ => "Pyramidal distribution (~76% Z2 aerobic base, ~16% Z3/Z4 Tempo/Threshold durability, ~8% Z5 VO₂max ceiling work)",
        };
        return $"Designed for {goalLabel} ({hours:F1} h/wk over {weeks} weeks) using a {methDesc}. " +
               $"Anchored to your 6-month baseline (CTL {analytics.CurrentCtl:F1}, ATL {analytics.CurrentAtl:F1}, TSB {analytics.CurrentTsb:F1}, Phenotype: {analytics.Phenotype}) " +
               $"and athlete profile ({profile.Age} yrs, {profile.Sex}, FTP {profile.FtpW:F0} W / {profile.FtpW / Math.Max(35, profile.WeightKg):F2} W/kg) with {mesocycle} recovery cycles.";
    }

    private static DateOnly NextMonday(DateOnly from)
    {
        int diff = ((int)DayOfWeek.Monday - (int)from.DayOfWeek + 7) % 7;
        return from.AddDays(diff == 0 ? 0 : diff);
    }
}
