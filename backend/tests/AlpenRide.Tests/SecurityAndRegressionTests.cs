using System.Net;
using System.Net.Http.Json;
using System.Text;
using AlpenRide.Api.Services;
using AlpenRide.Core;
using AlpenRide.Terrain;
using AlpenRide.Vector;
using Microsoft.Data.Sqlite;
using Xunit;

namespace AlpenRide.Tests;

[Collection("AlpenRideApi")]
public sealed class SecurityAndRegressionTests
{
    private readonly IsolatedAlpenRideFactory _factory;

    public SecurityAndRegressionTests(IsolatedAlpenRideFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public void ResamplePowerToOneHz_DownsamplesTwoHzRecordingWithoutDoublingDuration()
    {
        // 3600 samples across 1800 seconds (2 Hz recording) must yield ~1801 1 Hz points, NOT 3600!
        var samples = new List<RideSample>(3600);
        for (int i = 0; i < 3600; i++)
        {
            samples.Add(new RideSample
            {
                ElapsedSec = i * 0.5,
                PowerW = 240,
            });
        }

        var grid = TrainingAnalyticsService.ResamplePowerToOneHz(samples);
        Assert.InRange(grid.Length, 1799, 1802);
        Assert.All(grid, w => Assert.Equal(240, w));
    }

    [Fact]
    public void QuantizedMeshDecoder_RejectsMalformedAndOverflowingBuffers()
    {
        // Valid 88-byte header + absurd vertexCount causing multiplication overflow if unchecked
        var buf = new byte[120];
        BitConverter.GetBytes(0x40000000u).CopyTo(buf, 88);
        Assert.Throws<InvalidDataException>(() => QuantizedMeshDecoder.Parse(buf));

        // Truncated buffer after 1 vertex before index count
        var tiny = new byte[88 + 4 + 6];
        BitConverter.GetBytes(1u).CopyTo(tiny, 88);
        Assert.Throws<InvalidDataException>(() => QuantizedMeshDecoder.Parse(tiny));
    }

    [Fact]
    public void MvtDecoder_HandlesOversizedVarintLengthSafely()
    {
        // field 3, wire type 2 (tag = 0x1A), huge varint length (0xFFFFFFFF)
        var raw = new byte[] { 0x1A, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F };
        var layers = MvtDecoder.Decode(raw);
        Assert.Empty(layers);
    }

    [Fact]
    public void AppDatabase_EncryptsStravaSecretsAtRest_AndReadsLegacyPlaintext()
    {
        var tempDir = Path.Combine(Path.GetTempPath(), $"alpenride_sec_{Guid.NewGuid():N}");
        Directory.CreateDirectory(tempDir);
        var dbPath = Path.Combine(tempDir, "sec.sqlite");
        try
        {
            using (var db = new AppDatabase(dbPath))
            {
                db.SaveStravaAuth(new StravaAuthRecord
                {
                    ClientId = "12345",
                    ClientSecret = "super-secret-value",
                    AccessToken = "tok-access-xyz",
                    RefreshToken = "tok-refresh-abc",
                });
            }

            // Raw SQLite cell must be encrypted (not plaintext)
            using (var rawConn = new SqliteConnection($"Data Source={dbPath};"))
            {
                rawConn.Open();
                using var cmd = rawConn.CreateCommand();
                cmd.CommandText = "SELECT payload_json FROM strava_auth WHERE id = 1";
                var stored = (string?)cmd.ExecuteScalar();
                Assert.NotNull(stored);
                Assert.StartsWith("aesgcm:v1:", stored);
                Assert.DoesNotContain("super-secret-value", stored);
                Assert.DoesNotContain("tok-access-xyz", stored);

                // Simulate legacy plaintext row upgrade compatibility
                cmd.CommandText = "UPDATE strava_auth SET payload_json = '{\"clientId\":\"99\",\"clientSecret\":\"legacy-sec\"}' WHERE id = 1";
                cmd.ExecuteNonQuery();
            }

            using (var db2 = new AppDatabase(dbPath))
            {
                var loaded = db2.GetStravaAuth();
                Assert.Equal("99", loaded.ClientId);
                Assert.Equal("legacy-sec", loaded.ClientSecret);
            }
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            if (Directory.Exists(tempDir))
            {
                try { Directory.Delete(tempDir, true); } catch { }
            }
        }
    }

    [Fact]
    public void AppDatabase_ValidateCacheTable_RejectsSqlInjectionNames()
    {
        using var db = new AppDatabase(":memory:");
        Assert.Throws<ArgumentException>(() => db.GetExpiringJson("rides; DROP TABLE rides;--", "grid_key", "k"));
        Assert.Throws<ArgumentException>(() => db.PutExpiringJson("weather_cache", "bad_col", "k", "{}", 1000));
    }

    [Fact]
    public async Task StravaService_RejectsMissingOrWhitespaceOAuthState()
    {
        using var db = new AppDatabase(":memory:");
        db.SaveStravaAuth(new StravaAuthRecord { ClientId = "123", ClientSecret = "sec" });
        var svc = new StravaService(db);

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.ExchangeAuthorizationCodeAsync("code-123", null, CancellationToken.None));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.ExchangeAuthorizationCodeAsync("code-123", "   ", CancellationToken.None));
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            svc.ExchangeAuthorizationCodeAsync("code-123", "forged-state", CancellationToken.None));
    }

    [Fact]
    public async Task ApiEndpoints_EnforceInputValidationAndOriginAllowlist()
    {
        using var client = _factory.CreateClient();

        // Weather coordinate validation
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/weather?lat=120&lon=8")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/weather?lat=46&lon=250")).StatusCode);

        // Landcover tile bounds validation
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/landcover/25/0/0.png")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/landcover/2/4/0.png")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/landcover/2/-1/0.png")).StatusCode);

        // Route import stationSpacingM validation
        var badImport = await client.PostAsJsonAsync("/api/routes/import", new
        {
            gpxXml = "<gpx><trk><trkseg><trkpt lat=\"46.5\" lon=\"8.5\"><ele>1200</ele></trkpt></trkseg></trk></gpx>",
            stationSpacingM = 0,
        });
        Assert.Equal(HttpStatusCode.BadRequest, badImport.StatusCode);

        // Strava OAuth external origin rejection
        var badOrigin = await client.GetAsync("/api/strava/auth-url?origin=https://evil.example");
        Assert.Equal(HttpStatusCode.BadRequest, badOrigin.StatusCode);

        // Cross-origin mutation guard
        using var csrfReq = new HttpRequestMessage(HttpMethod.Delete, "/api/rides/nonexistent");
        csrfReq.Headers.Add("Origin", "https://evil.example");
        var csrfResp = await client.SendAsync(csrfReq);
        Assert.Equal(HttpStatusCode.Forbidden, csrfResp.StatusCode);

        // Chunked oversized /api/ble/debug rejected with 413
        var bigJson = "{\"pad\":\"" + new string('x', 20_000) + "\"}";
        using var bigContent = new StringContent(bigJson, Encoding.UTF8, "application/json");
        var bleResp = await client.PostAsync("/api/ble/debug", bigContent);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, bleResp.StatusCode);
    }

    [Fact]
    public void TrainingPlanService_LowCtlAthleteWithHighTargetHoursRespectsRampCap()
    {
        var svc = new TrainingPlanService();
        var profile = new AthleteProfile { FtpW = 240, WeightKg = 75, Age = 35, Sex = "male" };
        var analytics = new TrainingAnalyticsReport { CurrentCtl = 15, CurrentAtl = 15, CurrentTsb = 0 };
        var plan = svc.GeneratePlan(new TrainingPlanRequest
        {
            Goal = "gran_fondo",
            HoursPerWeek = 14,
            Weeks = 8,
            TrainingDaysPerWeek = 5,
            Methodology = "polarized",
        }, analytics, profile);

        Assert.NotEmpty(plan.Weeks);
        // Week 1 should NOT jump straight to ~11h+ (old 78% clamp) for a CTL=15 athlete
        Assert.True(plan.Weeks[1].PlannedHours < 10.5, $"Expected ramp-capped hours < 10.5, got {plan.Weeks[1].PlannedHours}");
    }
}
