using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace AlpenRide.Core;

/// <summary>
/// Thread-safe SQLite repository 100% compatible with the existing `cycling-cache.sqlite`
/// database schema, extended with raw swisstopo Quantized Mesh tile caching (`terrain_tile_cache`).
/// </summary>
public sealed class AppDatabase : IDisposable
{
    private readonly SqliteConnection _conn;
    private readonly object _sync = new();
    private readonly byte[] _secretKey;

    public AppDatabase(string dbPath = ":memory:")
    {
        if (dbPath != ":memory:")
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(dbPath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        }
        _secretKey = LoadOrCreateSecretKey(dbPath);

        var connStr = dbPath == ":memory:"
            ? "Data Source=:memory:"
            : $"Data Source={dbPath};";

        _conn = new SqliteConnection(connStr);
        _conn.Open();

        using var pragma = _conn.CreateCommand();
        pragma.CommandText = dbPath == ":memory:"
            ? "PRAGMA synchronous = NORMAL;"
            : "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;";
        pragma.ExecuteNonQuery();

        InitSchema();
    }

    private void InitSchema()
    {
        using var cmd = _conn.CreateCommand();
        cmd.CommandText = """
            CREATE TABLE IF NOT EXISTS elevation_cache (
              cell_key TEXT PRIMARY KEY,
              elevation_m REAL NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS overpass_cache (
              corridor_key TEXT PRIMARY KEY,
              payload_json TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS weather_cache (
              grid_key TEXT PRIMARY KEY,
              payload_json TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS buildings_cache (
              route_key TEXT PRIMARY KEY,
              payload_json TEXT NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS map_tiles_cache (
              tile_key TEXT PRIMARY KEY,
              content_type TEXT NOT NULL,
              data BLOB NOT NULL,
              expires_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS terrain_tile_cache (
              tile_key TEXT PRIMARY KEY,
              data BLOB NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS mvt_tile_cache (
              tile_key TEXT PRIMARY KEY,
              data BLOB NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS tile_dem_cache (
              tile_key TEXT PRIMARY KEY,
              data BLOB NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS rides (
              id TEXT PRIMARY KEY,
              route_id TEXT NOT NULL,
              route_name TEXT NOT NULL,
              started_at INTEGER NOT NULL,
              duration_sec REAL NOT NULL,
              total_distance_m REAL NOT NULL,
              total_ascent_m REAL NOT NULL,
              avg_power_w REAL NOT NULL,
              avg_speed_kmh REAL NOT NULL,
              avg_hr_bpm REAL,
              sample_count INTEGER NOT NULL,
              payload_json TEXT NOT NULL,
              external_source TEXT NOT NULL DEFAULT 'local',
              external_id TEXT,
              np_w REAL,
              tss REAL,
              workout_name TEXT
            );

            CREATE TABLE IF NOT EXISTS routes (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              region TEXT,
              is_bundled INTEGER NOT NULL DEFAULT 0,
              total_distance_m REAL NOT NULL,
              total_ascent_m REAL NOT NULL,
              max_elevation_m REAL NOT NULL,
              payload_json TEXT NOT NULL,
              created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS athlete_profile (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              payload_json TEXT NOT NULL,
              updated_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workouts (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              category TEXT NOT NULL,
              duration_sec REAL NOT NULL,
              estimated_tss REAL NOT NULL,
              source TEXT NOT NULL DEFAULT 'custom',
              payload_json TEXT NOT NULL,
              created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS training_plans (
              id TEXT PRIMARY KEY,
              title TEXT NOT NULL,
              goal TEXT NOT NULL,
              is_active INTEGER NOT NULL DEFAULT 1,
              payload_json TEXT NOT NULL,
              created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS strava_auth (
              id INTEGER PRIMARY KEY CHECK (id = 1),
              payload_json TEXT NOT NULL,
              updated_at INTEGER NOT NULL
            );
            """;
        cmd.ExecuteNonQuery();

        // Safe additive column migrations for pre-existing cycling-cache.sqlite databases
        TryEnsureColumn("rides", "external_source", "TEXT NOT NULL DEFAULT 'local'");
        TryEnsureColumn("rides", "external_id", "TEXT");
        TryEnsureColumn("rides", "np_w", "REAL");
        TryEnsureColumn("rides", "tss", "REAL");
        TryEnsureColumn("rides", "workout_name", "TEXT");

        using var idxCmd = _conn.CreateCommand();
        idxCmd.CommandText = """
            CREATE INDEX IF NOT EXISTS idx_rides_started_at ON rides(started_at DESC);
            CREATE INDEX IF NOT EXISTS idx_rides_external ON rides(external_source, external_id);
            """;
        idxCmd.ExecuteNonQuery();
    }

    private void TryEnsureColumn(string table, string column, string definition)
    {
        try
        {
            using var check = _conn.CreateCommand();
            check.CommandText = $"PRAGMA table_info({table});";
            using var reader = check.ExecuteReader();
            while (reader.Read())
            {
                if (string.Equals(reader.GetString(1), column, StringComparison.OrdinalIgnoreCase))
                    return;
            }
            using var alter = _conn.CreateCommand();
            alter.CommandText = $"ALTER TABLE {table} ADD COLUMN {column} {definition};";
            alter.ExecuteNonQuery();
        }
        catch
        {
            // Column already exists
        }
    }

    public Dictionary<string, double> GetElevations(IReadOnlyList<string> keys)
    {
        var result = new Dictionary<string, double>(keys.Count);
        if (keys.Count == 0) return result;
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT elevation_m FROM elevation_cache WHERE cell_key = $k";
            var param = cmd.Parameters.Add("$k", SqliteType.Text);
            foreach (var k in keys)
            {
                param.Value = k;
                var val = cmd.ExecuteScalar();
                if (val is double d) result[k] = d;
                else if (val is long l) result[k] = l;
            }
        }
        return result;
    }

    public void PutElevations(IReadOnlyList<(string Key, double ElevationM)> entries)
    {
        if (entries.Count == 0) return;
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_sync)
        {
            using var tx = _conn.BeginTransaction();
            using var cmd = _conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT INTO elevation_cache (cell_key, elevation_m, updated_at)
                VALUES ($k, $e, $t)
                ON CONFLICT(cell_key) DO UPDATE SET elevation_m = excluded.elevation_m, updated_at = excluded.updated_at
                """;
            var pK = cmd.Parameters.Add("$k", SqliteType.Text);
            var pE = cmd.Parameters.Add("$e", SqliteType.Real);
            var pT = cmd.Parameters.Add("$t", SqliteType.Integer);
            pT.Value = now;
            foreach (var (k, e) in entries)
            {
                pK.Value = k;
                pE.Value = e;
                cmd.ExecuteNonQuery();
            }
            tx.Commit();
        }
    }

    private static readonly HashSet<string> AllowedCacheTables = new(StringComparer.Ordinal)
    {
        "overpass_cache", "weather_cache", "buildings_cache",
    };

    private static readonly HashSet<string> AllowedCacheKeyCols = new(StringComparer.Ordinal)
    {
        "corridor_key", "grid_key", "bbox_key",
    };

    private static void ValidateCacheTable(string table, string keyCol)
    {
        if (!AllowedCacheTables.Contains(table) || !AllowedCacheKeyCols.Contains(keyCol))
            throw new ArgumentException($"Unsupported cache target: {table}.{keyCol}");
    }

    public int PruneExpiredCache()
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        int removed = 0;
        lock (_sync)
        {
            foreach (var tbl in new[] { "overpass_cache", "weather_cache", "buildings_cache", "map_tiles_cache" })
            {
                using var cmd = _conn.CreateCommand();
                cmd.CommandText = $"DELETE FROM {tbl} WHERE expires_at < $now";
                cmd.Parameters.AddWithValue("$now", now);
                removed += cmd.ExecuteNonQuery();
            }
        }
        return removed;
    }

    public string? GetExpiringJson(string table, string keyCol, string key)
    {
        ValidateCacheTable(table, keyCol);
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = $"SELECT payload_json, expires_at FROM {table} WHERE {keyCol} = $k";
            cmd.Parameters.AddWithValue("$k", key);
            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) return null;
            var json = reader.GetString(0);
            var exp = reader.GetInt64(1);
            reader.Close();
            if (now > exp)
            {
                using var del = _conn.CreateCommand();
                del.CommandText = $"DELETE FROM {table} WHERE {keyCol} = $k";
                del.Parameters.AddWithValue("$k", key);
                del.ExecuteNonQuery();
                return null;
            }
            return json;
        }
    }

    public void PutExpiringJson(string table, string keyCol, string key, string json, long ttlMs)
    {
        ValidateCacheTable(table, keyCol);
        var exp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + ttlMs;
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = $"""
                INSERT INTO {table} ({keyCol}, payload_json, expires_at)
                VALUES ($k, $j, $e)
                ON CONFLICT({keyCol}) DO UPDATE SET payload_json = excluded.payload_json, expires_at = excluded.expires_at
                """;
            cmd.Parameters.AddWithValue("$k", key);
            cmd.Parameters.AddWithValue("$j", json);
            cmd.Parameters.AddWithValue("$e", exp);
            cmd.ExecuteNonQuery();
        }
    }

    public (string ContentType, byte[] Data)? GetMapTile(string tileKey)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT content_type, data, expires_at FROM map_tiles_cache WHERE tile_key = $k";
            cmd.Parameters.AddWithValue("$k", tileKey);
            using var reader = cmd.ExecuteReader();
            if (!reader.Read()) return null;
            if (now > reader.GetInt64(2))
            {
                reader.Close();
                using var del = _conn.CreateCommand();
                del.CommandText = "DELETE FROM map_tiles_cache WHERE tile_key = $k";
                del.Parameters.AddWithValue("$k", tileKey);
                del.ExecuteNonQuery();
                return null;
            }
            var ct = reader.GetString(0);
            var bytes = (byte[])reader.GetValue(1);
            return (ct, bytes);
        }
    }

    public void PutMapTile(string tileKey, string contentType, byte[] data, long ttlMs)
    {
        var exp = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + ttlMs;
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO map_tiles_cache (tile_key, content_type, data, expires_at)
                VALUES ($k, $ct, $d, $e)
                ON CONFLICT(tile_key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data, expires_at = excluded.expires_at
                """;
            cmd.Parameters.AddWithValue("$k", tileKey);
            cmd.Parameters.AddWithValue("$ct", contentType);
            cmd.Parameters.AddWithValue("$d", data);
            cmd.Parameters.AddWithValue("$e", exp);
            cmd.ExecuteNonQuery();
        }
    }

    public byte[]? GetTerrainTile(string tileKey)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT data FROM terrain_tile_cache WHERE tile_key = $k";
            cmd.Parameters.AddWithValue("$k", tileKey);
            var val = cmd.ExecuteScalar();
            return val as byte[];
        }
    }

    public void PutTerrainTile(string tileKey, byte[] data)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO terrain_tile_cache (tile_key, data, updated_at)
                VALUES ($k, $d, $t)
                ON CONFLICT(tile_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
                """;
            cmd.Parameters.AddWithValue("$k", tileKey);
            cmd.Parameters.AddWithValue("$d", data);
            cmd.Parameters.AddWithValue("$t", now);
            cmd.ExecuteNonQuery();
        }
    }

    public byte[]? GetMvtTile(string tileKey)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT data FROM mvt_tile_cache WHERE tile_key = $k";
            cmd.Parameters.AddWithValue("$k", tileKey);
            return cmd.ExecuteScalar() as byte[];
        }
    }

    public void PutMvtTile(string tileKey, byte[] data)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO mvt_tile_cache (tile_key, data, updated_at)
                VALUES ($k, $d, $t)
                ON CONFLICT(tile_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
                """;
            cmd.Parameters.AddWithValue("$k", tileKey);
            cmd.Parameters.AddWithValue("$d", data);
            cmd.Parameters.AddWithValue("$t", now);
            cmd.ExecuteNonQuery();
        }
    }

    public void SaveRide(RideSession ride)
    {
        var json = JsonSerializer.Serialize(ride, AlpenJson.Options);
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO rides (id, route_id, route_name, started_at, duration_sec, total_distance_m, total_ascent_m, avg_power_w, avg_speed_kmh, avg_hr_bpm, sample_count, payload_json, external_source, external_id, np_w, tss, workout_name)
                VALUES ($id, $rid, $rname, $start, $dur, $dist, $asc, $pwr, $spd, $hr, $cnt, $json, $esrc, $eid, $np, $tss, $wname)
                ON CONFLICT(id) DO UPDATE SET
                  route_name = excluded.route_name,
                  duration_sec = excluded.duration_sec,
                  total_distance_m = excluded.total_distance_m,
                  total_ascent_m = excluded.total_ascent_m,
                  avg_power_w = excluded.avg_power_w,
                  avg_speed_kmh = excluded.avg_speed_kmh,
                  avg_hr_bpm = excluded.avg_hr_bpm,
                  sample_count = excluded.sample_count,
                  payload_json = excluded.payload_json,
                  external_source = excluded.external_source,
                  external_id = COALESCE(excluded.external_id, rides.external_id),
                  np_w = excluded.np_w,
                  tss = excluded.tss,
                  workout_name = COALESCE(excluded.workout_name, rides.workout_name)
                """;
            cmd.Parameters.AddWithValue("$id", ride.Id);
            cmd.Parameters.AddWithValue("$rid", ride.RouteId);
            cmd.Parameters.AddWithValue("$rname", ride.RouteName);
            cmd.Parameters.AddWithValue("$start", ride.StartedAtUnixMs);
            cmd.Parameters.AddWithValue("$dur", ride.DurationSec);
            cmd.Parameters.AddWithValue("$dist", ride.TotalDistanceM);
            cmd.Parameters.AddWithValue("$asc", ride.TotalAscentM);
            cmd.Parameters.AddWithValue("$pwr", ride.AvgPowerW);
            cmd.Parameters.AddWithValue("$spd", ride.AvgSpeedKmh);
            cmd.Parameters.AddWithValue("$hr", (object?)ride.AvgHeartRateBpm ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$cnt", ride.Samples.Count);
            cmd.Parameters.AddWithValue("$json", json);
            cmd.Parameters.AddWithValue("$esrc", string.IsNullOrWhiteSpace(ride.ExternalSource) ? "local" : ride.ExternalSource);
            cmd.Parameters.AddWithValue("$eid", (object?)ride.ExternalId ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$np", (object?)ride.NormalizedPowerW ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$tss", (object?)ride.Tss ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$wname", (object?)ride.WorkoutName ?? DBNull.Value);
            cmd.ExecuteNonQuery();
        }
    }

    public RideSession? GetRide(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM rides WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            var raw = cmd.ExecuteScalar() as string;
            if (string.IsNullOrEmpty(raw)) return null;
            return JsonSerializer.Deserialize<RideSession>(raw, AlpenJson.Options);
        }
    }

    public RideSession? FindRideByExternalId(string source, string externalId)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM rides WHERE external_source = $s AND external_id = $e LIMIT 1";
            cmd.Parameters.AddWithValue("$s", source);
            cmd.Parameters.AddWithValue("$e", externalId);
            var raw = cmd.ExecuteScalar() as string;
            if (string.IsNullOrEmpty(raw)) return null;
            return JsonSerializer.Deserialize<RideSession>(raw, AlpenJson.Options);
        }
    }

    public static bool AreRidesDuplicate(
        long startAMs,
        double durASec,
        double distAM,
        long startBMs,
        double durBSec,
        double distBM)
    {
        double startDiffSec = Math.Abs(startAMs - startBMs) / 1000.0;
        double safeDurA = Math.Max(1.0, durASec);
        double safeDurB = Math.Max(1.0, durBSec);
        double minDur = Math.Min(safeDurA, safeDurB);
        double maxDur = Math.Max(safeDurA, safeDurB);

        // 1. Direct start-time + duration proximity (covers GPX/TCX/FIT/Strava clock drift & auto-pause differences)
        if (startDiffSec <= 300.0)
        {
            bool durClose = minDur <= 15.0 || Math.Abs(safeDurA - safeDurB) <= Math.Max(90.0, maxDur * 0.25);
            bool distCompatible = distAM < 1000 || distBM < 1000 ||
                                  Math.Abs(distAM - distBM) <= Math.Max(1500.0, Math.Max(distAM, distBM) * 0.35);
            if (durClose && distCompatible)
            {
                return true;
            }
        }

        // 2. High wall-clock interval overlap (>= 70% of shorter ride overlaps simultaneously -> dual-recorded ride!)
        if (minDur >= 60.0)
        {
            double endAMs = startAMs + safeDurA * 1000.0;
            double endBMs = startBMs + safeDurB * 1000.0;
            double overlapMs = Math.Min(endAMs, endBMs) - Math.Max(startAMs, startBMs);
            if (overlapMs > 0 && (overlapMs / 1000.0) / minDur >= 0.70)
            {
                return true;
            }
        }

        return false;
    }

    public static int ComputeTelemetryRichnessScore(RideSession ride)
    {
        int score = 0;
        bool hasPower = ride.AvgPowerW > 10 || ride.NormalizedPowerW is > 10 || ride.Samples.Any(s => s.PowerW > 10);
        bool hasHr = ride.AvgHeartRateBpm is > 25 || ride.Samples.Any(s => s.HeartRateBpm is > 25);
        bool hasCad = ride.AvgCadenceRpm > 10 || ride.Samples.Any(s => s.CadenceRpm > 10);
        if (hasPower) score += 40;
        if (ride.HasStreams && ride.Samples.Count >= 10) score += 30;
        if (hasHr) score += 20;
        if (hasCad) score += 5;
        score += Math.Min(15, ride.Samples.Count / 600);
        if (ride.ExternalSource == "local") score += 2;
        return score;
    }

    public string? FindOverlappingRideId(long startedAtUnixMs, double durationSec, double totalDistanceM = 0)
    {
        long endMs = startedAtUnixMs + (long)(Math.Max(60.0, durationSec) * 1000.0);
        long windowStart = startedAtUnixMs - 360_000L; // -6 min buffer
        long windowEnd = endMs + 360_000L;             // +6 min buffer

        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, started_at, duration_sec, total_distance_m FROM rides
                WHERE started_at <= $winEnd
                  AND (started_at + CAST(duration_sec * 1000 AS INTEGER)) >= $winStart
                ORDER BY ABS(started_at - $start) ASC
                LIMIT 25
                """;
            cmd.Parameters.AddWithValue("$start", startedAtUnixMs);
            cmd.Parameters.AddWithValue("$winStart", windowStart);
            cmd.Parameters.AddWithValue("$winEnd", windowEnd);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var id = r.GetString(0);
                var existingStart = r.GetInt64(1);
                var existingDur = r.GetDouble(2);
                var existingDist = r.GetDouble(3);
                if (AreRidesDuplicate(existingStart, existingDur, existingDist, startedAtUnixMs, durationSec, totalDistanceM))
                {
                    return id;
                }
            }
            return null;
        }
    }

    /// <summary>
    /// When an incoming duplicate ride contains richer telemetry than the existing DB row
    /// (e.g. a `.fit.gz` with 1 Hz power &amp; HR streams replacing a summary-only Strava sync),
    /// upgrades the existing row in-place while preserving its Id and external links.
    /// Returns true if upgraded, false if skipped as an equivalent/less-detailed duplicate.
    /// </summary>
    public bool MergeDuplicateRideIfRicher(string existingId, RideSession incoming)
    {
        var existing = GetRide(existingId);
        if (existing == null) return false;

        int existingScore = ComputeTelemetryRichnessScore(existing);
        int incomingScore = ComputeTelemetryRichnessScore(incoming);

        if (incomingScore <= existingScore)
        {
            // Even when skipping, preserve an external Strava link if the existing row lacked one
            if (string.IsNullOrEmpty(existing.ExternalId) && !string.IsNullOrEmpty(incoming.ExternalId))
            {
                existing.ExternalSource = incoming.ExternalSource;
                existing.ExternalId = incoming.ExternalId;
                SaveRide(existing);
            }
            return false;
        }

        // Preserve canonical identity, title, workout/plan links, and external Strava IDs
        incoming.Id = existing.Id;
        if (!string.IsNullOrWhiteSpace(existing.RouteName) && existing.RouteName != "Imported Ride")
            incoming.RouteName = existing.RouteName;
        if (string.IsNullOrWhiteSpace(incoming.WorkoutName))
            incoming.WorkoutName = existing.WorkoutName;
        if (string.IsNullOrWhiteSpace(incoming.PlanSessionId))
            incoming.PlanSessionId = existing.PlanSessionId;
        if (!string.IsNullOrWhiteSpace(existing.ExternalId))
        {
            incoming.ExternalSource = existing.ExternalSource;
            incoming.ExternalId = existing.ExternalId;
        }
        SaveRide(incoming);
        return true;
    }

    /// <summary>
    /// Scans all rides in SQLite, detects duplicate/dual-recorded rides via temporal &amp; distance matching,
    /// keeps the richest telemetry record (preserving Strava/workout links), and deletes redundant copies.
    /// </summary>
    public (int RemovedCount, int RemainingCount) DeduplicateAllRides()
    {
        var all = ListRideSessionsSince(0);
        if (all.Count <= 1) return (0, all.Count);

        var kept = new List<RideSession>(all.Count);
        var toDelete = new List<string>();
        var toUpdate = new List<RideSession>();

        foreach (var candidate in all)
        {
            RideSession? match = null;
            for (int i = kept.Count - 1; i >= 0; i--)
            {
                var k = kept[i];
                // Sorted chronologically: stop scanning once > 12h earlier
                if (candidate.StartedAtUnixMs - k.StartedAtUnixMs > 12 * 3600 * 1000L &&
                    candidate.StartedAtUnixMs > k.StartedAtUnixMs + (long)(k.DurationSec * 1000.0) + 600_000L)
                {
                    break;
                }
                if (AreRidesDuplicate(k.StartedAtUnixMs, k.DurationSec, k.TotalDistanceM,
                                      candidate.StartedAtUnixMs, candidate.DurationSec, candidate.TotalDistanceM))
                {
                    match = k;
                    break;
                }
            }

            if (match == null)
            {
                kept.Add(candidate);
                continue;
            }

            int matchScore = ComputeTelemetryRichnessScore(match);
            int candScore = ComputeTelemetryRichnessScore(candidate);
            if (candScore > matchScore)
            {
                // Keep candidate's richer telemetry, preserve match's links/title if missing
                if (string.IsNullOrWhiteSpace(candidate.ExternalId) && !string.IsNullOrWhiteSpace(match.ExternalId))
                {
                    candidate.ExternalSource = match.ExternalSource;
                    candidate.ExternalId = match.ExternalId;
                }
                if (string.IsNullOrWhiteSpace(candidate.WorkoutName)) candidate.WorkoutName = match.WorkoutName;
                if (string.IsNullOrWhiteSpace(candidate.PlanSessionId)) candidate.PlanSessionId = match.PlanSessionId;
                toDelete.Add(match.Id);
                toUpdate.Add(candidate);
                kept.Remove(match);
                kept.Add(candidate);
            }
            else
            {
                if (string.IsNullOrWhiteSpace(match.ExternalId) && !string.IsNullOrWhiteSpace(candidate.ExternalId))
                {
                    match.ExternalSource = candidate.ExternalSource;
                    match.ExternalId = candidate.ExternalId;
                    toUpdate.Add(match);
                }
                toDelete.Add(candidate.Id);
            }
        }

        foreach (var u in toUpdate) SaveRide(u);
        foreach (var id in toDelete) DeleteRide(id);
        return (toDelete.Count, kept.Count);
    }

    public void UpdateRideExternalLink(string rideId, string externalSource, string externalId)
    {
        var existing = GetRide(rideId);
        if (existing == null) return;
        existing.ExternalSource = externalSource;
        existing.ExternalId = externalId;
        SaveRide(existing);
    }

    public List<RideSummary> ListRides(int limit = 100)
    {
        var list = new List<RideSummary>();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, route_id, route_name, started_at, duration_sec, total_distance_m, total_ascent_m,
                       avg_power_w, avg_speed_kmh, avg_hr_bpm, sample_count, external_source, external_id, np_w, tss, workout_name
                FROM rides
                ORDER BY started_at DESC
                LIMIT $lim
                """;
            cmd.Parameters.AddWithValue("$lim", Math.Clamp(limit, 1, 2000));
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(ReadRideSummary(r));
            }
        }
        return list;
    }

    public List<RideSession> ListRideSessionsSince(long sinceUnixMs)
    {
        var list = new List<RideSession>();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT payload_json FROM rides
                WHERE started_at >= $since
                ORDER BY started_at ASC
                """;
            cmd.Parameters.AddWithValue("$since", sinceUnixMs);
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var raw = r.GetString(0);
                var session = JsonSerializer.Deserialize<RideSession>(raw, AlpenJson.Options);
                if (session != null) list.Add(session);
            }
        }
        return list;
    }

    public int CountStravaSyncedRides()
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT COUNT(*) FROM rides WHERE external_source = 'strava' OR (external_id IS NOT NULL AND external_id <> '')";
            return Convert.ToInt32(cmd.ExecuteScalar());
        }
    }

    private static RideSummary ReadRideSummary(SqliteDataReader r) => new()
    {
        Id = r.GetString(0),
        RouteId = r.GetString(1),
        RouteName = r.GetString(2),
        StartedAtUnixMs = r.GetInt64(3),
        DurationSec = r.GetDouble(4),
        TotalDistanceM = r.GetDouble(5),
        TotalAscentM = r.GetDouble(6),
        AvgPowerW = r.GetDouble(7),
        AvgSpeedKmh = r.GetDouble(8),
        AvgHeartRateBpm = r.IsDBNull(9) ? null : r.GetDouble(9),
        SampleCount = r.GetInt32(10),
        ExternalSource = r.IsDBNull(11) ? "local" : r.GetString(11),
        ExternalId = r.IsDBNull(12) ? null : r.GetString(12),
        NormalizedPowerW = r.IsDBNull(13) ? null : r.GetDouble(13),
        Tss = r.IsDBNull(14) ? null : r.GetDouble(14),
        WorkoutName = r.IsDBNull(15) ? null : r.GetString(15),
    };

    // === Athlete Profile Persistence ===
    public AthleteProfile GetAthleteProfile()
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM athlete_profile WHERE id = 1";
            var raw = cmd.ExecuteScalar() as string;
            if (!string.IsNullOrEmpty(raw))
            {
                var parsed = JsonSerializer.Deserialize<AthleteProfile>(raw, AlpenJson.Options);
                if (parsed != null) return parsed;
            }
            return new AthleteProfile();
        }
    }

    public AthleteProfile SaveAthleteProfile(AthleteProfile profile)
    {
        profile.WeightKg = Math.Round(Math.Clamp(profile.WeightKg, 35, 160), 1);
        profile.HeightCm = Math.Round(Math.Clamp(profile.HeightCm, 135, 220));
        profile.BikeWeightKg = Math.Round(Math.Clamp(profile.BikeWeightKg, 5.5, 22), 1);
        profile.FtpW = Math.Round(Math.Clamp(profile.FtpW, 80, 550));
        profile.Age = Math.Clamp(profile.Age, 14, 90);
        profile.RestingHrBpm = Math.Clamp(profile.RestingHrBpm, 34, 100);
        profile.Sex = profile.Sex?.ToLowerInvariant() is "female" or "other" ? profile.Sex.ToLowerInvariant() : "male";
        profile.UpdatedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();

        var json = JsonSerializer.Serialize(profile, AlpenJson.Options);
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO athlete_profile (id, payload_json, updated_at)
                VALUES (1, $j, $t)
                ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
                """;
            cmd.Parameters.AddWithValue("$j", json);
            cmd.Parameters.AddWithValue("$t", profile.UpdatedAtUnixMs);
            cmd.ExecuteNonQuery();
        }
        return profile;
    }

    // === Workouts Library Persistence ===
    public void SaveWorkout(StoredWorkout workout)
    {
        if (workout.CreatedAtUnixMs <= 0)
            workout.CreatedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var json = JsonSerializer.Serialize(workout, AlpenJson.Options);
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO workouts (id, name, category, duration_sec, estimated_tss, source, payload_json, created_at)
                VALUES ($id, $n, $cat, $dur, $tss, $src, $j, $ts)
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name,
                  category = excluded.category,
                  duration_sec = excluded.duration_sec,
                  estimated_tss = excluded.estimated_tss,
                  payload_json = excluded.payload_json
                """;
            cmd.Parameters.AddWithValue("$id", workout.Id);
            cmd.Parameters.AddWithValue("$n", workout.Name);
            cmd.Parameters.AddWithValue("$cat", workout.Category);
            cmd.Parameters.AddWithValue("$dur", workout.DurationSec);
            cmd.Parameters.AddWithValue("$tss", workout.EstimatedTss);
            cmd.Parameters.AddWithValue("$src", workout.Source);
            cmd.Parameters.AddWithValue("$j", json);
            cmd.Parameters.AddWithValue("$ts", workout.CreatedAtUnixMs);
            cmd.ExecuteNonQuery();
        }
    }

    public List<StoredWorkout> ListWorkouts()
    {
        var list = new List<StoredWorkout>();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM workouts ORDER BY created_at DESC LIMIT 200";
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                var w = JsonSerializer.Deserialize<StoredWorkout>(r.GetString(0), AlpenJson.Options);
                if (w != null) list.Add(w);
            }
        }
        return list;
    }

    public StoredWorkout? GetWorkout(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM workouts WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            var raw = cmd.ExecuteScalar() as string;
            return string.IsNullOrEmpty(raw) ? null : JsonSerializer.Deserialize<StoredWorkout>(raw, AlpenJson.Options);
        }
    }

    public bool DeleteWorkout(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "DELETE FROM workouts WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            return cmd.ExecuteNonQuery() > 0;
        }
    }

    // === Training Plan Persistence ===
    public void SaveTrainingPlan(TrainingPlan plan, bool setActive = true)
    {
        if (plan.CreatedAtUnixMs <= 0)
            plan.CreatedAtUnixMs = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var json = JsonSerializer.Serialize(plan, AlpenJson.Options);
        lock (_sync)
        {
            using var tx = _conn.BeginTransaction();
            if (setActive)
            {
                using var clear = _conn.CreateCommand();
                clear.Transaction = tx;
                clear.CommandText = "UPDATE training_plans SET is_active = 0";
                clear.ExecuteNonQuery();
            }
            using var cmd = _conn.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = """
                INSERT INTO training_plans (id, title, goal, is_active, payload_json, created_at)
                VALUES ($id, $t, $g, $act, $j, $ts)
                ON CONFLICT(id) DO UPDATE SET
                  title = excluded.title,
                  goal = excluded.goal,
                  is_active = excluded.is_active,
                  payload_json = excluded.payload_json
                """;
            cmd.Parameters.AddWithValue("$id", plan.Id);
            cmd.Parameters.AddWithValue("$t", plan.Title);
            cmd.Parameters.AddWithValue("$g", plan.Goal);
            cmd.Parameters.AddWithValue("$act", setActive ? 1 : 0);
            cmd.Parameters.AddWithValue("$j", json);
            cmd.Parameters.AddWithValue("$ts", plan.CreatedAtUnixMs);
            cmd.ExecuteNonQuery();
            tx.Commit();
        }
    }

    public TrainingPlan? GetActiveTrainingPlan()
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM training_plans WHERE is_active = 1 ORDER BY created_at DESC LIMIT 1";
            var raw = cmd.ExecuteScalar() as string;
            return string.IsNullOrEmpty(raw) ? null : JsonSerializer.Deserialize<TrainingPlan>(raw, AlpenJson.Options);
        }
    }

    public bool MarkPlanSessionCompleted(string sessionId, bool completed, string? rideId = null)
    {
        var plan = GetActiveTrainingPlan();
        if (plan == null) return false;
        bool updated = false;
        foreach (var wk in plan.Weeks)
        {
            foreach (var sess in wk.Sessions)
            {
                if (string.Equals(sess.Id, sessionId, StringComparison.Ordinal))
                {
                    sess.Completed = completed;
                    if (!string.IsNullOrEmpty(rideId)) sess.CompletedRideId = rideId;
                    updated = true;
                }
            }
        }
        if (updated) SaveTrainingPlan(plan, setActive: true);
        return updated;
    }

    // === Strava OAuth2 & Sync State Persistence (AES-256-GCM secret encryption at rest) ===
    private const string EncryptedPrefix = "aesgcm:v1:";

    private static byte[] LoadOrCreateSecretKey(string dbPath)
    {
        var envKey = Environment.GetEnvironmentVariable("ALPENRIDE_SECRET_KEY");
        if (!string.IsNullOrWhiteSpace(envKey))
        {
            return SHA256.HashData(Encoding.UTF8.GetBytes(envKey));
        }
        if (dbPath == ":memory:")
        {
            return RandomNumberGenerator.GetBytes(32);
        }
        var keyDir = Path.GetDirectoryName(Path.GetFullPath(dbPath)) ?? Directory.GetCurrentDirectory();
        var keyPath = Path.Combine(keyDir, ".alpenride-secrets.key");
        if (File.Exists(keyPath))
        {
            try
            {
                var existing = Convert.FromBase64String(File.ReadAllText(keyPath).Trim());
                if (existing.Length == 32) return existing;
            }
            catch
            {
                // Regenerate below if corrupted
            }
        }
        var key = RandomNumberGenerator.GetBytes(32);
        File.WriteAllText(keyPath, Convert.ToBase64String(key));
        return key;
    }

    private string EncryptSecretPayload(string plaintext)
    {
        var nonce = RandomNumberGenerator.GetBytes(12);
        var ptBytes = Encoding.UTF8.GetBytes(plaintext);
        var ctBytes = new byte[ptBytes.Length];
        var tag = new byte[16];
        using var aes = new AesGcm(_secretKey, 16);
        aes.Encrypt(nonce, ptBytes, ctBytes, tag);
        var packed = new byte[12 + 16 + ctBytes.Length];
        Buffer.BlockCopy(nonce, 0, packed, 0, 12);
        Buffer.BlockCopy(tag, 0, packed, 12, 16);
        Buffer.BlockCopy(ctBytes, 0, packed, 28, ctBytes.Length);
        return EncryptedPrefix + Convert.ToBase64String(packed);
    }

    private string DecryptSecretPayload(string stored)
    {
        if (!stored.StartsWith(EncryptedPrefix, StringComparison.Ordinal))
        {
            return stored; // Legacy plaintext row backward compatibility
        }
        var packed = Convert.FromBase64String(stored.Substring(EncryptedPrefix.Length));
        if (packed.Length < 28) throw new CryptographicException("Invalid encrypted secret payload.");
        var nonce = packed.AsSpan(0, 12);
        var tag = packed.AsSpan(12, 16);
        var ct = packed.AsSpan(28);
        var pt = new byte[ct.Length];
        using var aes = new AesGcm(_secretKey, 16);
        aes.Decrypt(nonce, ct, tag, pt);
        return Encoding.UTF8.GetString(pt);
    }

    public StravaAuthRecord GetStravaAuth()
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM strava_auth WHERE id = 1";
            var raw = cmd.ExecuteScalar() as string;
            if (!string.IsNullOrEmpty(raw))
            {
                try
                {
                    var json = DecryptSecretPayload(raw);
                    var parsed = JsonSerializer.Deserialize<StravaAuthRecord>(json, AlpenJson.Options);
                    if (parsed != null)
                    {
                        if (string.IsNullOrWhiteSpace(parsed.ClientId))
                            parsed.ClientId = Environment.GetEnvironmentVariable("STRAVA_CLIENT_ID") ?? string.Empty;
                        if (string.IsNullOrWhiteSpace(parsed.ClientSecret))
                            parsed.ClientSecret = Environment.GetEnvironmentVariable("STRAVA_CLIENT_SECRET") ?? string.Empty;
                        return parsed;
                    }
                }
                catch
                {
                    // Treat undecryptable row as unconfigured instead of crashing startup
                }
            }
            return new StravaAuthRecord
            {
                ClientId = Environment.GetEnvironmentVariable("STRAVA_CLIENT_ID") ?? string.Empty,
                ClientSecret = Environment.GetEnvironmentVariable("STRAVA_CLIENT_SECRET") ?? string.Empty,
            };
        }
    }

    public void SaveStravaAuth(StravaAuthRecord auth)
    {
        var json = JsonSerializer.Serialize(auth, AlpenJson.Options);
        var encrypted = EncryptSecretPayload(json);
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO strava_auth (id, payload_json, updated_at)
                VALUES (1, $j, $t)
                ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at
                """;
            cmd.Parameters.AddWithValue("$j", encrypted);
            cmd.Parameters.AddWithValue("$t", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            cmd.ExecuteNonQuery();
        }
    }

    public bool DeleteRide(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "DELETE FROM rides WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            return cmd.ExecuteNonQuery() > 0;
        }
    }

    public void SaveRoute(RoutePackage route, bool isBundled)
    {
        var now = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
        var json = JsonSerializer.Serialize(route, AlpenJson.Options);
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO routes (id, name, region, is_bundled, total_distance_m, total_ascent_m, max_elevation_m, payload_json, created_at)
                VALUES ($id, $name, $region, $bundled, $dist, $asc, $maxe, $json, $ts)
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name,
                  region = excluded.region,
                  is_bundled = excluded.is_bundled,
                  total_distance_m = excluded.total_distance_m,
                  total_ascent_m = excluded.total_ascent_m,
                  max_elevation_m = excluded.max_elevation_m,
                  payload_json = excluded.payload_json
                """;
            cmd.Parameters.AddWithValue("$id", route.Id);
            cmd.Parameters.AddWithValue("$name", route.Name);
            cmd.Parameters.AddWithValue("$region", (object?)route.Region ?? DBNull.Value);
            cmd.Parameters.AddWithValue("$bundled", isBundled ? 1 : 0);
            cmd.Parameters.AddWithValue("$dist", route.TotalDistanceM);
            cmd.Parameters.AddWithValue("$asc", route.TotalAscentM);
            cmd.Parameters.AddWithValue("$maxe", route.MaxElevationM);
            cmd.Parameters.AddWithValue("$json", json);
            cmd.Parameters.AddWithValue("$ts", now);
            cmd.ExecuteNonQuery();
        }
    }

    public RoutePackage? GetRoute(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT payload_json FROM routes WHERE id = $id";
            cmd.Parameters.AddWithValue("$id", id);
            var raw = cmd.ExecuteScalar() as string;
            if (string.IsNullOrEmpty(raw)) return null;
            return JsonSerializer.Deserialize<RoutePackage>(raw, AlpenJson.Options);
        }
    }

    public List<RouteSummary> ListRoutes()
    {
        var list = new List<RouteSummary>();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, name, region, is_bundled, total_distance_m, total_ascent_m, max_elevation_m, created_at
                FROM routes
                ORDER BY is_bundled DESC, created_at DESC
                """;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new RouteSummary
                {
                    Id = r.GetString(0),
                    Name = r.GetString(1),
                    Region = r.IsDBNull(2) ? null : r.GetString(2),
                    IsBundled = r.GetInt32(3) != 0,
                    TotalDistanceM = r.GetDouble(4),
                    TotalAscentM = r.GetDouble(5),
                    MaxElevationM = r.GetDouble(6),
                    CreatedAt = r.GetInt64(7),
                });
            }
        }
        return list;
    }

    public bool DeleteRoute(string id)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "DELETE FROM routes WHERE id = $id AND is_bundled = 0";
            cmd.Parameters.AddWithValue("$id", id);
            return cmd.ExecuteNonQuery() > 0;
        }
    }

    public byte[]? GetTileDem(string key)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = "SELECT data FROM tile_dem_cache WHERE tile_key = $k";
            cmd.Parameters.AddWithValue("$k", key);
            return cmd.ExecuteScalar() as byte[];
        }
    }

    public void PutTileDem(string key, byte[] data)
    {
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                INSERT INTO tile_dem_cache (tile_key, data, updated_at)
                VALUES ($k, $d, $t)
                ON CONFLICT(tile_key) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at
                """;
            cmd.Parameters.AddWithValue("$k", key);
            cmd.Parameters.AddWithValue("$d", data);
            cmd.Parameters.AddWithValue("$t", DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
            cmd.ExecuteNonQuery();
        }
    }

    public CacheStats GetCacheStats()
    {
        lock (_sync)
        {
            int Count(string table)
            {
                using var c = _conn.CreateCommand();
                c.CommandText = $"SELECT COUNT(*) FROM {table}";
                return Convert.ToInt32(c.ExecuteScalar());
            }
            return new CacheStats
            {
                ElevationCells = Count("elevation_cache"),
                OverpassCorridors = Count("overpass_cache"),
                WeatherCells = Count("weather_cache"),
                Routes = Count("routes"),
                TerrainTiles = Count("terrain_tile_cache"),
            };
        }
    }

    public void Dispose()
    {
        _conn.Dispose();
    }
}
