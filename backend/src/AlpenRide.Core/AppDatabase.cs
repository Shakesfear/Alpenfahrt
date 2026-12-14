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

    public AppDatabase(string dbPath = ":memory:")
    {
        if (dbPath != ":memory:")
        {
            var dir = Path.GetDirectoryName(Path.GetFullPath(dbPath));
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        }

        var connStr = dbPath == ":memory:"
            ? "Data Source=:memory:"
            : $"Data Source={dbPath};Cache=Shared";

        _conn = new SqliteConnection(connStr);
        _conn.Open();

        using var pragma = _conn.CreateCommand();
        pragma.CommandText = dbPath == ":memory:"
            ? "PRAGMA synchronous = NORMAL;"
            : "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;";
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
              payload_json TEXT NOT NULL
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
            """;
        cmd.ExecuteNonQuery();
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

    public string? GetExpiringJson(string table, string keyCol, string key)
    {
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
            if (now > exp) return null;
            return json;
        }
    }

    public void PutExpiringJson(string table, string keyCol, string key, string json, long ttlMs)
    {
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
            if (now > reader.GetInt64(2)) return null;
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
                INSERT INTO rides (id, route_id, route_name, started_at, duration_sec, total_distance_m, total_ascent_m, avg_power_w, avg_speed_kmh, avg_hr_bpm, sample_count, payload_json)
                VALUES ($id, $rid, $rname, $start, $dur, $dist, $asc, $pwr, $spd, $hr, $cnt, $json)
                ON CONFLICT(id) DO UPDATE SET
                  duration_sec = excluded.duration_sec,
                  total_distance_m = excluded.total_distance_m,
                  total_ascent_m = excluded.total_ascent_m,
                  avg_power_w = excluded.avg_power_w,
                  avg_speed_kmh = excluded.avg_speed_kmh,
                  avg_hr_bpm = excluded.avg_hr_bpm,
                  sample_count = excluded.sample_count,
                  payload_json = excluded.payload_json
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

    public List<RideSummary> ListRides()
    {
        var list = new List<RideSummary>();
        lock (_sync)
        {
            using var cmd = _conn.CreateCommand();
            cmd.CommandText = """
                SELECT id, route_id, route_name, started_at, duration_sec, total_distance_m, total_ascent_m, avg_power_w, avg_speed_kmh, avg_hr_bpm, sample_count
                FROM rides
                ORDER BY started_at DESC
                LIMIT 50
                """;
            using var r = cmd.ExecuteReader();
            while (r.Read())
            {
                list.Add(new RideSummary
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
                });
            }
        }
        return list;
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
