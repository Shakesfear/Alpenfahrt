using System.Collections.Concurrent;
using System.Globalization;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text.Json;
using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Api.Services;

/// <summary>
/// Strava API v3 OAuth2 Integration:
/// - Secure local OAuth2 token storage & automatic transparent refresh
/// - Rate-limit-aware 2-stage 180-day cycling sync (instant summary PMC pass + incremental 1Hz watts/HR streams for PDC/CP)
/// - Zero-duplicate linking against locally recorded rides
/// - Direct binary `.FIT` upload to Strava `/api/v3/uploads` with activity link capture
/// </summary>
public sealed class StravaService
{
    private const string StravaAuthorizeEndpoint = "https://www.strava.com/oauth/authorize";
    private const string StravaTokenEndpoint = "https://www.strava.com/oauth/token";
    private const string StravaDeauthorizeEndpoint = "https://www.strava.com/oauth/deauthorize";
    private const string StravaApiBase = "https://www.strava.com/api/v3";

    private static readonly HashSet<string> CyclingSports = new(StringComparer.OrdinalIgnoreCase)
    {
        "Ride", "VirtualRide", "GravelRide", "MountainBikeRide", "EBikeRide", "EMountainBikeRide", "Handcycle", "Velomobile"
    };

    private readonly AppDatabase _db;
    private readonly HttpClient _http;
    private readonly ConcurrentDictionary<string, long> _pendingOAuthStates = new();
    private readonly SemaphoreSlim _tokenRefreshLock = new(1, 1);
    private readonly object _syncLock = new();
    private StravaSyncStateDto _syncState = new();

    public StravaService(AppDatabase db, HttpClient? httpClient = null)
    {
        _db = db;
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        if (!_http.DefaultRequestHeaders.UserAgent.Any())
        {
            _http.DefaultRequestHeaders.UserAgent.ParseAdd("AlpenRide/1.0 (+https://alpenride.local)");
        }
    }

    public StravaStatusDto GetStatus()
    {
        var auth = _db.GetStravaAuth();
        bool configured = !string.IsNullOrWhiteSpace(auth.ClientId) && !string.IsNullOrWhiteSpace(auth.ClientSecret);
        bool connected = configured && !string.IsNullOrWhiteSpace(auth.RefreshToken);
        return new StravaStatusDto
        {
            Configured = configured,
            Connected = connected,
            ClientId = auth.ClientId,
            HasClientSecret = !string.IsNullOrWhiteSpace(auth.ClientSecret),
            AthleteId = auth.AthleteId,
            AthleteName = auth.AthleteName,
            AthleteWeightKg = auth.AthleteWeightKg,
            AthleteFtpW = auth.AthleteFtpW,
            AthleteSex = auth.AthleteSex,
            AutoUpload = auth.AutoUpload,
            LastSyncAtUnixMs = auth.LastSyncAtUnixMs,
            SyncedRideCount = _db.CountStravaSyncedRides(),
            RateLimitShortUsage = auth.RateLimitShortUsage,
            RateLimitShortCap = auth.RateLimitShortCap,
            RateLimitDailyUsage = auth.RateLimitDailyUsage,
            RateLimitDailyCap = auth.RateLimitDailyCap,
        };
    }

    public StravaStatusDto SaveConfig(string? clientId, string? clientSecret, bool? autoUpload)
    {
        var auth = _db.GetStravaAuth();
        if (clientId != null) auth.ClientId = clientId.Trim();
        if (!string.IsNullOrWhiteSpace(clientSecret)) auth.ClientSecret = clientSecret.Trim();
        if (autoUpload.HasValue) auth.AutoUpload = autoUpload.Value;
        _db.SaveStravaAuth(auth);
        return GetStatus();
    }

    public string BuildAuthorizationUrl(string callbackUrl)
    {
        var auth = _db.GetStravaAuth();
        if (string.IsNullOrWhiteSpace(auth.ClientId) || string.IsNullOrWhiteSpace(auth.ClientSecret))
            throw new InvalidOperationException("Save your Strava Client ID and Client Secret first.");

        var stateBytes = RandomNumberGenerator.GetBytes(16);
        var state = Convert.ToHexString(stateBytes).ToLowerInvariant();
        _pendingOAuthStates[state] = DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 600;

        // Clean stale states
        var nowSec = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
        foreach (var kv in _pendingOAuthStates)
        {
            if (kv.Value < nowSec) _pendingOAuthStates.TryRemove(kv.Key, out _);
        }

        const string scope = "read,profile:read_all,activity:read_all,activity:write";
        return $"{StravaAuthorizeEndpoint}?client_id={Uri.EscapeDataString(auth.ClientId)}" +
               $"&response_type=code&redirect_uri={Uri.EscapeDataString(callbackUrl)}" +
               $"&approval_prompt=auto&scope={Uri.EscapeDataString(scope)}&state={state}";
    }

    public async Task<StravaStatusDto> ExchangeAuthorizationCodeAsync(string code, string? state, CancellationToken ct)
    {
        // Always require a valid server-issued OAuth CSRF state token
        if (string.IsNullOrWhiteSpace(state)
            || !_pendingOAuthStates.TryRemove(state, out var exp)
            || exp < DateTimeOffset.UtcNow.ToUnixTimeSeconds())
        {
            throw new InvalidOperationException("Invalid, missing, or expired Strava OAuth state token. Please try connecting again.");
        }

        var auth = _db.GetStravaAuth();
        if (string.IsNullOrWhiteSpace(auth.ClientId) || string.IsNullOrWhiteSpace(auth.ClientSecret))
            throw new InvalidOperationException("Strava Client ID / Secret are not configured.");

        using var form = new FormUrlEncodedContent(new Dictionary<string, string>
        {
            ["client_id"] = auth.ClientId,
            ["client_secret"] = auth.ClientSecret,
            ["code"] = code,
            ["grant_type"] = "authorization_code",
        });

        using var resp = await _http.PostAsync(StravaTokenEndpoint, form, ct);
        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            throw new InvalidOperationException($"Strava token exchange failed ({(int)resp.StatusCode}): {body}");

        using var doc = JsonDocument.Parse(body);
        var root = doc.RootElement;
        auth.AccessToken = root.GetProperty("access_token").GetString() ?? string.Empty;
        auth.RefreshToken = root.GetProperty("refresh_token").GetString() ?? string.Empty;
        auth.ExpiresAtUnixSec = root.TryGetProperty("expires_at", out var ea) ? ea.GetInt64() : DateTimeOffset.UtcNow.ToUnixTimeSeconds() + 21000;

        if (root.TryGetProperty("athlete", out var ath) && ath.ValueKind == JsonValueKind.Object)
        {
            ApplyAthleteJson(auth, ath);
        }
        _db.SaveStravaAuth(auth);

        // Fetch full authenticated athlete profile (/athlete returns FTP & weight with profile:read_all!)
        try
        {
            using var req = new HttpRequestMessage(HttpMethod.Get, $"{StravaApiBase}/athlete");
            req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
            using var athResp = await _http.SendAsync(req, ct);
            CaptureRateLimits(auth, athResp);
            if (athResp.IsSuccessStatusCode)
            {
                var athJson = await athResp.Content.ReadAsStringAsync(ct);
                using var athDoc = JsonDocument.Parse(athJson);
                ApplyAthleteJson(auth, athDoc.RootElement);
                _db.SaveStravaAuth(auth);
            }
        }
        catch
        {
            // Non-fatal: basic athlete info was already captured during token exchange
        }

        return GetStatus();
    }

    public async Task<StravaStatusDto> DisconnectAsync(CancellationToken ct)
    {
        var auth = _db.GetStravaAuth();
        if (!string.IsNullOrWhiteSpace(auth.AccessToken))
        {
            try
            {
                using var form = new FormUrlEncodedContent(new Dictionary<string, string>
                {
                    ["access_token"] = auth.AccessToken,
                });
                await _http.PostAsync(StravaDeauthorizeEndpoint, form, ct);
            }
            catch
            {
                // Best-effort remote deauth
            }
        }

        auth.AccessToken = string.Empty;
        auth.RefreshToken = string.Empty;
        auth.ExpiresAtUnixSec = 0;
        auth.AthleteId = null;
        auth.AthleteName = null;
        auth.AthleteWeightKg = null;
        auth.AthleteFtpW = null;
        auth.AthleteSex = null;
        _db.SaveStravaAuth(auth);
        return GetStatus();
    }

    public async Task<string> EnsureFreshAccessTokenAsync(CancellationToken ct)
    {
        await _tokenRefreshLock.WaitAsync(ct);
        try
        {
            var auth = _db.GetStravaAuth();
            if (string.IsNullOrWhiteSpace(auth.RefreshToken))
                throw new InvalidOperationException("Strava account is not connected.");

            long nowSec = DateTimeOffset.UtcNow.ToUnixTimeSeconds();
            if (!string.IsNullOrWhiteSpace(auth.AccessToken) && auth.ExpiresAtUnixSec > nowSec + 300)
            {
                return auth.AccessToken;
            }

            using var form = new FormUrlEncodedContent(new Dictionary<string, string>
            {
                ["client_id"] = auth.ClientId,
                ["client_secret"] = auth.ClientSecret,
                ["grant_type"] = "refresh_token",
                ["refresh_token"] = auth.RefreshToken,
            });

            using var resp = await _http.PostAsync(StravaTokenEndpoint, form, ct);
            var body = await resp.Content.ReadAsStringAsync(ct);
            if (!resp.IsSuccessStatusCode)
                throw new InvalidOperationException($"Strava token refresh failed ({(int)resp.StatusCode}): {body}");

            using var doc = JsonDocument.Parse(body);
            var root = doc.RootElement;
            auth.AccessToken = root.GetProperty("access_token").GetString() ?? string.Empty;
            if (root.TryGetProperty("refresh_token", out var rt) && !string.IsNullOrWhiteSpace(rt.GetString()))
                auth.RefreshToken = rt.GetString()!;
            auth.ExpiresAtUnixSec = root.TryGetProperty("expires_at", out var ea) ? ea.GetInt64() : nowSec + 21000;
            _db.SaveStravaAuth(auth);
            return auth.AccessToken;
        }
        finally
        {
            _tokenRefreshLock.Release();
        }
    }

    public StravaSyncStateDto GetSyncStatus()
    {
        lock (_syncLock)
        {
            return new StravaSyncStateDto
            {
                Running = _syncState.Running,
                Phase = _syncState.Phase,
                TotalActivitiesFound = _syncState.TotalActivitiesFound,
                SummariesSaved = _syncState.SummariesSaved,
                StreamsFetched = _syncState.StreamsFetched,
                StreamsSkippedCached = _syncState.StreamsSkippedCached,
                HitRateLimitGuard = _syncState.HitRateLimitGuard,
                Error = _syncState.Error,
                CompletedAtUnixMs = _syncState.CompletedAtUnixMs,
            };
        }
    }

    /// <summary>
    /// Synchronizes the last `days` (default 180) of Strava cycling activities into SQLite:
    /// Stage 1: Paginated summaries (instant full 6-month PMC).
    /// Stage 2: Incremental 1 Hz streams (watts/HR/cadence/altitude) up to 85% of Strava's 15-min rate limit.
    /// </summary>
    public async Task<StravaSyncStateDto> SyncLastDaysAsync(int days = 180, int maxStreamFetches = 45, CancellationToken ct = default)
    {
        lock (_syncLock)
        {
            if (_syncState.Running) return _syncState;
            _syncState = new StravaSyncStateDto { Running = true, Phase = "authenticating" };
        }

        try
        {
            var token = await EnsureFreshAccessTokenAsync(ct);
            var auth = _db.GetStravaAuth();
            var profile = _db.GetAthleteProfile();

            long afterUnixSec = DateTimeOffset.UtcNow.AddDays(-Math.Clamp(days, 7, 365)).ToUnixTimeSeconds();
            var candidatesForStreams = new List<(string RideId, string StravaId, long StartedAt)>();

            UpdateSync(s => s.Phase = "fetching_summaries");

            for (int page = 1; page <= 12; page++)
            {
                if (IsNearRateLimit(auth))
                {
                    UpdateSync(s => s.HitRateLimitGuard = true);
                    break;
                }

                var url = $"{StravaApiBase}/athlete/activities?after={afterUnixSec}&per_page=100&page={page}";
                using var req = new HttpRequestMessage(HttpMethod.Get, url);
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                using var resp = await _http.SendAsync(req, ct);
                CaptureRateLimits(auth, resp);

                if (!resp.IsSuccessStatusCode)
                {
                    var errBody = await resp.Content.ReadAsStringAsync(ct);
                    throw new InvalidOperationException($"Strava activities fetch failed ({(int)resp.StatusCode}): {errBody}");
                }

                var json = await resp.Content.ReadAsStringAsync(ct);
                using var doc = JsonDocument.Parse(json);
                if (doc.RootElement.ValueKind != JsonValueKind.Array) break;

                int pageCount = doc.RootElement.GetArrayLength();
                if (pageCount == 0) break;

                foreach (var act in doc.RootElement.EnumerateArray())
                {
                    var sport = GetStringProp(act, "sport_type") ?? GetStringProp(act, "type") ?? string.Empty;
                    if (!CyclingSports.Contains(sport)) continue;

                    var stravaId = act.GetProperty("id").GetInt64().ToString(CultureInfo.InvariantCulture);
                    UpdateSync(s => s.TotalActivitiesFound++);

                    var existing = _db.FindRideByExternalId("strava", stravaId);
                    var parsedRide = ParseStravaSummary(act, sport, stravaId);

                    if (existing != null)
                    {
                        if (!existing.HasStreams && parsedRide.DurationSec >= 180)
                        {
                            candidatesForStreams.Add((existing.Id, stravaId, existing.StartedAtUnixMs));
                        }
                        else
                        {
                            UpdateSync(s => s.StreamsSkippedCached++);
                        }
                        continue;
                    }

                    // Check overlap against locally recorded/imported ride so we link rather than duplicate!
                    var overlapId = _db.FindOverlappingRideId(parsedRide.StartedAtUnixMs, parsedRide.DurationSec, parsedRide.TotalDistanceM);
                    if (overlapId != null)
                    {
                        _db.UpdateRideExternalLink(overlapId, "strava", stravaId);
                        UpdateSync(s => s.StreamsSkippedCached++);
                        continue;
                    }

                    var (npW, ifVal, tss, src) = TrainingAnalyticsService.ComputeRideMetrics(parsedRide, profile);
                    parsedRide.NormalizedPowerW = npW;
                    parsedRide.IntensityFactor = ifVal;
                    parsedRide.Tss = tss;
                    parsedRide.TssSource = src;
                    _db.SaveRide(parsedRide);

                    UpdateSync(s => s.SummariesSaved++);
                    if (parsedRide.DurationSec >= 180)
                    {
                        candidatesForStreams.Add((parsedRide.Id, stravaId, parsedRide.StartedAtUnixMs));
                    }
                }

                if (pageCount < 100) break;
            }

            // Stage 2: Fetch 1 Hz power/HR/cadence streams for most recent uncached rides
            UpdateSync(s => s.Phase = "fetching_streams");
            candidatesForStreams.Sort((a, b) => b.StartedAt.CompareTo(a.StartedAt));

            int fetchedStreams = 0;
            foreach (var cand in candidatesForStreams)
            {
                if (fetchedStreams >= maxStreamFetches || IsNearRateLimit(auth))
                {
                    if (IsNearRateLimit(auth)) UpdateSync(s => s.HitRateLimitGuard = true);
                    break;
                }

                var ride = _db.GetRide(cand.RideId);
                if (ride == null || ride.HasStreams) continue;

                var streamUrl = $"{StravaApiBase}/activities/{cand.StravaId}/streams?keys=time,watts,heartrate,cadence,altitude,distance,velocity_smooth&key_by_type=true";
                using var sReq = new HttpRequestMessage(HttpMethod.Get, streamUrl);
                sReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
                using var sResp = await _http.SendAsync(sReq, ct);
                CaptureRateLimits(auth, sResp);

                if (sResp.IsSuccessStatusCode)
                {
                    var sJson = await sResp.Content.ReadAsStringAsync(ct);
                    var samples = ParseStravaStreamsJson(sJson);
                    if (samples.Count >= 10)
                    {
                        ride.Samples = samples;
                        ride.HasStreams = true;
                        var (npW, ifVal, tss, src) = TrainingAnalyticsService.ComputeRideMetrics(ride, profile);
                        ride.NormalizedPowerW = npW;
                        ride.IntensityFactor = ifVal;
                        ride.Tss = tss;
                        ride.TssSource = src;
                        _db.SaveRide(ride);
                    }
                    else
                    {
                        ride.HasStreams = true; // mark checked so we don't refetch empty streams
                        _db.SaveRide(ride);
                    }
                    fetchedStreams++;
                    UpdateSync(s => s.StreamsFetched++);
                }
                else if ((int)sResp.StatusCode == 429)
                {
                    UpdateSync(s => s.HitRateLimitGuard = true);
                    break;
                }
                else if ((int)sResp.StatusCode == 404)
                {
                    ride.HasStreams = true;
                    _db.SaveRide(ride);
                }
            }

            // Persist sync metadata & rate limits onto the latest DB record so concurrent token refresh/disconnect is not clobbered
            var latestAuth = _db.GetStravaAuth();
            latestAuth.RateLimitShortUsage = auth.RateLimitShortUsage;
            latestAuth.RateLimitShortCap = auth.RateLimitShortCap;
            latestAuth.RateLimitDailyUsage = auth.RateLimitDailyUsage;
            latestAuth.RateLimitDailyCap = auth.RateLimitDailyCap;
            latestAuth.LastSyncAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            _db.SaveStravaAuth(latestAuth);

            UpdateSync(s =>
            {
                s.Running = false;
                s.Phase = "completed";
                s.CompletedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            });
            return GetSyncStatus();
        }
        catch (Exception ex)
        {
            UpdateSync(s =>
            {
                s.Running = false;
                s.Phase = "error";
                s.Error = ex.Message;
            });
            return GetSyncStatus();
        }
    }

    public async Task<(bool Ok, string? StravaActivityId, string Message)> UploadRideAsync(string rideId, CancellationToken ct)
    {
        var ride = _db.GetRide(rideId);
        if (ride == null) return (false, null, "Ride not found.");

        if (!string.IsNullOrWhiteSpace(ride.ExternalId) && ride.ExternalSource == "strava")
        {
            return (true, ride.ExternalId, $"Already uploaded to Strava (Activity #{ride.ExternalId}).");
        }

        var token = await EnsureFreshAccessTokenAsync(ct);
        var auth = _db.GetStravaAuth();
        var fitBytes = ActivityExporter.ExportFit(ride);

        string title = string.IsNullOrWhiteSpace(ride.WorkoutName)
            ? $"AlpenRide — {ride.RouteName}"
            : $"AlpenRide — {ride.WorkoutName} ({ride.RouteName})";
        string desc = $"Recorded in AlpenRide Swiss Indoor Simulator · {(ride.TotalDistanceM / 1000.0):F1} km · +{ride.TotalAscentM:F0} m · Avg {ride.AvgPowerW:F0} W" +
                      (ride.NormalizedPowerW.HasValue ? $" · NP {ride.NormalizedPowerW:F0} W" : "") +
                      (ride.Tss.HasValue ? $" · TSS {ride.Tss:F0}" : "");

        using var mp = new MultipartFormDataContent();
        var fileContent = new ByteArrayContent(fitBytes);
        fileContent.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
        mp.Add(fileContent, "file", $"alpenride_{ride.Id}.fit");
        mp.Add(new StringContent("fit"), "data_type");
        mp.Add(new StringContent(title), "name");
        mp.Add(new StringContent(desc), "description");
        mp.Add(new StringContent("VirtualRide"), "sport_type");
        mp.Add(new StringContent(ride.Id), "external_id");

        using var req = new HttpRequestMessage(HttpMethod.Post, $"{StravaApiBase}/uploads") { Content = mp };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
        using var resp = await _http.SendAsync(req, ct);
        CaptureRateLimits(auth, resp);
        _db.SaveStravaAuth(auth);

        var body = await resp.Content.ReadAsStringAsync(ct);
        if (!resp.IsSuccessStatusCode)
            return (false, null, $"Strava upload rejected ({(int)resp.StatusCode}): {body}");

        using var doc = JsonDocument.Parse(body);
        long uploadId = doc.RootElement.TryGetProperty("id", out var idEl) ? idEl.GetInt64() : 0;
        string? activityId = doc.RootElement.TryGetProperty("activity_id", out var actEl) && actEl.ValueKind == JsonValueKind.Number
            ? actEl.GetInt64().ToString(CultureInfo.InvariantCulture)
            : null;

        // Brief poll (up to 4s) for Strava async FIT processing to yield the live activity_id
        for (int attempt = 0; attempt < 4 && string.IsNullOrEmpty(activityId) && uploadId > 0; attempt++)
        {
            await Task.Delay(1000, ct);
            using var pReq = new HttpRequestMessage(HttpMethod.Get, $"{StravaApiBase}/uploads/{uploadId}");
            pReq.Headers.Authorization = new AuthenticationHeaderValue("Bearer", token);
            using var pResp = await _http.SendAsync(pReq, ct);
            if (!pResp.IsSuccessStatusCode) break;
            var pBody = await pResp.Content.ReadAsStringAsync(ct);
            using var pDoc = JsonDocument.Parse(pBody);
            if (pDoc.RootElement.TryGetProperty("error", out var errEl) && errEl.ValueKind == JsonValueKind.String && !string.IsNullOrEmpty(errEl.GetString()))
            {
                return (false, null, $"Strava processing error: {errEl.GetString()}");
            }
            if (pDoc.RootElement.TryGetProperty("activity_id", out var pa) && pa.ValueKind == JsonValueKind.Number)
            {
                activityId = pa.GetInt64().ToString(CultureInfo.InvariantCulture);
                break;
            }
        }

        if (!string.IsNullOrEmpty(activityId))
        {
            _db.UpdateRideExternalLink(ride.Id, "strava", activityId);
            return (true, activityId, $"Uploaded to Strava (Activity #{activityId}).");
        }

        return (true, null, "Uploaded .FIT to Strava (processing in background).");
    }

    public static RideSession ParseStravaSummary(JsonElement act, string sport, string stravaId)
    {
        var name = GetStringProp(act, "name") ?? $"Strava {sport}";
        var startStr = GetStringProp(act, "start_date") ?? DateTimeOffset.UtcNow.ToString("O");
        long startedAt = DateTimeOffset.TryParse(startStr, CultureInfo.InvariantCulture, DateTimeStyles.AdjustToUniversal, out var dt)
            ? dt.ToUnixTimeMilliseconds()
            : DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        double movingSec = GetDoubleProp(act, "moving_time");
        double elapsedSec = GetDoubleProp(act, "elapsed_time");
        double durSec = movingSec > 0 ? movingSec : Math.Max(1, elapsedSec);
        double distM = GetDoubleProp(act, "distance");
        double ascentM = GetDoubleProp(act, "total_elevation_gain");
        bool deviceWatts = act.TryGetProperty("device_watts", out var dw) && dw.ValueKind == JsonValueKind.True;
        double avgW = GetDoubleProp(act, "average_watts");
        double npW = GetDoubleProp(act, "weighted_average_watts");
        double maxW = GetDoubleProp(act, "max_watts");
        double avgHr = GetDoubleProp(act, "average_heartrate");
        double maxHr = GetDoubleProp(act, "max_heartrate");
        double avgCad = GetDoubleProp(act, "average_cadence");
        double avgSpdMs = GetDoubleProp(act, "average_speed");

        return new RideSession
        {
            Id = $"strava-{stravaId}",
            RouteId = "strava",
            RouteName = name,
            StartedAtUnixMs = startedAt,
            DurationSec = durSec,
            TotalDistanceM = distM,
            TotalAscentM = ascentM,
            // Only treat estimated watts as power if real device_watts or weighted_average_watts is present
            AvgPowerW = (deviceWatts || npW > 0) ? avgW : 0,
            MaxPowerW = (deviceWatts || npW > 0) ? maxW : 0,
            NormalizedPowerW = npW > 10 ? npW : null,
            AvgSpeedKmh = Math.Round(avgSpdMs > 0 ? avgSpdMs * 3.6 : (durSec > 0 ? (distM / durSec) * 3.6 : 0), 2),
            AvgHeartRateBpm = avgHr > 25 ? avgHr : null,
            MaxHeartRateBpm = maxHr > 25 ? maxHr : null,
            AvgCadenceRpm = avgCad,
            SportType = sport,
            ExternalSource = "strava",
            ExternalId = stravaId,
            HasStreams = false,
            Samples = new List<RideSample>(),
        };
    }

    public static List<RideSample> ParseStravaStreamsJson(string json)
    {
        using var doc = JsonDocument.Parse(json);
        var root = doc.RootElement;
        if (root.ValueKind != JsonValueKind.Object) return new List<RideSample>();

        double[] timeArr = ReadStreamData(root, "time");
        double[] wattsArr = ReadStreamData(root, "watts");
        double[] hrArr = ReadStreamData(root, "heartrate");
        double[] cadArr = ReadStreamData(root, "cadence");
        double[] altArr = ReadStreamData(root, "altitude");
        double[] distArr = ReadStreamData(root, "distance");
        double[] spdArr = ReadStreamData(root, "velocity_smooth");

        int n = Math.Max(timeArr.Length, Math.Max(wattsArr.Length, hrArr.Length));
        if (n == 0) return new List<RideSample>();

        var samples = new List<RideSample>(Math.Min(n, 7200));
        double lastSec = -10;
        for (int i = 0; i < n; i++)
        {
            double sec = i < timeArr.Length ? timeArr[i] : i;
            if (n > 7200 && sec - lastSec < 0.95) continue;
            lastSec = sec;

            double? hr = (i < hrArr.Length && hrArr[i] > 25) ? hrArr[i] : null;
            samples.Add(new RideSample
            {
                ElapsedSec = sec,
                PowerW = i < wattsArr.Length ? Math.Max(0, wattsArr[i]) : 0,
                HeartRateBpm = hr,
                CadenceRpm = i < cadArr.Length ? Math.Max(0, cadArr[i]) : 0,
                ElevationM = i < altArr.Length ? altArr[i] : 0,
                DistanceM = i < distArr.Length ? Math.Max(0, distArr[i]) : 0,
                SpeedMs = i < spdArr.Length ? Math.Max(0, spdArr[i]) : 0,
            });
        }
        return samples;
    }

    private static double[] ReadStreamData(JsonElement root, string key)
    {
        if (!root.TryGetProperty(key, out var obj) || obj.ValueKind != JsonValueKind.Object) return Array.Empty<double>();
        if (!obj.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Array) return Array.Empty<double>();
        var arr = new double[data.GetArrayLength()];
        int i = 0;
        foreach (var item in data.EnumerateArray())
        {
            arr[i++] = item.ValueKind == JsonValueKind.Number ? item.GetDouble() : 0;
        }
        return arr;
    }

    private static void ApplyAthleteJson(StravaAuthRecord auth, JsonElement ath)
    {
        if (ath.TryGetProperty("id", out var idEl) && idEl.ValueKind == JsonValueKind.Number)
            auth.AthleteId = idEl.GetInt64();
        var fn = GetStringProp(ath, "firstname") ?? string.Empty;
        var ln = GetStringProp(ath, "lastname") ?? string.Empty;
        var full = $"{fn} {ln}".Trim();
        if (!string.IsNullOrWhiteSpace(full)) auth.AthleteName = full;
        double w = GetDoubleProp(ath, "weight");
        if (w is >= 35 and <= 160) auth.AthleteWeightKg = Math.Round(w, 1);
        double ftp = GetDoubleProp(ath, "ftp");
        if (ftp is >= 80 and <= 550) auth.AthleteFtpW = Math.Round(ftp);
        var sex = GetStringProp(ath, "sex");
        if (!string.IsNullOrWhiteSpace(sex))
            auth.AthleteSex = sex.Equals("F", StringComparison.OrdinalIgnoreCase) ? "female" : "male";
    }

    private static void CaptureRateLimits(StravaAuthRecord auth, HttpResponseMessage resp)
    {
        if (resp.Headers.TryGetValues("X-RateLimit-Usage", out var usages))
        {
            var parts = (usages.FirstOrDefault() ?? string.Empty).Split(',');
            if (parts.Length >= 2)
            {
                if (int.TryParse(parts[0], out var s)) auth.RateLimitShortUsage = s;
                if (int.TryParse(parts[1], out var d)) auth.RateLimitDailyUsage = d;
            }
        }
        if (resp.Headers.TryGetValues("X-RateLimit-Limit", out var limits))
        {
            var parts = (limits.FirstOrDefault() ?? string.Empty).Split(',');
            if (parts.Length >= 2)
            {
                if (int.TryParse(parts[0], out var s)) auth.RateLimitShortCap = Math.Max(1, s);
                if (int.TryParse(parts[1], out var d)) auth.RateLimitDailyCap = Math.Max(1, d);
            }
        }
    }

    private static bool IsNearRateLimit(StravaAuthRecord auth) =>
        auth.RateLimitShortUsage >= (int)(auth.RateLimitShortCap * 0.85) ||
        auth.RateLimitDailyUsage >= (int)(auth.RateLimitDailyCap * 0.90);

    private void UpdateSync(Action<StravaSyncStateDto> mutate)
    {
        lock (_syncLock) mutate(_syncState);
    }

    private static string? GetStringProp(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.String ? p.GetString() : null;

    private static double GetDoubleProp(JsonElement el, string name) =>
        el.TryGetProperty(name, out var p) && p.ValueKind == JsonValueKind.Number ? p.GetDouble() : 0.0;
}
