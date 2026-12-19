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
        // Compute true wall-clock duration without clamping up to samples.Count so >1 Hz recordings resample accurately
        int rawSpanSec = (int)Math.Ceiling(Math.Max(0.0, samples[^1].ElapsedSec)) + 1;
        int totalSec = Math.Clamp(rawSpanSec, 1, 86400);
        // Fast path only when sample count matches elapsed duration at ~1 Hz
        if (Math.Abs(totalSec - samples.Count) <= Math.Max(15, totalSec * 0.08))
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
        double totalHours = 0, totalDistKm = 0, totalAscent = 0, totalTss = 0, totalWorkKj = 0;
        double longestRideKm = 0, longestRideHours = 0, biggestTssRide = 0;
        double viSum = 0, ifSum = 0, cadSum = 0, decouplingSum = 0;
        int viCount = 0, ifCount = 0, cadCount = 0, decouplingCount = 0;
        double observedMaxHr = 0;
        DateOnly? lastRideDate = null;
        var recentSummaries = new List<RideSummary>();

        double ftp = Math.Max(80.0, profile.FtpW);
        int maxHr = profile.EffectiveMaxHrBpm();
        int restHr = profile.RestingHrBpm;
        int lthr = profile.EffectiveLthrBpm();
        double weightKg = Math.Max(35.0, profile.WeightKg);

        // Per-ride intermediate physiology records for chronological VO2max / eFTP / EF trajectory
        var ridePhys = new List<(
            DateOnly Date,
            string RideId,
            string RideName,
            double? Vo2Raw,
            string? Vo2Method,
            double RideFtpCand,
            double? Ef)>();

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
            if (r.TotalDistanceM / 1000.0 > longestRideKm) longestRideKm = r.TotalDistanceM / 1000.0;
            if (hrs > longestRideHours) longestRideHours = hrs;
            if (tss > biggestTssRide) biggestTssRide = tss;
            if (lastRideDate == null || rideDate > lastRideDate.Value) lastRideDate = rideDate;

            if (r.AvgPowerW > 10)
            {
                totalWorkKj += (r.AvgPowerW * r.DurationSec) / 1000.0;
                if (npW is > 10)
                {
                    double vi = npW.Value / r.AvgPowerW;
                    if (vi is >= 0.98 and <= 2.2) { viSum += vi; viCount++; }
                }
            }
            if (ifVal is > 0.2 and <= 1.6) { ifSum += ifVal.Value; ifCount++; }
            if (r.AvgCadenceRpm is >= 35 and <= 135) { cadSum += r.AvgCadenceRpm; cadCount++; }
            if (r.MaxHeartRateBpm is > 60 && r.MaxHeartRateBpm.Value > observedMaxHr) observedMaxHr = r.MaxHeartRateBpm.Value;
            foreach (var s in r.Samples)
            {
                if (s.HeartRateBpm is > 60 and <= 230 && s.HeartRateBpm.Value > observedMaxHr)
                    observedMaxHr = s.HeartRateBpm.Value;
            }
            var decoup = ComputeAerobicDecouplingPct(r);
            if (decoup.HasValue) { decouplingSum += decoup.Value; decouplingCount++; }

            double rideBest5m = 0, rideBest10m = 0, rideBest20m = 0, rideBest60m = 0;

            // Update PDC & Time-in-Zone from 1 Hz stream when available
            if (r.Samples.Count >= 10 && r.Samples.Any(s => s.PowerW > 10))
            {
                var w1Hz = ResamplePowerToOneHz(r.Samples);
                UpdateBestMmp(w1Hz, bestMmp, r.Id, rideDate.ToString("yyyy-MM-dd"),
                    out rideBest5m, out rideBest10m, out rideBest20m, out rideBest60m);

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

            // Per-ride scientific VO2max, eFTP candidate & Aerobic Efficiency Factor (EF = NP / AvgHR)
            var (vo2Raw, vo2Method) = EstimateRideVo2Max(
                r, npW, rideBest5m, rideBest20m, weightKg, restHr, maxHr);

            double rideFtpCand = Math.Max(
                rideBest20m > 80 ? rideBest20m * 0.95 : 0,
                Math.Max(
                    rideBest60m > 80 ? rideBest60m : 0,
                    Math.Max(
                        rideBest10m > 85 ? rideBest10m * 0.89 : 0,
                        rideBest5m > 95 ? rideBest5m * 0.81 : 0)));
            if (rideFtpCand < 80 && npW is > 90 && r.DurationSec >= 1800)
            {
                // Conservative summary fallback for long rides without 1 Hz stream
                rideFtpCand = r.DurationSec >= 3300 ? npW.Value * 0.95 : npW.Value * 0.90;
            }

            double? ef = (npW is > 60 && r.AvgHeartRateBpm is > 75 && r.DurationSec >= 900)
                ? Math.Round(npW.Value / r.AvgHeartRateBpm.Value, 2)
                : null;

            ridePhys.Add((rideDate, r.Id, r.RouteName, vo2Raw, vo2Method, rideFtpCand, ef));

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
        double last7Hours = 0, last7Tss = 0;
        int activeDays28 = 0;
        var last7DailyTss = new List<double>(7);
        int activeWeeks = 0;
        var weeksWithRide = new HashSet<int>();

        for (int i = 0; i < windowDays; i++)
        {
            var day = startDate.AddDays(i);
            double tssToday = dailyTss.GetValueOrDefault(day);
            double hrsToday = dailyHours.GetValueOrDefault(day);
            int cntToday = dailyCount.GetValueOrDefault(day);

            double tsb = ctl - atl;
            if (Math.Abs(tsb) < 0.05) tsb = 0.0;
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
                if (cntToday > 0) activeDays28++;
            }
            if (i >= windowDays - 7)
            {
                last7Hours += hrsToday;
                last7Tss += tssToday;
                last7DailyTss.Add(tssToday);
            }
            if (cntToday > 0) weeksWithRide.Add(i / 7);
        }

        // Carl Foster 7-day Training Monotony & Strain (Mean / SD of daily TSS)
        double monotony7d = 0;
        double strain7d = 0;
        if (last7DailyTss.Count == 7 && last7Tss > 10)
        {
            double mean7 = last7Tss / 7.0;
            double var7 = last7DailyTss.Sum(x => (x - mean7) * (x - mean7)) / 7.0;
            double sd7 = Math.Sqrt(var7);
            monotony7d = sd7 > 2.0 ? Math.Round(Math.Clamp(mean7 / sd7, 0.0, 5.0), 2) : (mean7 > 5 ? 3.5 : 0.0);
            strain7d = Math.Round(last7Tss * monotony7d, 0);
        }
        int? daysSinceLastRide = lastRideDate.HasValue ? Math.Max(0, today.DayNumber - lastRideDate.Value.DayNumber) : null;

        activeWeeks = weeksWithRide.Count;
        int totalWeeksInWindow = Math.Max(1, windowDays / 7);
        double consistencyPct = Math.Round(100.0 * activeWeeks / totalWeeksInWindow, 1);

        var latest = pmc.Count > 0 ? pmc[^1] : new PmcDailyPoint();
        double ctl28Ago = pmc.Count >= 29 ? pmc[^29].Ctl : 0;
        double fitnessDelta28d = Math.Round(latest.Ctl - ctl28Ago, 1);
        double rampRate4Wk = Math.Round(fitnessDelta28d / 4.0, 2);
        double acwr = latest.Ctl >= 10.0 ? Math.Round(latest.Atl / latest.Ctl, 2) : 1.0;
        double recent48hTss = Math.Round(
            (pmc.Count >= 1 ? pmc[^1].Tss : 0) + (pmc.Count >= 2 ? pmc[^2].Tss : 0), 1);

        var pmcByDate = pmc.ToDictionary(p => p.Date, p => p);

        // Build chronological VO2max / Rolling eFTP / Aerobic Efficiency (EF) series
        var fitnessTrend = new List<FitnessTrendPoint>(ridePhys.Count);
        double? vo2Ewma = null;
        double rollingFtp = 0;
        DateOnly? lastFtpPeakDate = null;

        foreach (var rp in ridePhys)
        {
            if (rp.Vo2Raw.HasValue)
            {
                vo2Ewma = vo2Ewma.HasValue
                    ? vo2Ewma.Value * 0.72 + rp.Vo2Raw.Value * 0.28
                    : rp.Vo2Raw.Value;
            }

            // Rolling eFTP tracks best recent performance with gentle 1.2%/wk physiological decay after 28 days
            if (rollingFtp > 0 && lastFtpPeakDate.HasValue)
            {
                int daysSincePeak = rp.Date.DayNumber - lastFtpPeakDate.Value.DayNumber;
                if (daysSincePeak > 28)
                {
                    double decay = Math.Pow(0.9982, daysSincePeak - 28);
                    rollingFtp = Math.Max(profile.FtpW * 0.75, rollingFtp * decay);
                }
            }
            if (rp.RideFtpCand >= 80 && rp.RideFtpCand >= rollingFtp * 0.985)
            {
                rollingFtp = rollingFtp > 0
                    ? Math.Max(rp.RideFtpCand, rollingFtp * 0.6 + rp.RideFtpCand * 0.4)
                    : rp.RideFtpCand;
                lastFtpPeakDate = rp.Date;
            }

            var dateIso = rp.Date.ToString("yyyy-MM-dd");
            pmcByDate.TryGetValue(dateIso, out var pDay);

            if (rp.Vo2Raw.HasValue || rollingFtp >= 80 || rp.Ef.HasValue)
            {
                fitnessTrend.Add(new FitnessTrendPoint
                {
                    Date = dateIso,
                    RideId = rp.RideId,
                    RideName = rp.RideName,
                    Vo2MaxRaw = rp.Vo2Raw.HasValue ? Math.Round(rp.Vo2Raw.Value, 1) : null,
                    Vo2MaxSmoothed = vo2Ewma.HasValue ? Math.Round(vo2Ewma.Value, 1) : null,
                    Vo2MaxMethod = rp.Vo2Method,
                    EstimatedFtpW = rollingFtp >= 80 ? Math.Round(rollingFtp, 0) : null,
                    EfficiencyFactor = rp.Ef,
                    Ctl = pDay?.Ctl ?? latest.Ctl,
                    Atl = pDay?.Atl ?? latest.Atl,
                    Tsb = pDay?.Tsb ?? latest.Tsb,
                });
            }
        }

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
                WattsPerKg = Math.Round(best.Watts / weightKg, 2),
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
        else if (rollingFtp >= 80) eFtpW = Math.Round(rollingFtp, 0);

        double effectiveFtpW = eFtpW ?? profile.FtpW;
        double ftpWkg = Math.Round(effectiveFtpW / weightKg, 2);
        string cogganCat = ClassifyCogganCategory(ftpWkg, profile.Sex);

        // Current VO2max + 30-day trend + ACSM classification
        double? currentVo2Max = vo2Ewma.HasValue
            ? Math.Round(vo2Ewma.Value, 1)
            : (mmp5m > 90
                ? Math.Round(Math.Clamp(10.8 * mmp5m / weightKg + 7.0, 22.0, 88.0), 1)
                : Math.Round(Math.Clamp(10.8 * (effectiveFtpW / 0.82) / weightKg + 7.0, 22.0, 88.0), 1));

        var cutoff30Iso = today.AddDays(-30).ToString("yyyy-MM-dd");
        var vo2Older = fitnessTrend.LastOrDefault(t => t.Vo2MaxSmoothed.HasValue && string.CompareOrdinal(t.Date, cutoff30Iso) <= 0)?.Vo2MaxSmoothed
            ?? fitnessTrend.FirstOrDefault(t => t.Vo2MaxSmoothed.HasValue)?.Vo2MaxSmoothed;
        double? vo2Delta30d = (vo2Ewma.HasValue && vo2Older.HasValue && fitnessTrend.Count(t => t.Vo2MaxSmoothed.HasValue) >= 2)
            ? Math.Round(vo2Ewma.Value - vo2Older.Value, 1)
            : null;
        string vo2Class = ClassifyVo2Max(currentVo2Max ?? 40.0, profile.Age, profile.Sex);

        var ftpOlder = fitnessTrend.LastOrDefault(t => t.EstimatedFtpW.HasValue && string.CompareOrdinal(t.Date, cutoff30Iso) <= 0)?.EstimatedFtpW
            ?? fitnessTrend.FirstOrDefault(t => t.EstimatedFtpW.HasValue)?.EstimatedFtpW;
        double? ftpDelta30dW = (eFtpW.HasValue && ftpOlder.HasValue && fitnessTrend.Count(t => t.EstimatedFtpW.HasValue) >= 2)
            ? Math.Round(eFtpW.Value - ftpOlder.Value, 0)
            : null;

        var efPoints = fitnessTrend.Where(t => t.EfficiencyFactor.HasValue).ToList();
        double? latestEf = efPoints.Count > 0 ? efPoints[^1].EfficiencyFactor : null;
        double? efOlder = efPoints.LastOrDefault(t => string.CompareOrdinal(t.Date, cutoff30Iso) <= 0)?.EfficiencyFactor
            ?? (efPoints.Count >= 2 ? efPoints[0].EfficiencyFactor : null);
        double? efDelta30d = (latestEf.HasValue && efOlder.HasValue && efPoints.Count >= 2)
            ? Math.Round(latestEf.Value - efOlder.Value, 2)
            : null;

        // Fitness Trend, Fatigue Score (0..100), and Training Readiness Score (0..100)
        string fitnessTrendLabel = ClassifyFitnessTrend(latest.Ctl, latest.Tsb, rampRate4Wk, acwr, rides.Count);
        var (fatigueScore, fatigueLabel) = ComputeFatigueStatus(latest.Ctl, latest.Atl, latest.Tsb, acwr, recent48hTss);
        var (readinessScore, readinessLabel, readinessAdvice) = ComputeTrainingReadiness(
            latest.Ctl, latest.Atl, latest.Tsb, acwr, recent48hTss, consistencyPct, rides.Count);

        var (phenotype, limiter) = ClassifyPhenotypeAndLimiter(mmp5s, mmp1m, mmp5m, mmp20m, ftp, weightKg, latest.Ctl);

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

        double? avgVi = viCount > 0 ? Math.Round(viSum / viCount, 2) : null;
        double? avgIf = ifCount > 0 ? Math.Round(ifSum / ifCount, 2) : null;
        double? avgCad = cadCount > 0 ? Math.Round(cadSum / cadCount, 0) : null;
        double? avgDecoup = decouplingCount > 0 ? Math.Round(decouplingSum / decouplingCount, 1) : null;
        double? obsMaxHr = observedMaxHr >= 100 ? Math.Round(observedMaxHr, 0) : null;
        double? fracUtilPct = (mmp5m >= 100 && effectiveFtpW >= 80)
            ? Math.Round(Math.Clamp(effectiveFtpW / mmp5m * 100.0, 55.0, 96.0), 1)
            : null;

        var insights = BuildAnalysisInsights(
            rides.Count, powerRides, latest.Ctl, latest.Atl, latest.Tsb, acwr, fitnessDelta28d,
            fitnessTrendLabel, readinessScore, readinessLabel, currentVo2Max, vo2Delta30d, vo2Class,
            eFtpW, profile.FtpW, ftpWkg, cogganCat, latestEf, efDelta30d, limiter);

        var execSummary = BuildExecutiveSummaryParagraphs(
            rides.Count, powerRides, hrOnlyRides, totalHours, totalDistKm, totalAscent, totalTss,
            latest.Ctl, latest.Atl, latest.Tsb, acwr, fitnessDelta28d, rampRate4Wk, fitnessTrendLabel,
            readinessScore, readinessLabel, readinessAdvice, fatigueLabel, fatigueScore, recent48hTss,
            monotony7d, strain7d, daysSinceLastRide, activeDays28,
            currentVo2Max, vo2Delta30d, vo2Class, eFtpW, profile.FtpW, ftpDelta30dW, ftpWkg, cogganCat,
            cpW, wPrimeKj, fracUtilPct, latestEf, efDelta30d, avgDecoup, avgVi, avgCad, obsMaxHr,
            phenotype, limiter, intensityDiag);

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
            FtpDelta30dW = ftpDelta30dW,
            FtpWkg = ftpWkg,
            CogganCategory = cogganCat,
            CriticalPowerW = cpW,
            WPrimeKj = wPrimeKj,
            CurrentVo2Max = currentVo2Max,
            Vo2MaxDelta30d = vo2Delta30d,
            Vo2MaxClassification = vo2Class,
            FitnessTrendLabel = fitnessTrendLabel,
            FitnessDelta28d = fitnessDelta28d,
            FatigueScore = fatigueScore,
            FatigueLabel = fatigueLabel,
            Recent48hTss = recent48hTss,
            TrainingReadinessScore = readinessScore,
            TrainingReadinessLabel = readinessLabel,
            TrainingReadinessAdvice = readinessAdvice,
            LatestEfficiencyFactor = latestEf,
            EfficiencyFactorDelta30d = efDelta30d,
            AvgAerobicDecouplingPct = avgDecoup,
            FractionalUtilizationPct = fracUtilPct,
            AvgVariabilityIndex = avgVi,
            AvgIntensityFactor = avgIf,
            AvgCadenceRpm = avgCad,
            ObservedMaxHrBpm = obsMaxHr,
            TotalWorkKj = Math.Round(totalWorkKj, 0),
            Last7dHours = Math.Round(last7Hours, 1),
            Last7dTss = Math.Round(last7Tss, 0),
            TrainingMonotony7d = monotony7d,
            TrainingStrain7d = strain7d,
            DaysSinceLastRide = daysSinceLastRide,
            ActiveDaysLast28d = activeDays28,
            LongestRideKm = Math.Round(longestRideKm, 1),
            LongestRideHours = Math.Round(longestRideHours, 2),
            BiggestTssRide = Math.Round(biggestTssRide, 0),
            ExecutiveSummaryParagraphs = execSummary,
            AnalysisInsights = insights,
            FitnessTrend = fitnessTrend,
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

    /// <summary>
    /// Computes Joe Friel Aerobic Decoupling (Pw:Hr cardiac drift %) comparing first-half vs second-half
    /// Efficiency Factor (NP/AvgHR) on sustained rides >= 35 min with both 1 Hz Power and HR.
    /// Values &lt; 5% indicate solid aerobic base durability; &gt; 8% signals aerobic drift under fatigue.
    /// </summary>
    private static double? ComputeAerobicDecouplingPct(RideSession ride)
    {
        if (ride.DurationSec < 2100 || ride.Samples.Count < 120) return null;
        int mid = ride.Samples.Count / 2;
        var first = ride.Samples.GetRange(0, mid);
        var second = ride.Samples.GetRange(mid, ride.Samples.Count - mid);

        var hr1List = first.Where(s => s.HeartRateBpm is > 60).Select(s => s.HeartRateBpm!.Value).ToList();
        var hr2List = second.Where(s => s.HeartRateBpm is > 60).Select(s => s.HeartRateBpm!.Value).ToList();
        if (hr1List.Count < 40 || hr2List.Count < 40) return null;

        double np1 = ComputeNormalizedPowerFromSamples(first);
        double np2 = ComputeNormalizedPowerFromSamples(second);
        if (np1 < 60 || np2 < 60) return null;

        double ef1 = np1 / hr1List.Average();
        double ef2 = np2 / hr2List.Average();
        if (ef1 <= 0.1) return null;
        double driftPct = (ef1 - ef2) / ef1 * 100.0;
        return driftPct is >= -15.0 and <= 35.0 ? driftPct : null;
    }

    private static List<string> BuildExecutiveSummaryParagraphs(
        int totalRides, int powerRides, int hrOnlyRides, double totalHours, double totalDistKm, double totalAscent, double totalTss,
        double ctl, double atl, double tsb, double acwr, double fitnessDelta28d, double rampRate4Wk, string trendLabel,
        int readinessScore, string readinessLabel, string readinessAdvice, string fatigueLabel, int fatigueScore, double recent48hTss,
        double monotony7d, double strain7d, int? daysSinceLastRide, int activeDays28,
        double? vo2Max, double? vo2Delta30d, string vo2Class, double? eFtpW, double configFtpW, double? ftpDelta30dW, double ftpWkg, string cogganCat,
        double? cpW, double? wPrimeKj, double? fracUtilPct, double? latestEf, double? efDelta30d, double? avgDecoup,
        double? avgVi, double? avgCad, double? obsMaxHr, string phenotype, string limiter, string intensityDiag)
    {
        var paras = new List<string>();
        if (totalRides == 0)
        {
            paras.Add("No cycling activities were found in the last 180 days. Import your Garmin/Wahoo/Strava .FIT, .FIT.GZ, or .ZIP archives (or connect Strava) to generate a full physiological assessment of your fitness, VO₂max trend, fatigue, readiness, and FTP.");
            return paras;
        }

        // Paragraph 1: Fitness, Volume, Trajectory & Readiness Verdict
        string recencyTxt = daysSinceLastRide.HasValue
            ? (daysSinceLastRide.Value == 0 ? "your most recent ride was today" : daysSinceLastRide.Value == 1 ? "your last ride was yesterday" : $"your last ride was {daysSinceLastRide.Value} days ago")
            : "recent history is sparse";
        if (Math.Abs(tsb) < 0.05) tsb = 0.0;
        if (Math.Abs(rampRate4Wk) < 0.05) rampRate4Wk = 0.0;
        paras.Add(
            $"Current Fitness & Readiness: Across {totalRides} rides ({powerRides} with power, {hrOnlyRides} HR-only) totaling {totalHours:F1} hours, {totalDistKm:F0} km, +{totalAscent:F0} m elevation, and {totalTss:F0} TSS over the past 6 months, your Chronic Training Load (Fitness) sits at {ctl:F1} CTL — classified as {trendLabel} ({(fitnessDelta28d >= 0 ? "+" : "")}{fitnessDelta28d:F1} CTL over the last 28 days, {rampRate4Wk:+0.0;-0.0;+0.0} CTL/week across {activeDays28} active days). " +
            $"With Acute Fatigue at {atl:F1} ATL ({fatigueLabel}, fatigue index {fatigueScore}/100, 48h load {recent48hTss:F0} TSS), Form at TSB {tsb:+0.0;-0.0;+0.0}, and ACWR at {acwr:F2} ({recencyTxt}), your Training Readiness is {readinessScore}/100 ({readinessLabel}). {readinessAdvice}");

        // Paragraph 2: VO2max, FTP, Critical Power & Rider Phenotype
        var ftpSrc = eFtpW.HasValue
            ? $"estimated FTP is {eFtpW.Value:F0} W ({ftpWkg:F2} W/kg · {cogganCat}" +
              (ftpDelta30dW.HasValue ? $", {ftpDelta30dW.Value:+0;-0} W vs 30d ago" : "") + ")"
            : $"configured FTP is {configFtpW:F0} W ({ftpWkg:F2} W/kg · {cogganCat})";
        var vo2Txt = vo2Max.HasValue
            ? $"VO₂max is estimated at {vo2Max.Value:F1} ml/kg/min ({vo2Class} for age & sex" +
              (vo2Delta30d.HasValue ? $", {vo2Delta30d.Value:+0.0;-0.0} ml/kg/min over the last 30 days" : "") + ")"
            : "VO₂max requires rides with power & heart rate";
        var cpTxt = (cpW.HasValue && wPrimeKj.HasValue)
            ? $" Two-parameter Critical Power models at {cpW.Value:F0} W with an anaerobic W′ battery of {wPrimeKj.Value:F1} kJ" +
              (fracUtilPct.HasValue ? $" (fractional utilization {fracUtilPct.Value:F0}% of 5-min MAP)." : ".")
            : (fracUtilPct.HasValue ? $" Your threshold sits at {fracUtilPct.Value:F0}% of 5-min maximal aerobic power." : "");
        paras.Add(
            $"Aerobic Capacity & Power Profile ({phenotype}): Your {vo2Txt}, while your {ftpSrc}.{cpTxt} " +
            (obsMaxHr.HasValue ? $"Observed peak heart rate across imported rides is {obsMaxHr.Value:F0} bpm" : "No peak heart-rate ceiling recorded yet") +
            (avgCad.HasValue ? $" at an average pedaling cadence of {avgCad.Value:F0} rpm." : "."));

        // Paragraph 3: Economy, Durability, Load Variety & Actionable Focus
        var econParts = new List<string>();
        if (latestEf.HasValue)
        {
            econParts.Add($"Aerobic Efficiency Factor (NP/HR) is {latestEf.Value:F2} W/bpm" +
                          (efDelta30d.HasValue ? $" ({efDelta30d.Value:+0.00;-0.00} over 30d)" : ""));
        }
        if (avgDecoup.HasValue)
        {
            string dVerdict = avgDecoup.Value <= 5.0 ? "excellent aerobic durability" : avgDecoup.Value <= 8.0 ? "moderate late-ride drift" : "elevated cardiac drift (more steady Z2 recommended)";
            econParts.Add($"mean Pw:Hr aerobic decoupling is {avgDecoup.Value:F1}% ({dVerdict})");
        }
        if (avgVi.HasValue)
        {
            econParts.Add($"average Variability Index is {avgVi.Value:F2} ({(avgVi.Value <= 1.06 ? "smooth, steady pacing" : avgVi.Value <= 1.14 ? "rolling terrain pacing" : "punchy/surging power profile")})");
        }
        if (monotony7d > 0)
        {
            econParts.Add($"7-day Foster Monotony is {monotony7d:F2} (Strain {strain7d:F0}{(monotony7d > 2.0 ? " — high monotony, vary easy & hard days" : " — healthy hard/easy contrast")})");
        }
        string econSentence = econParts.Count > 0 ? string.Join("; ", econParts) + ". " : "";
        paras.Add($"Economy, Durability & Coaching Recommendation: {econSentence}{intensityDiag} {limiter}");

        return paras;
    }

    private static (double? Vo2Max, string? Method) EstimateRideVo2Max(
        RideSession ride,
        double? npW,
        double rideBest5mW,
        double rideBest20mW,
        double weightKg,
        int restHr,
        int maxHr)
    {
        double? powerHrVo2 = null;
        double hrSpan = Math.Max(30.0, maxHr - restHr);
        double refPower = npW ?? (ride.AvgPowerW > 50 ? ride.AvgPowerW : 0);

        // Method A: Firstbeat / ACSM submaximal cycling ergometry (Power + %HRR) on rides >= 12 min
        if (ride.DurationSec >= 720 && refPower >= 70 && ride.AvgHeartRateBpm is > 85)
        {
            double pctHrr = (ride.AvgHeartRateBpm.Value - restHr) / hrSpan;
            if (pctHrr is >= 0.48 and <= 0.97)
            {
                double vo2Ride = (10.8 * refPower / weightKg) + 7.0;
                double est = ((vo2Ride - 3.5) / pctHrr) + 3.5;
                if (est is >= 22.0 and <= 88.0)
                {
                    powerHrVo2 = est;
                }
            }
        }

        // Method B: Hawley & Noakes (1992) cycling MAP from 5-min peak power (or 20-min / 0.85)
        double? mapVo2 = null;
        double mapW = rideBest5mW >= 100
            ? rideBest5mW
            : (rideBest20mW >= 90 ? rideBest20mW / 0.85 : 0);
        if (mapW >= 100)
        {
            double est = (10.8 * mapW / weightKg) + 7.0;
            if (est is >= 22.0 and <= 88.0)
            {
                mapVo2 = est;
            }
        }

        if (powerHrVo2.HasValue && mapVo2.HasValue)
        {
            // When 5-min peak is clearly hard (exceeds submax projection), blend both; otherwise favor submax Power/HR!
            double chosen = mapVo2.Value > powerHrVo2.Value
                ? powerHrVo2.Value * 0.55 + mapVo2.Value * 0.45
                : powerHrVo2.Value;
            return (chosen, "power_hr");
        }
        if (powerHrVo2.HasValue) return (powerHrVo2.Value, "power_hr");
        if (mapVo2.HasValue) return (mapVo2.Value, "map_5m");
        return (null, null);
    }

    private static string ClassifyVo2Max(double vo2, int age, string sex)
    {
        // ACSM age- & sex-adjusted cardiorespiratory fitness norms
        bool isFemale = sex.Equals("female", StringComparison.OrdinalIgnoreCase);
        double agePenalty = Math.Max(0, (age - 25) * 0.35);
        double sup = (isFemale ? 49.0 : 56.0) - agePenalty;
        double exc = (isFemale ? 42.0 : 49.0) - agePenalty;
        double good = (isFemale ? 36.0 : 42.0) - agePenalty;
        double fair = (isFemale ? 31.0 : 36.0) - agePenalty;
        if (vo2 >= sup) return "Superior";
        if (vo2 >= exc) return "Excellent";
        if (vo2 >= good) return "Good";
        if (vo2 >= fair) return "Fair";
        return "Developing";
    }

    private static string ClassifyCogganCategory(double wkg, string sex)
    {
        bool isFemale = sex.Equals("female", StringComparison.OrdinalIgnoreCase);
        if (wkg >= (isFemale ? 5.1 : 5.7)) return "World Tour / Pro";
        if (wkg >= (isFemale ? 4.3 : 4.9)) return "Cat 1 / Elite";
        if (wkg >= (isFemale ? 3.7 : 4.2)) return "Cat 2 / Strong";
        if (wkg >= (isFemale ? 3.1 : 3.5)) return "Cat 3 / Competitive";
        if (wkg >= (isFemale ? 2.5 : 2.9)) return "Cat 4 / Enthusiast";
        if (wkg >= (isFemale ? 1.9 : 2.2)) return "Fitness / Recreational";
        return "Untrained / Base";
    }

    private static string ClassifyFitnessTrend(double ctl, double tsb, double rampWk, double acwr, int totalRides)
    {
        if (totalRides < 3 || ctl < 5) return "Baseline / Cold Start";
        if (acwr > 1.42 || tsb < -26) return "Overreaching Risk";
        if (tsb >= 6 && ctl >= 20 && rampWk <= 0.8) return "Peaking / Tapered";
        if (rampWk >= 2.2) return "Building Strongly";
        if (rampWk >= 0.6) return "Productive Build";
        if (rampWk <= -1.2) return "Detraining";
        return "Maintaining";
    }

    private static (int Score, string Label) ComputeFatigueStatus(double ctl, double atl, double tsb, double acwr, double recent48hTss)
    {
        double acwrTerm = Math.Clamp((acwr - 0.75) / 0.85, 0.0, 1.0) * 42.0;
        double tsbTerm = Math.Clamp((-tsb + 8.0) / 38.0, 0.0, 1.0) * 33.0;
        double acuteTerm = Math.Clamp(recent48hTss / 260.0, 0.0, 1.0) * 25.0;
        int score = (int)Math.Round(Math.Clamp(acwrTerm + tsbTerm + acuteTerm, 0.0, 100.0));
        if (ctl < 3 && atl < 5 && recent48hTss < 20) score = Math.Min(score, 12);

        string label = score switch
        {
            <= 25 => "Low / Fresh",
            <= 52 => "Moderate / Productive",
            <= 76 => "High / Absorbing Load",
            _ => "Very High / Recovery Needed",
        };
        return (score, label);
    }

    private static (int Score, string Label, string Advice) ComputeTrainingReadiness(
        double ctl,
        double atl,
        double tsb,
        double acwr,
        double recent48hTss,
        double consistencyPct,
        int totalRides)
    {
        if (totalRides == 0)
        {
            return (75, "Ready to Begin", "Import your .FIT/.FIT.GZ/.ZIP history or connect Strava to calibrate individualized readiness and CTL/ATL baselines.");
        }

        // 1. TSB Freshness curve (0..45 pts): optimal around -4..+14
        double tsbPts = tsb switch
        {
            >= -4 and <= 15 => 45.0,
            > 15 => Math.Max(28.0, 45.0 - (tsb - 15.0) * 0.6),
            >= -15 => 45.0 - (-4.0 - tsb) * 1.4,
            >= -25 => 29.6 - (-15.0 - tsb) * 1.8,
            _ => Math.Max(4.0, 11.6 - (-25.0 - tsb) * 0.8),
        };

        // 2. ACWR Injury/Overload Balance (0..30 pts): Gabbett sweet spot 0.80..1.25
        double acwrPts = acwr switch
        {
            >= 0.80 and <= 1.25 => 30.0,
            < 0.80 => Math.Max(18.0, 30.0 - (0.80 - acwr) * 18.0),
            <= 1.40 => 30.0 - (acwr - 1.25) * 90.0,
            _ => Math.Max(3.0, 16.5 - (acwr - 1.40) * 45.0),
        };

        // 3. 48-hour acute load recovery window (0..25 pts)
        double acuteRef = Math.Max(110.0, ctl * 2.4);
        double acuteRatio = recent48hTss / acuteRef;
        double acutePts = acuteRatio <= 0.75
            ? 25.0
            : Math.Max(4.0, 25.0 - (acuteRatio - 0.75) * 16.0);

        int score = (int)Math.Round(Math.Clamp(tsbPts + acwrPts + acutePts, 5.0, 99.0));

        if (Math.Abs(tsb) < 0.05) tsb = 0.0;
        if (score >= 80)
            return (score, "Prime · Key Session Ready",
                $"High freshness (TSB {tsb:+0.0;-0.0;+0.0}) with balanced workload ratio (ACWR {acwr:F2}) — ideal day for VO₂max, Threshold intervals, or an FTP test.");
        if (score >= 62)
            return (score, "Good · Productive Training",
                $"Solid physiological readiness (TSB {tsb:+0.0;-0.0;+0.0}, 48h load {recent48hTss:F0} TSS) — well suited for Sweet Spot, Tempo, or steady Zone 2 endurance.");
        if (score >= 42)
            return (score, "Moderate · Keep Aerobic",
                $"Noticeable residual fatigue (ATL {atl:F0}, TSB {tsb:+0.0;-0.0;+0.0}) — stick to easy Zone 1–2 aerobic spinning and defer high-intensity intervals 24–48 h.");
        return (score, "Low · Rest & Supercompensation",
            $"Elevated fatigue / overload signal (TSB {tsb:+0.0;-0.0;+0.0}, ACWR {acwr:F2}) — take a rest day or 35-min Z1 flush to absorb fitness gains safely.");
    }

    private static List<string> BuildAnalysisInsights(
        int totalRides, int powerRides, double ctl, double atl, double tsb, double acwr,
        double fitnessDelta28d, string trendLabel, int readinessScore, string readinessLabel,
        double? vo2Max, double? vo2Delta30d, string vo2Class,
        double? eFtpW, double configFtpW, double ftpWkg, string cogganCat,
        double? latestEf, double? efDelta30d, string limiter)
    {
        var list = new List<string>();
        if (totalRides == 0)
        {
            list.Add("No rides imported in the last 180 days yet — upload your .FIT, .FIT.GZ, or .ZIP archives to generate full physiological analytics.");
            return list;
        }

        list.Add($"Fitness & Trend: Chronic Training Load is {ctl:F1} ({trendLabel}, {(fitnessDelta28d >= 0 ? "+" : "")}{fitnessDelta28d:F1} CTL over the last 28 days) across {totalRides} rides ({powerRides} with power).");
        list.Add($"Training Readiness ({readinessScore}/100 — {readinessLabel}): Acute fatigue is {atl:F1} ATL with Form TSB {tsb:+0.0;-0.0} and ACWR {acwr:F2}.");

        if (vo2Max.HasValue)
        {
            var deltaTxt = vo2Delta30d.HasValue ? $" ({vo2Delta30d.Value:+0.0;-0.0} ml/kg/min over 30d)" : "";
            list.Add($"Estimated VO₂max: {vo2Max.Value:F1} ml/kg/min ({vo2Class} for age/sex){deltaTxt}.");
        }

        if (eFtpW.HasValue)
        {
            var diff = Math.Round(eFtpW.Value - configFtpW);
            var diffTxt = Math.Abs(diff) >= 4 ? $" — differs by {diff:+0;-0} W from configured {configFtpW:F0} W" : " — closely aligned with your configured FTP";
            list.Add($"Estimated FTP: {eFtpW.Value:F0} W ({ftpWkg:F2} W/kg · {cogganCat}){diffTxt}.");
        }
        else
        {
            list.Add($"Configured FTP: {configFtpW:F0} W ({ftpWkg:F2} W/kg · {cogganCat}). Import power-metered rides or complete a 20-min test for automatic eFTP tracking.");
        }

        if (latestEf.HasValue)
        {
            var efDeltaTxt = efDelta30d.HasValue ? $" ({efDelta30d.Value:+0.00;-0.00} vs 30d ago)" : "";
            list.Add($"Aerobic Efficiency (EF = NP/HR): {latestEf.Value:F2} W/bpm{efDeltaTxt} — rising EF reflects stronger aerobic economy at the same heart rate.");
        }

        if (!string.IsNullOrWhiteSpace(limiter))
        {
            list.Add($"Primary Limiter & Focus: {limiter}");
        }

        return list;
    }

    private static void UpdateBestMmp(
        double[] w1Hz,
        Dictionary<int, (double Watts, string RideId, string DateIso)> bestMmp,
        string rideId,
        string dateIso,
        out double rideBest5m,
        out double rideBest10m,
        out double rideBest20m,
        out double rideBest60m)
    {
        rideBest5m = 0;
        rideBest10m = 0;
        rideBest20m = 0;
        rideBest60m = 0;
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
            if (sec == 300) rideBest5m = maxAvg;
            else if (sec == 600) rideBest10m = maxAvg;
            else if (sec == 1200) rideBest20m = maxAvg;
            else if (sec == 3600) rideBest60m = maxAvg;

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
