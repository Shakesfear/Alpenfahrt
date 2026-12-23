using System.IO.Compression;
using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using AlpenRide.Api.Services;
using AlpenRide.Core;
using AlpenRide.Geo;
using Xunit;

namespace AlpenRide.Tests;

public sealed class TrainingAndStravaTests
{
    private static AppDatabase CreateTempDb(out string dbPath)
    {
        dbPath = Path.Combine(Path.GetTempPath(), $"alpenride_test_{Guid.NewGuid():N}.sqlite");
        return new AppDatabase(dbPath);
    }

    private static void CleanupDb(AppDatabase db, string dbPath)
    {
        db.Dispose();
        try { if (File.Exists(dbPath)) File.Delete(dbPath); } catch { }
        try { if (File.Exists(dbPath + "-wal")) File.Delete(dbPath + "-wal"); } catch { }
        try { if (File.Exists(dbPath + "-shm")) File.Delete(dbPath + "-shm"); } catch { }
    }

    private static RideSession MakeRide(
        string id,
        DateTimeOffset startedAt,
        int durationSec,
        Func<int, double> powerAtSec,
        Func<int, double?>? hrAtSec = null,
        string name = "Test Ride")
    {
        var samples = new List<RideSample>(durationSec);
        double dist = 0;
        double ele = 600;
        for (int t = 0; t < durationSec; t++)
        {
            double w = powerAtSec(t);
            double spd = Math.Max(2.0, w / 30.0);
            dist += spd;
            ele += (t % 60 < 30 ? 0.12 : -0.04);
            samples.Add(new RideSample
            {
                ElapsedSec = t,
                DistanceM = dist,
                Lat = 47.37 + t * 0.00001,
                Lon = 8.54 + t * 0.00001,
                ElevationM = ele,
                SpeedMs = spd,
                PowerW = w,
                CadenceRpm = w > 0 ? 88 : 0,
                HeartRateBpm = hrAtSec?.Invoke(t),
                Grade = 0.02,
            });
        }

        return new RideSession
        {
            Id = id,
            RouteId = "test-route",
            RouteName = name,
            StartedAtUnixMs = startedAt.ToUnixTimeMilliseconds(),
            DurationSec = durationSec,
            TotalDistanceM = dist,
            TotalAscentM = Math.Max(0, ele - 600),
            AvgPowerW = samples.Average(s => s.PowerW),
            MaxPowerW = samples.Max(s => s.PowerW),
            AvgSpeedKmh = (dist / Math.Max(1, durationSec)) * 3.6,
            AvgCadenceRpm = 88,
            AvgHeartRateBpm = samples.Any(s => s.HeartRateBpm.HasValue)
                ? samples.Where(s => s.HeartRateBpm.HasValue).Average(s => s.HeartRateBpm!.Value)
                : null,
            HasStreams = true,
            Samples = samples,
        };
    }

    [Fact]
    public void ActivityImporter_RoundTrips_Fit_Gpx_And_Tcx()
    {
        var started = new DateTimeOffset(2026, 6, 10, 8, 0, 0, TimeSpan.Zero);
        var original = MakeRide("orig-fit", started, 180, t => 220 + (t % 30), t => 145 + (t % 10), "Susten Pass");

        // 1. Binary Garmin .FIT round-trip via ActivityExporter -> ActivityImporter
        var fitBytes = ActivityExporter.ExportFit(original);
        var parsedFit = ActivityImporter.ParseActivityFile("Susten_Pass.fit", fitBytes);

        Assert.True(parsedFit.HasStreams);
        Assert.InRange(parsedFit.Samples.Count, 175, 185);
        Assert.InRange(parsedFit.AvgPowerW, 225, 245);
        Assert.NotNull(parsedFit.AvgHeartRateBpm);
        Assert.InRange(parsedFit.AvgHeartRateBpm!.Value, 145, 155);
        Assert.InRange(Math.Abs(parsedFit.StartedAtUnixMs - original.StartedAtUnixMs), 0, 5000);

        // 2. .GPX with Garmin TrackPointExtensions round-trip
        var gpxXml = ActivityExporter.ExportGpx(original);
        var parsedGpx = ActivityImporter.ParseActivityFile("Susten_Pass.gpx", Encoding.UTF8.GetBytes(gpxXml));
        Assert.InRange(parsedGpx.Samples.Count, 175, 185);
        Assert.InRange(parsedGpx.AvgPowerW, 225, 245);

        // 3. .TCX import
        const string tcx = """
            <?xml version="1.0" encoding="UTF-8"?>
            <TrainingCenterDatabase xmlns="http://www.garmin.com/xmlschemas/TrainingCenterDatabase/v2"
              xmlns:ns3="http://www.garmin.com/xmlschemas/ActivityExtension/v2">
              <Activities>
                <Activity Sport="Biking">
                  <Id>2026-06-12T07:00:00Z</Id>
                  <Lap StartTime="2026-06-12T07:00:00Z">
                    <Track>
                      <Trackpoint><Time>2026-06-12T07:00:00Z</Time><AltitudeMeters>500</AltitudeMeters><DistanceMeters>0</DistanceMeters><HeartRateBpm><Value>140</Value></HeartRateBpm><Cadence>85</Cadence><Extensions><ns3:TPX><ns3:Watts>240</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
                      <Trackpoint><Time>2026-06-12T07:00:10Z</Time><AltitudeMeters>502</AltitudeMeters><DistanceMeters>85</DistanceMeters><HeartRateBpm><Value>146</Value></HeartRateBpm><Cadence>90</Cadence><Extensions><ns3:TPX><ns3:Watts>260</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
                      <Trackpoint><Time>2026-06-12T07:00:20Z</Time><AltitudeMeters>505</AltitudeMeters><DistanceMeters>170</DistanceMeters><HeartRateBpm><Value>150</Value></HeartRateBpm><Cadence>92</Cadence><Extensions><ns3:TPX><ns3:Watts>250</ns3:Watts></ns3:TPX></Extensions></Trackpoint>
                    </Track>
                  </Lap>
                </Activity>
              </Activities>
            </TrainingCenterDatabase>
            """;
        var parsedTcx = ActivityImporter.ParseActivityFile("morning.tcx", Encoding.UTF8.GetBytes(tcx));
        Assert.Equal(3, parsedTcx.Samples.Count);
        Assert.InRange(parsedTcx.AvgPowerW, 248, 252);
        Assert.NotNull(parsedTcx.AvgHeartRateBpm);
        Assert.InRange(parsedTcx.AvgHeartRateBpm!.Value, 144, 147);
    }

    [Fact]
    public void ActivityImporter_Decompresses_FitGz_Zlib_SingleZip_And_BulkStravaZip()
    {
        var ride1 = MakeRide("r1", new DateTimeOffset(2026, 6, 1, 8, 0, 0, TimeSpan.Zero), 120, _ => 230, _ => 148, "Susten");
        var ride2 = MakeRide("r2", new DateTimeOffset(2026, 6, 3, 9, 0, 0, TimeSpan.Zero), 150, _ => 255, _ => 156, "Furka");
        var ride3 = MakeRide("r3", new DateTimeOffset(2026, 6, 5, 7, 30, 0, TimeSpan.Zero), 90, _ => 210, _ => 138, "Albula");

        var fit1 = ActivityExporter.ExportFit(ride1);
        var fit2 = ActivityExporter.ExportFit(ride2);
        var gpx3 = Encoding.UTF8.GetBytes(ActivityExporter.ExportGpx(ride3));

        static byte[] GzipBytes(byte[] raw)
        {
            using var ms = new MemoryStream();
            using (var gz = new GZipStream(ms, CompressionLevel.Optimal, leaveOpen: true))
                gz.Write(raw, 0, raw.Length);
            return ms.ToArray();
        }

        static byte[] ZlibBytes(byte[] raw)
        {
            using var ms = new MemoryStream();
            using (var zl = new ZLibStream(ms, CompressionLevel.Optimal, leaveOpen: true))
                zl.Write(raw, 0, raw.Length);
            return ms.ToArray();
        }

        // 1. Standalone .fit.gz (Strava export format)
        var fit1Gz = GzipBytes(fit1);
        var parsedGz = ActivityImporter.ParseActivityFile("12345678.fit.gz", fit1Gz);
        Assert.InRange(parsedGz.Samples.Count, 115, 125);
        Assert.InRange(parsedGz.AvgPowerW, 228, 232);

        // 2. ZLib-compressed .fit stream
        var fit1Zlib = ZlibBytes(fit1);
        var parsedZlib = ActivityImporter.ParseActivityFile("ride_zlib.fit", fit1Zlib);
        Assert.InRange(parsedZlib.Samples.Count, 115, 125);
        Assert.InRange(parsedZlib.AvgPowerW, 228, 232);

        // 3. Single Garmin Connect _ACTIVITY.zip containing one .fit
        byte[] garminSingleZip;
        using (var ms = new MemoryStream())
        {
            using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
            {
                var e = zip.CreateEntry("198273645_ACTIVITY.fit");
                using var es = e.Open();
                es.Write(fit2, 0, fit2.Length);
            }
            garminSingleZip = ms.ToArray();
        }
        var parsedSingleZip = ActivityImporter.ParseActivityFile("198273645.zip", garminSingleZip);
        Assert.InRange(parsedSingleZip.Samples.Count, 145, 155);
        Assert.InRange(parsedSingleZip.AvgPowerW, 253, 257);

        // 4. Bulk Strava/Garmin .zip containing nested .fit.gz, raw .fit, .gpx.gz, plus companion CSV & __MACOSX noise
        byte[] bulkZip;
        using (var ms = new MemoryStream())
        {
            using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
            {
                void AddEntry(string path, byte[] data)
                {
                    var e = zip.CreateEntry(path);
                    using var es = e.Open();
                    es.Write(data, 0, data.Length);
                }

                AddEntry("activities.csv", Encoding.UTF8.GetBytes("Activity ID,Activity Name\n1,Susten\n"));
                AddEntry("__MACOSX/activities/._1001.fit.gz", new byte[] { 0x00, 0x05, 0x16, 0x07 });
                AddEntry("activities/1001.fit.gz", fit1Gz);
                AddEntry("activities/1002.fit", fit2);
                AddEntry("activities/1003.gpx.gz", GzipBytes(gpx3));
            }
            bulkZip = ms.ToArray();
        }

        var (bulkRides, bulkErrors) = ActivityImporter.ParseActivityFileOrArchive("strava_export.zip", bulkZip);
        Assert.Empty(bulkErrors);
        Assert.Equal(3, bulkRides.Count);
        Assert.Contains(bulkRides, r => Math.Abs(r.AvgPowerW - 230) < 3);
        Assert.Contains(bulkRides, r => Math.Abs(r.AvgPowerW - 255) < 3);
        Assert.Contains(bulkRides, r => Math.Abs(r.AvgPowerW - 210) < 3);
    }

    [Fact]
    public void Deduplication_DetectsOverlaps_UpgradesRicherTelemetry_AndCleansExistingDuplicates()
    {
        var db = CreateTempDb(out var dbPath);
        try
        {
            var baseStart = new DateTimeOffset(2026, 7, 10, 8, 0, 0, TimeSpan.Zero);

            // 1. Existing summary-only Strava ride (no 1 Hz streams, no power)
            var stravaSummary = new RideSession
            {
                Id = "strava-777001",
                RouteId = "strava",
                RouteName = "Morning Susten Loop",
                StartedAtUnixMs = baseStart.ToUnixTimeMilliseconds(),
                DurationSec = 1800,
                TotalDistanceM = 16000,
                AvgPowerW = 0,
                AvgHeartRateBpm = 148,
                ExternalSource = "strava",
                ExternalId = "777001",
                HasStreams = false,
                Samples = new List<RideSample>(),
            };
            db.SaveRide(stravaSummary);

            // 2. Incoming .fit.gz recorded 2.5 minutes earlier (dual-recorded Garmin + Strava) WITH 1 Hz power & HR streams
            var richerFit = MakeRide("import-garmin-1", baseStart.AddSeconds(-150), 1860, _ => 245, _ => 150, "Garmin_Edge");
            var overlapId = db.FindOverlappingRideId(richerFit.StartedAtUnixMs, richerFit.DurationSec, richerFit.TotalDistanceM);
            Assert.Equal("strava-777001", overlapId);

            // Should upgrade existing row in-place, preserving Strava ID and route title!
            bool upgraded = db.MergeDuplicateRideIfRicher(overlapId!, richerFit);
            Assert.True(upgraded);
            Assert.Single(db.ListRides());

            var merged = db.GetRide("strava-777001");
            Assert.NotNull(merged);
            Assert.Equal("strava", merged!.ExternalSource);
            Assert.Equal("777001", merged.ExternalId);
            Assert.Equal("Morning Susten Loop", merged.RouteName);
            Assert.True(merged.HasStreams);
            Assert.InRange(merged.AvgPowerW, 240, 250);

            // 3. Re-importing an equivalent/less-detailed copy is skipped (returns false)
            var weakerCopy = MakeRide("import-gpx-copy", baseStart.AddSeconds(45), 1810, _ => 0, _ => 148, "Copy");
            var dupId = db.FindOverlappingRideId(weakerCopy.StartedAtUnixMs, weakerCopy.DurationSec, weakerCopy.TotalDistanceM);
            Assert.Equal("strava-777001", dupId);
            Assert.False(db.MergeDuplicateRideIfRicher(dupId!, weakerCopy));
            Assert.Single(db.ListRides());

            // 4. Batch DeduplicateAllRides() cleans up pre-existing duplicate rows while preserving distinct rides
            var distinctRide = MakeRide("distinct-day2", baseStart.AddDays(1), 1200, _ => 220, _ => 142, "Day 2");
            var preExistingDup = MakeRide("dup-day2-watch", baseStart.AddDays(1).AddSeconds(180), 1180, _ => 0, _ => 141, "Watch Copy");
            preExistingDup.ExternalSource = "strava";
            preExistingDup.ExternalId = "888002";
            db.SaveRide(distinctRide);
            db.SaveRide(preExistingDup);
            Assert.Equal(3, db.ListRides().Count);

            var (removed, remaining) = db.DeduplicateAllRides();
            Assert.Equal(1, removed);
            Assert.Equal(2, remaining);

            // Verify richest ride ("distinct-day2") survived AND inherited the Strava ExternalId!
            var keptDay2 = db.GetRide("distinct-day2");
            Assert.NotNull(keptDay2);
            Assert.Equal("888002", keptDay2!.ExternalId);
            Assert.Null(db.GetRide("dup-day2-watch"));
        }
        finally
        {
            CleanupDb(db, dbPath);
        }
    }

    [Fact]
    public void TrainingAnalytics_ComputesCogganTss_SexTrimpHrTss_Pmc_And_Pdc()
    {
        var profile = new AthleteProfile { FtpW = 260, WeightKg = 74, Age = 38, Sex = "male", RestingHrBpm = 50, MaxHrBpm = 185, LthrBpm = 166 };

        // 1 hour steady @ FTP (260W) -> NP = 260W, IF = 1.00, TSS = 100.0
        var steadyFtp = MakeRide("steady-ftp", DateTimeOffset.UtcNow.AddDays(-2), 3600, _ => 260, _ => 165);
        var (np, ifVal, tss, src) = TrainingAnalyticsService.ComputeRideMetrics(steadyFtp, profile);
        Assert.Equal("power", src);
        Assert.NotNull(np);
        Assert.InRange(np!.Value, 259.5, 260.5);
        Assert.InRange(ifVal!.Value, 0.99, 1.01);
        Assert.InRange(tss, 99.0, 101.0);

        // Variable 1-min 380W / 1-min 140W intervals (Avg 260W) -> NP must exceed Avg Power (260W)
        var intervals = MakeRide("var-int", DateTimeOffset.UtcNow.AddDays(-1), 1800, t => (t / 60) % 2 == 0 ? 380 : 140);
        var (varNp, _, _, _) = TrainingAnalyticsService.ComputeRideMetrics(intervals, profile);
        Assert.NotNull(varNp);
        Assert.True(varNp!.Value > 275, $"Expected variable NP > 275W, got {varNp.Value}");

        // HR-only ride -> sex-specific Banister TRIMP hrTSS fallback
        var hrOnly = MakeRide("hr-only", DateTimeOffset.UtcNow.AddDays(-3), 3600, _ => 0, _ => 166);
        var (_, _, maleHrTss, hrSrc) = TrainingAnalyticsService.ComputeRideMetrics(hrOnly, profile);
        Assert.Equal("hr_trimp", hrSrc);
        Assert.InRange(maleHrTss, 94, 106);

        var femaleProfile = new AthleteProfile { FtpW = 200, WeightKg = 60, Age = 35, Sex = "female", RestingHrBpm = 52, MaxHrBpm = 186, LthrBpm = 168 };
        var (_, _, femaleHrTss, _) = TrainingAnalyticsService.ComputeRideMetrics(hrOnly, femaleProfile);
        Assert.True(femaleHrTss > 70 && femaleHrTss < 120);

        // 180-day Banister PMC + PDC/CP/eFTP integration
        var db = CreateTempDb(out var dbPath);
        try
        {
            var now = new DateTimeOffset(2026, 9, 1, 12, 0, 0, TimeSpan.Zero);
            for (int d = 60; d >= 1; d -= 2)
            {
                // Mix Z2 rides + one strong 20m threshold effort to populate PDC
                var ride = d == 4
                    ? MakeRide($"r-{d}", now.AddDays(-d), 1500, t => t < 1200 ? 290 : 180, _ => 168)
                    : MakeRide($"r-{d}", now.AddDays(-d), 3600, _ => 195, _ => 136);
                db.SaveRide(ride);
            }

            var svc = new TrainingAnalyticsService();
            var report = svc.AnalyzeHistory(db, profile, 180, now);

            Assert.Equal(180, report.PmcHistory.Count);
            Assert.False(report.IsColdStart);
            Assert.True(report.CurrentCtl > 15, $"Expected CTL > 15, got {report.CurrentCtl}");
            Assert.True(report.CurrentAtl > 15, $"Expected ATL > 15, got {report.CurrentAtl}");
            Assert.NotNull(report.EstimatedFtpW);
            Assert.InRange(report.EstimatedFtpW!.Value, 265, 290); // 95% of 290W = 275.5W
            Assert.Equal(7, report.PowerCurve.Count);
            Assert.Equal(3, report.SeilerZones.Count);
            Assert.Equal(7, report.CogganZones.Count);
            Assert.NotNull(report.CurrentVo2Max);
            Assert.InRange(report.CurrentVo2Max!.Value, 32, 75);
            Assert.NotEmpty(report.FitnessTrend);
            Assert.All(report.FitnessTrend, pt => Assert.NotNull(pt.Vo2MaxSmoothed));
            Assert.InRange(report.TrainingReadinessScore, 5, 99);
            Assert.InRange(report.FatigueScore, 0, 100);
            Assert.False(string.IsNullOrWhiteSpace(report.FitnessTrendLabel));
            Assert.False(string.IsNullOrWhiteSpace(report.TrainingReadinessAdvice));
            Assert.True(report.AnalysisInsights.Count >= 4);
            Assert.Equal(3, report.ExecutiveSummaryParagraphs.Count);
            Assert.True(report.TotalWorkKj > 0);
            Assert.NotNull(report.AvgAerobicDecouplingPct);
            Assert.NotNull(report.ObservedMaxHrBpm);
            Assert.NotNull(report.AvgVariabilityIndex);
            Assert.True(report.ActiveDaysLast28d > 0);
        }
        finally
        {
            CleanupDb(db, dbPath);
        }
    }

    [Fact]
    public void TrainingPlan_EnforcesPeriodization_MastersCadence_Spacing_And_ValidZwo()
    {
        var planSvc = new TrainingPlanService();

        var healthyAnalytics = new TrainingAnalyticsReport
        {
            WindowDays = 180,
            TotalRides = 48,
            IsColdStart = false,
            CurrentCtl = 48,
            CurrentAtl = 45,
            CurrentTsb = 3,
            Acwr = 0.94,
            AvgWeeklyHours28d = 7.2,
            Phenotype = "All-Rounder",
            PrimaryLimiter = "Threshold",
        };

        // 1. Masters athlete (age 52) -> 2:1 recovery cadence, valid .zwo on every active session, >=48h hard-day spacing
        var mastersProfile = new AthleteProfile { Age = 52, Sex = "male", FtpW = 250, WeightKg = 76 };
        var mastersPlan = planSvc.GeneratePlan(new TrainingPlanRequest
        {
            Goal = "ftp_increase",
            HoursPerWeek = 8.0,
            Weeks = 8,
            Methodology = "auto",
            LongRideDayOfWeek = 0,
        }, healthyAnalytics, mastersProfile);

        Assert.Equal("2:1 (Masters)", mastersPlan.MesocyclePattern);
        Assert.Equal(8, mastersPlan.Weeks.Count);
        Assert.Equal("Taper", mastersPlan.Weeks[^1].Phase);
        Assert.True(mastersPlan.Weeks[^1].ProjectedTsb > 4, $"Expected positive Taper TSB, got {mastersPlan.Weeks[^1].ProjectedTsb}");
        Assert.Contains(mastersPlan.Weeks, w => w.Phase == "Recovery");

        var hardTypes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
            { "sweet_spot", "threshold", "vo2max", "anaerobic", "ftp_test" };
        foreach (var wk in mastersPlan.Weeks)
        {
            int prevHardDay = -10;
            foreach (var s in wk.Sessions)
            {
                if (!string.Equals(s.SessionType, "rest", StringComparison.OrdinalIgnoreCase))
                {
                    Assert.NotNull(s.ZwoXml);
                    Assert.Contains("<workout_file>", s.ZwoXml);
                    Assert.Contains("<workout>", s.ZwoXml);
                    Assert.True(s.DurationMin >= 30);
                }
                if (hardTypes.Contains(s.SessionType))
                {
                    Assert.True(s.DayIndex - prevHardDay >= 2,
                        $"Hard sessions too close in week {wk.WeekNumber}: day {prevHardDay} and {s.DayIndex}");
                    prevHardDay = s.DayIndex;
                }
            }
        }

        // 2. Fatigued young athlete (TSB -28, ACWR 1.38) -> Week 1 Adaptation intro + 3:1 cadence
        var fatiguedAnalytics = new TrainingAnalyticsReport
        {
            WindowDays = 180,
            TotalRides = 60,
            IsColdStart = false,
            CurrentCtl = 62,
            CurrentAtl = 90,
            CurrentTsb = -28,
            Acwr = 1.45,
            AvgWeeklyHours28d = 10.5,
        };
        var youngProfile = new AthleteProfile { Age = 31, Sex = "female", FtpW = 235, WeightKg = 59 };
        var fatiguedPlan = planSvc.GeneratePlan(new TrainingPlanRequest
        {
            Goal = "gran_fondo",
            HoursPerWeek = 10.0,
            Weeks = 12,
        }, fatiguedAnalytics, youngProfile);

        Assert.Equal("3:1 (Standard)", fatiguedPlan.MesocyclePattern);
        Assert.Equal("Adaptation", fatiguedPlan.Weeks[0].Phase);
    }

    [Fact]
    public async Task StravaService_HandlesOAuth_TokenRefresh_DeduplicatedSync_And_FitUpload()
    {
        var db = CreateTempDb(out var dbPath);
        try
        {
            long actStartSec = DateTimeOffset.UtcNow.AddDays(-5).ToUnixTimeSeconds();
            string actStartIso = DateTimeOffset.FromUnixTimeSeconds(actStartSec).UtcDateTime.ToString("O");

            // Seed a local ride overlapping with Strava Activity #9002 so deduplication links it instead of duplicating
            var localOverlap = MakeRide("local-9002", DateTimeOffset.FromUnixTimeSeconds(actStartSec + 30), 1800, _ => 210);
            db.SaveRide(localOverlap);

            int tokenRefreshCount = 0;
            int uploadPostCount = 0;

            var handler = new StubHttpMessageHandler(req =>
            {
                var uri = req.RequestUri!.ToString();
                if (uri.Contains("/oauth/token"))
                {
                    tokenRefreshCount++;
                    var json = """
                        {
                          "access_token": "tok_fresh_123",
                          "refresh_token": "ref_fresh_456",
                          "expires_at": 4102444800,
                          "athlete": { "id": 778899, "firstname": "Stefan", "lastname": "Alpen", "weight": 75.5, "sex": "M" }
                        }
                        """;
                    return JsonResp(json);
                }
                if (uri.EndsWith("/api/v3/athlete"))
                {
                    return JsonResp("""{"id":778899,"firstname":"Stefan","lastname":"Alpen","weight":75.5,"ftp":272,"sex":"M"}""");
                }
                if (uri.Contains("/athlete/activities") && uri.Contains("page=1"))
                {
                    var arr = $$"""
                        [
                          {
                            "id": 9001,
                            "name": "Zurichsee Tempo",
                            "sport_type": "Ride",
                            "start_date": "{{DateTimeOffset.UtcNow.AddDays(-2).UtcDateTime:O}}",
                            "moving_time": 1800,
                            "elapsed_time": 1820,
                            "distance": 16500,
                            "total_elevation_gain": 220,
                            "device_watts": true,
                            "average_watts": 235,
                            "weighted_average_watts": 245,
                            "max_watts": 480,
                            "average_heartrate": 152,
                            "max_heartrate": 172,
                            "average_cadence": 89,
                            "average_speed": 9.16
                          },
                          {
                            "id": 9002,
                            "name": "Duplicate Local Ride",
                            "sport_type": "VirtualRide",
                            "start_date": "{{actStartIso}}",
                            "moving_time": 1800,
                            "elapsed_time": 1800,
                            "distance": 15000,
                            "total_elevation_gain": 120,
                            "device_watts": true,
                            "average_watts": 210
                          },
                          {
                            "id": 9003,
                            "name": "Morning 5k Run",
                            "sport_type": "Run",
                            "start_date": "{{DateTimeOffset.UtcNow.AddDays(-1).UtcDateTime:O}}",
                            "moving_time": 1500,
                            "distance": 5000
                          }
                        ]
                        """;
                    var r = JsonResp(arr);
                    r.Headers.Add("X-RateLimit-Usage", "4,12");
                    r.Headers.Add("X-RateLimit-Limit", "200,2000");
                    return r;
                }
                if (uri.Contains("/athlete/activities"))
                {
                    return JsonResp("[]");
                }
                if (uri.Contains("/activities/9001/streams"))
                {
                    var times = string.Join(',', Enumerable.Range(0, 60));
                    var watts = string.Join(',', Enumerable.Repeat(245, 60));
                    var hrs = string.Join(',', Enumerable.Repeat(154, 60));
                    var streams = $$"""
                        {
                          "time": { "data": [{{times}}] },
                          "watts": { "data": [{{watts}}] },
                          "heartrate": { "data": [{{hrs}}] }
                        }
                        """;
                    return JsonResp(streams);
                }
                if (uri.EndsWith("/api/v3/uploads") && req.Method == HttpMethod.Post)
                {
                    uploadPostCount++;
                    return JsonResp("""{"id":55501,"activity_id":888001,"status":"Your activity is ready."}""");
                }

                return new HttpResponseMessage(HttpStatusCode.NotFound);
            });

            using var http = new HttpClient(handler);
            var strava = new StravaService(db, http);

            // 1. Save config & generate auth URL
            var cfg = strava.SaveConfig("12345", "sec_abc", true);
            Assert.True(cfg.Configured);
            Assert.False(cfg.Connected);
            var authUrl = strava.BuildAuthorizationUrl("http://127.0.0.1:3001/api/strava/callback");
            Assert.Contains("client_id=12345", authUrl);
            var state = Uri.UnescapeDataString(authUrl.Split("state=")[1]);

            // 2. OAuth code exchange + /athlete sync
            var connected = await strava.ExchangeAuthorizationCodeAsync("code_xyz", state, CancellationToken.None);
            Assert.True(connected.Connected);
            Assert.Equal("Stefan Alpen", connected.AthleteName);
            Assert.Equal(272, connected.AthleteFtpW);
            Assert.Equal(75.5, connected.AthleteWeightKg);
            Assert.Equal("male", connected.AthleteSex);

            // 3. Force token expiration -> verify transparent refresh during sync
            var auth = db.GetStravaAuth();
            auth.ExpiresAtUnixSec = 1000;
            db.SaveStravaAuth(auth);

            var sync = await strava.SyncLastDaysAsync(180, 10, CancellationToken.None);
            Assert.Equal("completed", sync.Phase);
            Assert.Equal(2, tokenRefreshCount); // initial exchange + expired refresh
            Assert.Equal(2, sync.TotalActivitiesFound); // Run #9003 excluded!
            Assert.Equal(1, sync.SummariesSaved);       // #9001 imported, #9002 linked to local-9002!
            Assert.Equal(1, sync.StreamsFetched);

            var synced9001 = db.FindRideByExternalId("strava", "9001");
            Assert.NotNull(synced9001);
            Assert.True(synced9001!.HasStreams);
            Assert.Equal(60, synced9001.Samples.Count);

            var linkedLocal = db.GetRide("local-9002");
            Assert.NotNull(linkedLocal);
            Assert.Equal("9002", linkedLocal!.ExternalId);
            Assert.Equal("strava", linkedLocal.ExternalSource);

            // 4. Upload a brand-new local ride as .FIT to Strava
            var freshLocal = MakeRide("local-fresh", DateTimeOffset.UtcNow.AddMinutes(-20), 120, _ => 255, _ => 158, "Albula Pass");
            db.SaveRide(freshLocal);
            var (ok, actId, _) = await strava.UploadRideAsync("local-fresh", CancellationToken.None);
            Assert.True(ok);
            Assert.Equal("888001", actId);
            Assert.Equal(1, uploadPostCount);

            var updatedFresh = db.GetRide("local-fresh");
            Assert.Equal("888001", updatedFresh!.ExternalId);
        }
        finally
        {
            CleanupDb(db, dbPath);
        }
    }

    [Fact]
    public void AthleteProfile_PersistsSwissRiderStudioAppearanceInSqlite()
    {
        var db = CreateTempDb(out var dbPath);
        try
        {
            var profile = new AthleteProfile
            {
                WeightKg = 68.5,
                HeightCm = 174,
                BikeWeightKg = 7.4,
                FtpW = 285,
                Sex = "female",
                Appearance = new RiderAppearanceDto
                {
                    KitPreset = "graubunden_pine",
                    JerseyHex = "#0d6e42",
                    AccentHex = "#f5c518",
                    ShowSwissCross = false,
                    SkinToneHex = "#d6a488",
                    HairColorHex = "#6e4528",
                    HairStyle = "ponytail",
                    HelmetHex = "#f0f2f5",
                    EyewearTint = "gold",
                    BikeArchetype = "swiss_gravel",
                    BikePaintHex = "#0e7445",
                    WheelDepthMm = "32",
                    TireSidewall = "tan_wall",
                    WeatherKitMode = "auto",
                },
            };

            db.SaveAthleteProfile(profile);
            var reloaded = db.GetAthleteProfile();
            Assert.Equal("female", reloaded.Sex);
            Assert.NotNull(reloaded.Appearance);
            Assert.Equal("graubunden_pine", reloaded.Appearance!.KitPreset);
            Assert.Equal("#0d6e42", reloaded.Appearance.JerseyHex);
            Assert.Equal("gold", reloaded.Appearance.EyewearTint);
            Assert.Equal("swiss_gravel", reloaded.Appearance.BikeArchetype);
            Assert.Equal("32", reloaded.Appearance.WheelDepthMm);
            Assert.Equal("tan_wall", reloaded.Appearance.TireSidewall);
        }
        finally
        {
            CleanupDb(db, dbPath);
        }
    }

    private static HttpResponseMessage JsonResp(string json) => new(HttpStatusCode.OK)
    {
        Content = new StringContent(json, Encoding.UTF8, "application/json"),
    };

    private sealed class StubHttpMessageHandler(Func<HttpRequestMessage, HttpResponseMessage> responder) : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
            => Task.FromResult(responder(request));
    }
}
