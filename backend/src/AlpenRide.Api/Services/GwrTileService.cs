using System.Globalization;
using Microsoft.Data.Sqlite;

namespace AlpenRide.Api.Services;

public sealed record GwrTileResult(
    byte[] RgbaBytes,
    int Size,
    double MinLat,
    double MaxLat,
    double MinLon,
    double MaxLon,
    int BuildingCount
);

/// <summary>
/// Serves fast, spatially-indexed nationwide Swiss BFS GWR (OPEN-BY) building attribute tiles
/// from data/gwr-ch-index.sqlite (completely separate from cycling-cache.sqlite).
///
/// Output format: raw RGBA8 buffer (row 0 = MaxLat north -> row Size-1 = MinLat south):
///   R: archetype (0=none, 1=historic, 2=modern apt/comm, 3=barn, 5=modern single-family, 6=utility/shed, 7=church)
///   G: storeys (gastw, 0..12)
///   B: construction era byte (0=unknown, 1..255 mapped 1880..2026)
///   A: dusk/night lighting factor (16=dark, 155-165=residential, 245=multi-family/commercial)
/// </summary>
public sealed class GwrTileService
{
    private readonly string _indexPath;
    private readonly string? _connString;

    public GwrTileService(string dataDir)
    {
        _indexPath = Environment.GetEnvironmentVariable("GWR_INDEX_PATH")
            ?? Path.Combine(dataDir, "gwr-ch-index.sqlite");
        if (File.Exists(_indexPath))
        {
            _connString = new SqliteConnectionStringBuilder
            {
                DataSource = _indexPath,
                Mode = SqliteOpenMode.ReadOnly,
                Cache = SqliteCacheMode.Shared,
            }.ToString();
        }
    }

    public bool IsAvailable => _connString is not null && File.Exists(_indexPath);
    public string IndexPath => _indexPath;

    public GwrTileResult? BuildTile(double centerLat, double centerLon, double halfM = 1280.0, int size = 1024)
    {
        if (!IsAvailable || _connString is null) return null;
        if (!double.IsFinite(centerLat) || !double.IsFinite(centerLon)) return null;
        if (centerLat < 45.7 || centerLat > 47.9 || centerLon < 5.8 || centerLon > 10.6) return null;

        halfM = Math.Clamp(halfM, 250.0, 4000.0);
        size = Math.Clamp(size, 256, 2048);

        var (ce, cn) = Wgs84ToLv95(centerLat, centerLon);
        double e0 = ce - halfM;
        double e1 = ce + halfM;
        double n0 = cn - halfM;
        double n1 = cn + halfM;

        var (minLat, minLon) = Lv95ToWgs84(e0, n0);
        var (maxLat, maxLon) = Lv95ToWgs84(e1, n1);

        int cellX0 = (int)Math.Floor((e0 - 35.0) / 1000.0);
        int cellX1 = (int)Math.Floor((e1 + 35.0) / 1000.0);
        int cellY0 = (int)Math.Floor((n0 - 35.0) / 1000.0);
        int cellY1 = (int)Math.Floor((n1 + 35.0) / 1000.0);

        byte[] rgba = new byte[size * size * 4];
        float[] bestNormDist = new float[size * size];
        Array.Fill(bestNormDist, float.PositiveInfinity);

        double spanE = e1 - e0;
        double spanN = n1 - n0;
        double pxPerMX = size / spanE;
        double pxPerMY = size / spanN;

        int count = 0;
        using var conn = new SqliteConnection(_connString);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = """
            SELECT gkode, gkodn, area_m2, arch, floors, era_byte, night_lit
            FROM gwr_buildings
            WHERE cell_x BETWEEN $x0 AND $x1
              AND cell_y BETWEEN $y0 AND $y1
            """;
        cmd.Parameters.AddWithValue("$x0", cellX0);
        cmd.Parameters.AddWithValue("$x1", cellX1);
        cmd.Parameters.AddWithValue("$y0", cellY0);
        cmd.Parameters.AddWithValue("$y1", cellY1);

        using var reader = cmd.ExecuteReader();
        while (reader.Read())
        {
            double gkode = reader.GetDouble(0);
            double gkodn = reader.GetDouble(1);
            if (gkode < e0 - 30.0 || gkode > e1 + 30.0 || gkodn < n0 - 30.0 || gkodn > n1 + 30.0)
                continue;

            double areaM2 = reader.GetDouble(2);
            byte arch = (byte)Math.Clamp(reader.GetInt32(3), 0, 255);
            byte floors = (byte)Math.Clamp(reader.GetInt32(4), 0, 255);
            byte eraByte = (byte)Math.Clamp(reader.GetInt32(5), 0, 255);
            byte nightLit = (byte)Math.Clamp(reader.GetInt32(6), 16, 255);

            double radiusM = Math.Clamp(Math.Sqrt((areaM2 > 0 ? areaM2 : 80.0) / Math.PI) * 1.45, 5.5, 28.0);
            double cx = (gkode - e0) * pxPerMX;
            double cy = (n1 - gkodn) * pxPerMY; // row 0 = north (n1)

            int rx = (int)Math.Ceiling(radiusM * pxPerMX);
            int ry = (int)Math.Ceiling(radiusM * pxPerMY);
            int xStart = Math.Max(0, (int)Math.Floor(cx - rx));
            int xEnd = Math.Min(size - 1, (int)Math.Ceiling(cx + rx));
            int yStart = Math.Max(0, (int)Math.Floor(cy - ry));
            int yEnd = Math.Min(size - 1, (int)Math.Ceiling(cy + ry));

            count++;
            for (int y = yStart; y <= yEnd; y++)
            {
                double dyM = (y + 0.5 - cy) / pxPerMY;
                int rowOff = y * size;
                for (int x = xStart; x <= xEnd; x++)
                {
                    double dxM = (x + 0.5 - cx) / pxPerMX;
                    double dM = Math.Sqrt(dxM * dxM + dyM * dyM);
                    if (dM > radiusM) continue;
                    float normD = (float)(dM / radiusM);
                    int idx = rowOff + x;
                    if (normD < bestNormDist[idx])
                    {
                        bestNormDist[idx] = normD;
                        int p = idx * 4;
                        rgba[p] = arch;
                        rgba[p + 1] = floors;
                        rgba[p + 2] = eraByte;
                        rgba[p + 3] = nightLit;
                    }
                }
            }
        }

        return new GwrTileResult(rgba, size, minLat, maxLat, minLon, maxLon, count);
    }

    public object GetStatus()
    {
        if (!IsAvailable || _connString is null)
        {
            return new { available = false, indexPath = _indexPath, buildingCount = 0 };
        }
        using var conn = new SqliteConnection(_connString);
        conn.Open();
        using var cmd = conn.CreateCommand();
        cmd.CommandText = "SELECT key, value FROM gwr_meta";
        var meta = new Dictionary<string, string>();
        using var r = cmd.ExecuteReader();
        while (r.Read()) meta[r.GetString(0)] = r.GetString(1);
        return new
        {
            available = true,
            indexPath = _indexPath,
            source = meta.GetValueOrDefault("source", "BFS GWR"),
            builtAt = meta.GetValueOrDefault("built_at", ""),
            buildingCount = int.TryParse(meta.GetValueOrDefault("building_count"), NumberStyles.Integer, CultureInfo.InvariantCulture, out var n) ? n : 0,
        };
    }

    private static (double E, double N) Wgs84ToLv95(double lat, double lon)
    {
        double phi = (lat * 3600.0 - 169028.66) / 10000.0;
        double lam = (lon * 3600.0 - 26782.5) / 10000.0;
        double e = 2600072.37 + 211455.93 * lam - 10938.51 * lam * phi - 0.36 * lam * phi * phi - 44.54 * lam * lam * lam;
        double n = 1200147.07 + 308807.95 * phi + 3745.25 * lam * lam + 76.63 * phi * phi - 194.56 * lam * lam * phi + 119.79 * phi * phi * phi;
        return (e, n);
    }

    private static (double Lat, double Lon) Lv95ToWgs84(double e, double n)
    {
        double y = (e - 2600000.0) / 1e6;
        double x = (n - 1200000.0) / 1e6;
        double lam = 2.6779094 + 4.728982 * y + 0.791484 * y * x + 0.1306 * y * x * x - 0.0436 * y * y * y;
        double phi = 16.9023892 + 3.238272 * x - 0.270978 * y * y - 0.002528 * x * x - 0.0447 * y * y * x - 0.014 * x * x * x;
        return (phi * (100.0 / 36.0), lam * (100.0 / 36.0));
    }
}
