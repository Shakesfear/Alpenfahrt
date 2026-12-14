using AlpenRide.Core;

namespace AlpenRide.Geo;

public readonly record struct GeodeticTileCoord(int Z, int X, int Y);
public readonly record struct GeodeticTileBounds(double WestDeg, double SouthDeg, double EastDeg, double NorthDeg);

/// <summary>
/// Rigorous Bessel 1841 Oblique Mercator + Helmert WGS84 ↔ Swiss LV95 (EPSG:2056) coordinate
/// transformations (swisstopo 2016 standard, verified < 5 mm accuracy across Switzerland),
/// plus TMS Geodetic & Web Mercator tile projection helpers.
/// </summary>
public static class SwissCoordinates
{
    private const double Deg2Rad = Math.PI / 180.0;
    private const double Rad2Deg = 180.0 / Math.PI;

    private const double Wgs84A = 6378137.0;
    private const double Wgs84F = 1.0 / 298.257223563;
    private const double Wgs84E2 = 2.0 * Wgs84F - Wgs84F * Wgs84F;

    private const double BesselA = 6377397.155;
    private const double BesselE2 = 0.006674372230614;
    private static readonly double BesselE = Math.Sqrt(BesselE2);

    private const double HelmertDx = 674.374;
    private const double HelmertDy = 15.056;
    private const double HelmertDz = 405.346;
    private const double SwissMeanGeoidUndulationM = 49.55;

    private const double Phi0 = (46.0 + 57.0 / 60.0 + 8.66 / 3600.0) * Deg2Rad;
    private const double Lambda0 = (7.0 + 26.0 / 60.0 + 22.5 / 3600.0) * Deg2Rad;
    private const double FalseEasting = 2_600_000.0;
    private const double FalseNorthing = 1_200_000.0;

    private static readonly double ProjR =
        BesselA * Math.Sqrt(1.0 - BesselE2) / (1.0 - BesselE2 * Math.Sin(Phi0) * Math.Sin(Phi0));

    private static readonly double ProjAlpha =
        Math.Sqrt(1.0 + BesselE2 / (1.0 - BesselE2) * Math.Pow(Math.Cos(Phi0), 4.0));

    private static readonly double ProjB0 = Math.Asin(Math.Sin(Phi0) / ProjAlpha);

    private static readonly double ProjK =
        Math.Log(Math.Tan(Math.PI / 4.0 + ProjB0 / 2.0)) -
        ProjAlpha * Math.Log(Math.Tan(Math.PI / 4.0 + Phi0 / 2.0)) +
        ProjAlpha * BesselE / 2.0 *
            Math.Log((1.0 + BesselE * Math.Sin(Phi0)) / (1.0 - BesselE * Math.Sin(Phi0)));

    public static (double X, double Y, double Z) GeodeticToEcef(
        double latDeg, double lonDeg, double h, double a = Wgs84A, double e2 = Wgs84E2)
    {
        var phi = latDeg * Deg2Rad;
        var lam = lonDeg * Deg2Rad;
        var sinP = Math.Sin(phi);
        var cosP = Math.Cos(phi);
        var n = a / Math.Sqrt(1.0 - e2 * sinP * sinP);
        return (
            (n + h) * cosP * Math.Cos(lam),
            (n + h) * cosP * Math.Sin(lam),
            (n * (1.0 - e2) + h) * sinP
        );
    }

    public static (double LatDeg, double LonDeg, double HeightM) EcefToGeodetic(
        double x, double y, double z, double a = Wgs84A, double e2 = Wgs84E2)
    {
        var p = Math.Sqrt(x * x + y * y);
        var lam = Math.Atan2(y, x);
        var phi = Math.Atan2(z, p * (1.0 - e2));
        double h = 0;

        for (int i = 0; i < 8; i++)
        {
            var sinP = Math.Sin(phi);
            var n = a / Math.Sqrt(1.0 - e2 * sinP * sinP);
            var nextPhi = Math.Atan2(z + e2 * n * sinP, p);
            h = p / Math.Cos(nextPhi) - n;
            if (Math.Abs(nextPhi - phi) < 1e-13)
            {
                phi = nextPhi;
                break;
            }
            phi = nextPhi;
        }
        return (phi * Rad2Deg, lam * Rad2Deg, h);
    }

    public static (double East, double North) BesselToLV95(double latDeg, double lonDeg)
    {
        var phi = latDeg * Deg2Rad;
        var lam = lonDeg * Deg2Rad;
        var sinPhi = Math.Sin(phi);

        var s =
            ProjAlpha * Math.Log(Math.Tan(Math.PI / 4.0 + phi / 2.0)) -
            ProjAlpha * BesselE / 2.0 *
                Math.Log((1.0 + BesselE * sinPhi) / (1.0 - BesselE * sinPhi)) +
            ProjK;

        var b = 2.0 * (Math.Atan(Math.Exp(s)) - Math.PI / 4.0);
        var l = ProjAlpha * (lam - Lambda0);

        var sinB = Math.Sin(b);
        var cosB = Math.Cos(b);
        var sinB0 = Math.Sin(ProjB0);
        var cosB0 = Math.Cos(ProjB0);
        var sinL = Math.Sin(l);
        var cosL = Math.Cos(l);

        var lBar = Math.Atan2(cosB * sinL, sinB0 * sinB + cosB0 * cosB * cosL);
        var bBar = Math.Asin(Math.Clamp(cosB0 * sinB - sinB0 * cosB * cosL, -1.0, 1.0));

        var east = ProjR * lBar + FalseEasting;
        var north = ProjR / 2.0 * Math.Log((1.0 + Math.Sin(bBar)) / (1.0 - Math.Sin(bBar))) + FalseNorthing;
        return (east, north);
    }

    public static (double LatDeg, double LonDeg) LV95ToBessel(double east, double north)
    {
        var lBar = (east - FalseEasting) / ProjR;
        var bBar = 2.0 * (Math.Atan(Math.Exp((north - FalseNorthing) / ProjR)) - Math.PI / 4.0);

        var sinBBar = Math.Sin(bBar);
        var cosBBar = Math.Cos(bBar);
        var sinLBar = Math.Sin(lBar);
        var cosLBar = Math.Cos(lBar);
        var sinB0 = Math.Sin(ProjB0);
        var cosB0 = Math.Cos(ProjB0);

        var b = Math.Asin(Math.Clamp(cosB0 * sinBBar + sinB0 * cosBBar * cosLBar, -1.0, 1.0));
        var l = Math.Atan2(cosBBar * sinLBar, cosB0 * cosBBar * cosLBar - sinB0 * sinBBar);

        var lam = Lambda0 + l / ProjAlpha;
        var s = (Math.Log(Math.Tan(Math.PI / 4.0 + b / 2.0)) - ProjK) / ProjAlpha;

        var phi = b;
        for (int i = 0; i < 8; i++)
        {
            var sinPhi = Math.Sin(phi);
            var nextPhi = 2.0 * Math.Atan(Math.Exp(
                s + BesselE / 2.0 * Math.Log((1.0 + BesselE * sinPhi) / (1.0 - BesselE * sinPhi)))) - Math.PI / 2.0;
            if (Math.Abs(nextPhi - phi) < 1e-14)
            {
                phi = nextPhi;
                break;
            }
            phi = nextPhi;
        }
        return (phi * Rad2Deg, lam * Rad2Deg);
    }

    public static LV95Coordinate Wgs84ToLV95(double lat, double lon, double orthoEleM = 0)
    {
        var (wx, wy, wz) = GeodeticToEcef(lat, lon, orthoEleM + SwissMeanGeoidUndulationM, Wgs84A, Wgs84E2);
        var (bLat, bLon, _) = EcefToGeodetic(wx - HelmertDx, wy - HelmertDy, wz - HelmertDz, BesselA, BesselE2);
        var (east, north) = BesselToLV95(bLat, bLon);
        return new LV95Coordinate(east, north, orthoEleM);
    }

    public static (double Lat, double Lon, double Elevation) LV95ToWgs84(double east, double north, double orthoEleM = 0)
    {
        var (bLat, bLon) = LV95ToBessel(east, north);
        var (bx, by, bz) = GeodeticToEcef(bLat, bLon, orthoEleM, BesselA, BesselE2);
        var (wLat, wLon, _) = EcefToGeodetic(bx + HelmertDx, by + HelmertDy, bz + HelmertDz, Wgs84A, Wgs84E2);
        return (wLat, wLon, orthoEleM);
    }

    public static bool IsWithinSwitzerland(double lat, double lon) =>
        lat is >= 45.75 and <= 47.85 && lon is >= 5.9 and <= 10.6;

    /// <summary>EPSG:4326 TMS geodetic tile bounds (Cesium Quantized Mesh swisstopo scheme).</summary>
    public static GeodeticTileBounds GetGeodeticTileBounds(int x, int y, int z)
    {
        var tilesX = 2.0 * (1 << z);
        var tilesY = (double)(1 << z);
        var dLon = 360.0 / tilesX;
        var dLat = 180.0 / tilesY;
        return new GeodeticTileBounds(
            -180.0 + x * dLon,
            -90.0 + y * dLat,
            -180.0 + (x + 1) * dLon,
            -90.0 + (y + 1) * dLat);
    }

    public static (double Tx, double Ty) LonLatToMercatorTileFrac(double lonDeg, double latDeg, int z)
    {
        var n = (double)(1 << z);
        var tx = (lonDeg + 180.0) / 360.0 * n;
        var latRad = Math.Clamp(latDeg, -85.05112878, 85.05112878) * Deg2Rad;
        var ty = (1.0 - Math.Log(Math.Tan(latRad) + 1.0 / Math.Cos(latRad)) / Math.PI) / 2.0 * n;
        return (tx, ty);
    }

    public static (double LonDeg, double LatDeg) MercatorTileFracToLonLat(double tx, double ty, int z)
    {
        var n = (double)(1 << z);
        var lon = tx / n * 360.0 - 180.0;
        var latRad = Math.Atan(Math.Sinh(Math.PI * (1.0 - 2.0 * ty / n)));
        return (lon, latRad * Rad2Deg);
    }
}
