using AlpenRide.Core;

namespace AlpenRide.Api.Services;

/// <summary>
/// Sports-science cycling analytics engine implementing:
/// - Coggan Normalized Power (30s 4th-power rolling average), Intensity Factor (IF), and TSS
/// - Sex-specific Banister TRIMP heart-rate fallback (hrTSS) when power is absent
/// - 180-day Banister Impulse-Response Performance Management Chart (CTL 42d / ATL 7d / TSB / ACWR)
/// - Linear-time Power Duration Curve (5s..60m), 2-parameter Critical Power & W', eFTP, and Phenotype/Limiter profiling
/// - Seiler 3-Zone Polarized & Coggan 7-Zone Time-in-Zone distribution audits
/// </summary>
public sealed class TrainingAnalyticsService
{
    private static readonly (int Sec, string Label)[] PdcDurations =
    [
        (5, "5s"),
        (15, "15s"),
        (60, "1m"),
        (300, "5m"),
        (600, "10m"),
        (1200, "20m"),
        (3600, "60m"),
    ];

    public static (double? NpW, double? IntensityFactor, double Tss, string Source) ComputeRideMetrics(
        RideSession ride,
        AthleteProfile profile)
    {
        double ftp = Math.Max(80.0, profile.FtpW);
        double durSec = Math.Max(1.0, ride.DurationSec);

        // 1. Power-based Coggan NP / IF / TSS
        double? npW = null;
        if (ride.Samples.Count >= 30 && ride.Samples.Any(s => s.PowerW > 10))
        {
            npW = ComputeNormalizedPowerFromSamples(ride.Samples);
        }
        else if (ride.NormalizedPowerW is > 10)
        {
            npW = ride.NormalizedPowerW.Value;
        }
        else if (ride.AvgPowerW > 10)
        {
            npW = ride.AvgPowerW * 1.04; // modest variability adjustment for summary-only rides
        }

        if (npW is > 10)
        {
            double ifVal = npW.Value / ftp;
            double tss = (durSec * npW.Value * ifVal) / (ftp * 3600.0) * 100.0;
            return (Math.Round(npW.Value, 1), Math.Round(ifVal, 3), Math.Round(Math.Clamp(tss, 0, 900), 1), "power");
        }

        // 2. Heart-rate Banister TRIMP -> hrTSS fallback
        int maxHr = profile.EffectiveMaxHrBpm();
        int restHr = profile.RestingHrBpm;
        int lthr = profile.EffectiveLthrBpm();
        double hrSpan = Math.Max(30.0, maxHr - restHr);
        double k = profile.TrimpSexFactor();

        double lthrDelta = Math.Clamp((lthr - restHr) / hrSpan, 0.25, 0.98);
        double trimpAtLthrPerHour = 60.0 * lthrDelta * 0.64 * Math.Exp(k * lthrDelta);

        if (ride.Samples.Count >= 10 && ride.Samples.Any(s => s.HeartRateBpm is > 35))
        {
            double trimp = 0;
            for (int i = 0; i < ride.Samples.Count; i++)
            {
                var hr = ride.Samples[i].HeartRateBpm;
                if (hr is not > 35) continue;
                double dtSec = i > 0 ? Math.Clamp(ride.Samples[i].ElapsedSec - ride.Samples[i - 1].ElapsedSec, 0.5, 15.0) : 1.0;
                double dHr = Math.Clamp((hr.Value - restHr) / hrSpan, 0.0, 1.0);
                trimp += (dtSec / 60.0) * dHr * 0.64 * Math.Exp(k * dHr);
            }
            double hrTss = trimpAtLthrPerHour > 1.0 ? (trimp / trimpAtLthrPerHour) * 100.0 : 0;
            double estIf = Math.Sqrt(Math.Max(0, hrTss / Math.Max(0.05, durSec / 3600.0)) / 100.0);
            return (null, Math.Round(estIf, 3), Math.Round(Math.Clamp(hrTss, 0, 750), 1), "hr_trimp");
        }

        if (ride.AvgHeartRateBpm is > 35)
        {
            double dHr = Math.Clamp((ride.AvgHeartRateBpm.Value - restHr) / hrSpan, 0.0, 1.0);
            double trimp = (durSec / 60.0) * dHr * 0.64 * Math.Exp(k * dHr);
            double hrTss = trimpAtLthrPerHour > 1.0 ? (trimp / trimpAtLthrPerHour) * 100.0 : 0;
            double estIf = Math.Sqrt(Math.Max(0, hrTss / Math.Max(0.05, durSec / 3600.0)) / 100.0);
            return (null, Math.Round(estIf, 3), Math.Round(Math.Clamp(hrTss, 0, 750), 1), "hr_summary");
        }

        // 3. Conservative endurance estimate when neither power nor HR is recorded
        double estTss = (durSec / 3600.0) * 48.0;
        return (null, 0.69, Math.Round(Math.Clamp(estTss, 0, 600), 1), "duration_est");
    }

    public static double ComputeNormalizedPowerFromSamples(IReadOnlyList<RideSample> samples)
    {
        if (samples.Count == 0) return 0;
        var watts1Hz = ResamplePowerToOneHz(samples);
        if (watts1Hz.Length < 30)
        {
            return watts1Hz.Length > 0 ? watts1Hz.Average() : 0;
        }

        double windowSum = 0;
        double sumPow4 = 0;
        int count = 0;
        for (int i = 0; i < watts1Hz.Length; i++)
        {
            windowSum += watts1Hz[i];
            if (i >= 30) windowSum -= watts1Hz[i - 30];
            if (i >= 29)
            {
                double avg30 = windowSum / 30.0;
                double p2 = avg30 * avg30;
                sumPow4 += p2 * p2;
                count++;
            }
        }
        return count > 0 ? Math.Pow(sumPow4 / count, 0.25) : watts1Hz.Average();
    }

    public static double[] ResamplePowerToOneHz(IReadOnlyList<RideSample> samples)
    {
        if (samples.Count == 0) return Array.Empty<double>();
        int totalSec = Math.Clamp((int)Math.Ceiling(samples[^1].ElapsedSec) + 1, samples.Count, 86400);
        // Fast path when already ~1 Hz
        if (Math.Abs(totalSec - samples.Count) <= Math.Max(15, samples.Count * 0.08))
        {
            var arr = new double[samples.Count];
            for (int i = 0; i < samples.Count; i++) arr[i] = Math.Max(0, samples[i].PowerW);
            return arr;
        }

        var grid = new double[totalSec];
        int sIdx = 0;
        for (int sec = 0; sec < totalSec; sec++)
        {
            while (sIdx + 1 < samples.Count && samples[sIdx + 1].ElapsedSec <= sec) sIdx++;
            grid[sec] = Math.Max(0, samples[sIdx].PowerW);
        }
        return grid;
    }

    public TrainingAnalyticsReport AnalyzeHistory(
        AppDatabase db,
        AthleteProfile profile,
        int windowDays = 180,
        DateTimeOffset? nowOverride = null)
    {
        var now = (nowOverride ?? DateTimeOffset.UtcNow).ToUniversalTime();
        var today = DateOnly.FromDateTime(now.UtcDateTime);
        var startDate = today.AddDays(-(windowDays - 1));
        var startUnixMs = new DateTimeOffset(startDate.ToDateTime(TimeOnly.MinValue, DateTimeKind.Utc)).ToUnixTimeMilliseconds();

        var rides = db.ListRideSessionsSince(startUnixMs);

        // Daily load buckets
        var dailyTss = new Dictionary<DateOnly, double>();
        var dailyHours = new Dictionary<DateOnly, double>();
        var dailyCount = new Dictionary<DateOnly, int>();

        // Best MMP per standard PDC duration
        var bestMmp = new Dictionary<int, (double Watts, string RideId, string DateIso)>();
        foreach (var d in PdcDurations) bestMmp[d.Sec] = (0, string.Empty, string.Empty);

        // Time-in-zone accumulators (seconds)
        var cogganSec = new double[7];
        var seilerSec = new double[3]; // 0=Low (<76% FTP / Z1-Z2), 1=Moderate (76-100% / Z3-LT2), 2=High (>100% / Z5+)

        int powerRides = 0;
        int hrOnlyRides = 0;
        double totalHours = 0, totalDistKm = 0, totalAscent = 0, totalTss = 0;
        var recentSummaries = new List<RideSummary>();

        double ftp = Math.Max(80.0, profile.FtpW);
        int maxHr = profile.EffectiveMaxHrBpm();
        int lthr = profile.EffectiveLthrBpm();

        foreach (var r in rides)
        {
            var (npW, ifVal, tss, src) = ComputeRideMetrics(r, profile);
            r.NormalizedPowerW = npW;
            r.IntensityFactor = ifVal;
            r.Tss = tss;
            r.TssSource = src;

            if (src == "power") powerRides++;
            else if (src.StartsWith("hr", StringComparison.Ordinal)) hrOnlyRides++;

            var rideDate = DateOnly.FromDateTime(DateTimeOffset.FromUnixTimeMilliseconds(r.StartedAtUnixMs).UtcDateTime);
            double hrs = r.DurationSec / 3600.0;
            dailyTss[rideDate] = dailyTss.GetValueOrDefault(rideDate) + tss;
            dailyHours[rideDate] = dailyHours.GetValueOrDefault(rideDate) + hrs;
            dailyCount[rideDate] = dailyCount.GetValueOrDefault(rideDate) + 1;

            totalHours += hrs;
            totalDistKm += r.TotalDistanceM / 1000.0;
            totalAscent += r.TotalAscentM;
            totalTss += tss;

            // Update PDC & Time-in-Zone from 1 Hz stream when available
            if (r.Samples.Count >= 10 && r.Samples.Any(s => s.PowerW > 10))
            {
                var w1Hz = ResamplePowerToOneHz(r.Samples);
                UpdateBestMmp(w1Hz, bestMmp, r.Id, rideDate.ToString("yyyy-MM-dd"));

                for (int i = 0; i < w1Hz.Length; i++)
                {
                    double frac = w1Hz[i] / ftp;
                    int cz = frac <= 0.55 ? 0 : frac <= 0.75 ? 1 : frac <= 0.90 ? 2 : frac <= 1.05 ? 3 : frac <= 1.20 ? 4 : frac <= 1.50 ? 5 : 6;
                    cogganSec[cz] += 1.0;

                    int sz = frac <= 0.76 ? 0 : frac <= 1.00 ? 1 : 2;
                    seilerSec[sz] += 1.0;
                }
            }
            else if (r.Samples.Count >= 10 && r.Samples.Any(s => s.HeartRateBpm is > 35))
            {
                // HR-based Seiler distribution fallback
                foreach (var s in r.Samples)
                {
                    if (s.HeartRateBpm is not > 35) continue;
                    double hr = s.HeartRateBpm.Value;
                    int sz = hr <= lthr * 0.89 ? 0 : hr <= lthr * 0.99 ? 1 : 2;
                    seilerSec[sz] += 1.0;
                }
            }
            else if (r.DurationSec > 60 && ifVal.HasValue)
            {
                // Summary-only ride distribution approximation
                double f = ifVal.Value;
                int sz = f <= 0.76 ? 0 : f <= 0.98 ? 1 : 2;
                seilerSec[sz] += r.DurationSec;
                int cz = f <= 0.55 ? 0 : f <= 0.75 ? 1 : f <= 0.90 ? 2 : f <= 1.05 ? 3 : 4;
                cogganSec[cz] += r.DurationSec;
            }

            recentSummaries.Add(new RideSummary
            {
                Id = r.Id,
                RouteId = r.RouteId,
                RouteName = r.RouteName,
                StartedAtUnixMs = r.StartedAtUnixMs,
                DurationSec = r.DurationSec,
                TotalDistanceM = r.TotalDistanceM,
                TotalAscentM = r.TotalAscentM,
                AvgPowerW = r.AvgPowerW,
                NormalizedPowerW = npW,
                Tss = tss,
                AvgSpeedKmh = r.AvgSpeedKmh,
                AvgHeartRateBpm = r.AvgHeartRateBpm,
                SampleCount = r.Samples.Count,
                ExternalSource = r.ExternalSource,
                ExternalId = r.ExternalId,
                WorkoutName = r.WorkoutName,
            });
        }

        // Compute 180-day Banister PMC (CTL 42d, ATL 7d, TSB = CTL_{t-1} - ATL_{t-1})
        var pmc = new List<PmcDailyPoint>(windowDays);
        double ctl = 0, atl = 0;
        double last28Hours = 0, last28Tss = 0;
        int activeWeeks = 0;
        var weeksWithRide = new HashSet<int>();

        for (int i = 0; i < windowDays; i++)
        {
            var day = startDate.AddDays(i);
            double tssToday = dailyTss.GetValueOrDefault(day);
            double hrsToday = dailyHours.GetValueOrDefault(day);
            int cntToday = dailyCount.GetValueOrDefault(day);

            double tsb = ctl - atl;
            ctl = ctl + (tssToday - ctl) / 42.0;
            atl = atl + (tssToday - atl) / 7.0;

            pmc.Add(new PmcDailyPoint
            {
                Date = day.ToString("yyyy-MM-dd"),
                Tss = Math.Round(tssToday, 1),
                Ctl = Math.Round(ctl, 1),
                Atl = Math.Round(atl, 1),
                Tsb = Math.Round(tsb, 1),
                DurationHours = Math.Round(hrsToday, 2),
                RideCount = cntToday,
            });

            if (i >= windowDays - 28)
            {
                last28Hours += hrsToday;
                last28Tss += tssToday;
            }
            if (cntToday > 0) weeksWithRide.Add(i / 7);
        }

        activeWeeks = weeksWithRide.Count;
        int totalWeeksInWindow = Math.Max(1, windowDays / 7);
        double consistencyPct = Math.Round(100.0 * activeWeeks / totalWeeksInWindow, 1);

        var latest = pmc.Count > 0 ? pmc[^1] : new PmcDailyPoint();
        double ctl28Ago = pmc.Count >= 29 ? pmc[^29].Ctl : 0;
        double rampRate4Wk = Math.Round((latest.Ctl - ctl28Ago) / 4.0, 2);
        double acwr = latest.Ctl >= 10.0 ? Math.Round(latest.Atl / latest.Ctl, 2) : 1.0;

        // Build PDC, Critical Power, W', and eFTP
        var pdc = new List<PowerDurationPoint>();
        foreach (var (sec, label) in PdcDurations)
        {
            var best = bestMmp[sec];
            pdc.Add(new PowerDurationPoint
            {
                DurationSec = sec,
                Label = label,
                Watts = Math.Round(best.Watts, 1),
                WattsPerKg = Math.Round(best.Watts / Math.Max(35.0, profile.WeightKg), 2),
                SourceRideId = string.IsNullOrEmpty(best.RideId) ? null : best.RideId,
                SourceDate = string.IsNullOrEmpty(best.DateIso) ? null : best.DateIso,
            });
        }

        double mmp5s = bestMmp[5].Watts;
        double mmp1m = bestMmp[60].Watts;
        double mmp5m = bestMmp[300].Watts;
        double mmp20m = bestMmp[1200].Watts;
        double mmp60m = bestMmp[3600].Watts;

        double? cpW = null;
        double? wPrimeKj = null;
        if (mmp5m > 100 && mmp20m > 80 && mmp5m > mmp20m * 1.03)
        {
            // Two-parameter hyperbolic CP model: Work(t) = CP * t + W'
            double work20 = mmp20m * 1200.0;
            double work5 = mmp5m * 300.0;
            double cp = (work20 - work5) / (1200.0 - 300.0);
            double wPrimeJ = work5 - cp * 300.0;
            if (cp is > 80 and < 550 && wPrimeJ is > 4000 and < 45000)
            {
                cpW = Math.Round(cp, 1);
                wPrimeKj = Math.Round(wPrimeJ / 1000.0, 1);
            }
        }

        double? eFtpW = null;
        double cand20 = mmp20m > 80 ? mmp20m * 0.95 : 0;
        double cand60 = mmp60m > 80 ? mmp60m : 0;
        double candCp = cpW ?? 0;
        double bestEftp = Math.Max(cand20, Math.Max(cand60, candCp));
        if (bestEftp >= 80) eFtpW = Math.Round(bestEftp, 0);

        var (phenotype, limiter) = ClassifyPhenotypeAndLimiter(mmp5s, mmp1m, mmp5m, mmp20m, ftp, profile.WeightKg, latest.Ctl);

        // Zone Distributions
        var seilerNames = new[] { ("Low (Z1–Z2 < LT1)", "#38bdf8"), ("Moderate (Z3–Z4 Threshold)", "#facc15"), ("High (Z5+ VO₂max/Anaerobic)", "#f43f5e") };
        double seilerTotal = Math.Max(1.0, seilerSec.Sum());
        var seilerBuckets = new List<ZoneDistributionBucket>();
        for (int i = 0; i < 3; i++)
        {
            seilerBuckets.Add(new ZoneDistributionBucket
            {
                Label = seilerNames[i].Item1,
                Minutes = Math.Round(seilerSec[i] / 60.0, 1),
                Percent = Math.Round(100.0 * seilerSec[i] / seilerTotal, 1),
                Color = seilerNames[i].Item2,
            });
        }

        string intensityDiag = seilerSec.Sum() < 300
            ? "Insufficient 6-month telemetry — import .FIT/.GPX files or sync Strava to unlock personalized intensity auditing."
            : seilerBuckets[1].Percent > 30
                ? $"Threshold-heavy distribution ({seilerBuckets[0].Percent:F0}% / {seilerBuckets[1].Percent:F0}% / {seilerBuckets[2].Percent:F0}%) — substantial 'grey zone' tempo time; adding polarized Z2 volume & crisp Z5 blocks will improve aerobic ceiling."
                : seilerBuckets[0].Percent >= 74 && seilerBuckets[2].Percent >= 8
                    ? $"Well-polarized distribution ({seilerBuckets[0].Percent:F0}% / {seilerBuckets[1].Percent:F0}% / {seilerBuckets[2].Percent:F0}%) — strong alignment with Seiler 80/20 endurance principles."
                    : $"Aerobic-dominant base ({seilerBuckets[0].Percent:F0}% / {seilerBuckets[1].Percent:F0}% / {seilerBuckets[2].Percent:F0}%) — solid endurance foundation; ready to layer structured Z4–Z5 overload.";

        var cogganMeta = new[]
        {
            ("Z1 Recovery", "#94a3b8"), ("Z2 Endurance", "#38bdf8"), ("Z3 Tempo", "#4ade80"),
            ("Z4 Threshold", "#facc15"), ("Z5 VO₂max", "#fb923c"), ("Z6 Anaerobic", "#f43f5e"), ("Z7 Sprint", "#c084fc")
        };
        double cogganTotal = Math.Max(1.0, cogganSec.Sum());
        var cogganBuckets = new List<ZoneDistributionBucket>();
        for (int i = 0; i < 7; i++)
        {
            cogganBuckets.Add(new ZoneDistributionBucket
            {
                Label = cogganMeta[i].Item1,
                Minutes = Math.Round(cogganSec[i] / 60.0, 1),
                Percent = Math.Round(100.0 * cogganSec[i] / cogganTotal, 1),
                Color = cogganMeta[i].Item2,
            });
        }

        recentSummaries.Reverse();

        return new TrainingAnalyticsReport
        {
            WindowDays = windowDays,
            TotalRides = rides.Count,
            PowerRides = powerRides,
            HrOnlyRides = hrOnlyRides,
            TotalHours = Math.Round(totalHours, 1),
            TotalDistanceKm = Math.Round(totalDistKm, 1),
            TotalAscentM = Math.Round(totalAscent, 0),
            TotalTss = Math.Round(totalTss, 0),
            AvgWeeklyHours28d = Math.Round(last28Hours / 4.0, 1),
            AvgWeeklyTss28d = Math.Round(last28Tss / 4.0, 0),
            CurrentCtl = latest.Ctl,
            CurrentAtl = latest.Atl,
            CurrentTsb = latest.Tsb,
            Acwr = acwr,
            RampRate4Wk = rampRate4Wk,
            ConsistencyPct = consistencyPct,
            IsColdStart = rides.Count < 4 || latest.Ctl < 12,
            ConfiguredFtpW = profile.FtpW,
            EstimatedFtpW = eFtpW,
            CriticalPowerW = cpW,
            WPrimeKj = wPrimeKj,
            Phenotype = phenotype,
            PrimaryLimiter = limiter,
            IntensityDiagnosis = intensityDiag,
            PmcHistory = pmc,
            PowerCurve = pdc,
            SeilerZones = seilerBuckets,
            CogganZones = cogganBuckets,
            RecentRides = recentSummaries.Take(40).ToList(),
        };
    }

    private static void UpdateBestMmp(
        double[] w1Hz,
        Dictionary<int, (double Watts, string RideId, string DateIso)> bestMmp,
        string rideId,
        string dateIso)
    {
        int n = w1Hz.Length;
        if (n < 5) return;
        var prefix = new double[n + 1];
        for (int i = 0; i < n; i++) prefix[i + 1] = prefix[i] + w1Hz[i];

        foreach (var (sec, _) in PdcDurations)
        {
            if (n < sec) continue;
            double maxAvg = 0;
            for (int i = sec; i <= n; i++)
            {
                double avg = (prefix[i] - prefix[i - sec]) / sec;
                if (avg > maxAvg) maxAvg = avg;
            }
            if (maxAvg > bestMmp[sec].Watts)
            {
                bestMmp[sec] = (maxAvg, rideId, dateIso);
            }
        }
    }

    private static (string Phenotype, string Limiter) ClassifyPhenotypeAndLimiter(
        double mmp5s, double mmp1m, double mmp5m, double mmp20m,
        double ftpW, double weightKg, double ctl)
    {
        if (mmp5m < 60 && mmp20m < 60)
        {
            return (
                "Baseline / Cold Start",
                ctl < 15
                    ? "Build consistent Zone 2 aerobic volume and complete a 20-min FTP or Ramp test to establish your Power Duration Curve."
                    : "Sync Strava or import .FIT rides with power data to profile your 5s–60m power curve."
            );
        }

        double refFtp = mmp20m > 80 ? mmp20m * 0.95 : ftpW;
        double vo2Ratio = mmp5m / Math.Max(80, refFtp);    // Typical ~1.18..1.25
        double anaRatio = mmp1m / Math.Max(80, refFtp);    // Typical ~1.55..1.80
        double sprintRatio = mmp5s / Math.Max(80, refFtp); // Typical ~3.0..4.2
        double wkg = refFtp / Math.Max(35, weightKg);

        if (sprintRatio > 3.9 && anaRatio > 1.75)
            return ("Sprinter / Explosive", "Strong neuromuscular punch; prioritize aerobic durability (Z2) and sustained threshold (Z4) to reach finishes fresh.");
        if (anaRatio > 1.72 && vo2Ratio > 1.24)
            return ("Anaerobic Puncheur", "High 1–5 min repeatability; fractional utilization (Sweet Spot / 2×20m Threshold) will lift sustained FTP fastest.");
        if (wkg >= 3.8 && vo2Ratio >= 1.20)
            return ("Alpine Climber", "High W/kg & aerobic power; combine long mountain tempo blocks with targeted VO₂max ceiling work.");
        if (vo2Ratio < 1.15 && mmp20m > 80)
            return ("Time Trialist / Diesel", "High fractional utilization (FTP close to VO₂max ceiling); raising 4–5 min VO₂max power is your #1 lever for FTP gains.");

        return ("All-Rounder", "Balanced power profile across durations; periodized Polarized/Pyramidal overload will raise both threshold and durability.");
    }
}
