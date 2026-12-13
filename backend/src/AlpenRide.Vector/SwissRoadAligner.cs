using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Vector;

/// <summary>
/// Aligns Swiss GPX / OSRM route stations cleanly onto official swisstopo MVT (`ch.swisstopo.base.vt`)
/// road centerlines so:
/// 1. Raw GPS / OSM drift (3–9 m) never places the cycling road beside the real swisstopo road
///    (eliminating duplicate parallel roads in RoadNetworkSystem!).
/// 2. Narrow Swiss village streets align to the exact swisstopo TLM3D cadastral grid shared with
///    `swissBUILDINGS3D`, eliminating corner houses clipping into the road lane.
/// 3. Road widths adapt realistically to the matched swisstopo road class (4.8 m residential vs 6.4 m primary).
/// </summary>
public static class SwissRoadAligner
{
    private const double CellSizeM = 30.0;
    private const double MaxSnapDistM = 10.5;
    private const double MinParallelDot = 0.84; // <= ~33 deg angular difference

    private readonly record struct RoadSeg(
        double Ax, double Ay,
        double Bx, double By,
        double Ux, double Uy,
        byte ClassCode);

    public static int AlignRouteToMvtRoads(RoutePackage route, IReadOnlyList<ProcessedRoadPolyline> roads)
    {
        var stations = route.Stations;
        int n = stations.Count;
        if (n < 3 || roads.Count == 0) return 0;

        // 1. Index all MVT road segments in a 30m spatial hash
        var grid = new Dictionary<(int, int), List<RoadSeg>>(roads.Count * 2);
        foreach (var poly in roads)
        {
            var pts = poly.PointsLV95;
            for (int i = 0; i < pts.Count - 1; i++)
            {
                var a = pts[i];
                var b = pts[i + 1];
                double dx = b.East - a.East;
                double dy = b.North - a.North;
                double len = double.Hypot(dx, dy);
                if (len < 0.4) continue;
                var seg = new RoadSeg(a.East, a.North, b.East, b.North, dx / len, dy / len, poly.ClassCode);

                int minCx = (int)Math.Floor((Math.Min(a.East, b.East) - MaxSnapDistM) / CellSizeM);
                int maxCx = (int)Math.Floor((Math.Max(a.East, b.East) + MaxSnapDistM) / CellSizeM);
                int minCy = (int)Math.Floor((Math.Min(a.North, b.North) - MaxSnapDistM) / CellSizeM);
                int maxCy = (int)Math.Floor((Math.Max(a.North, b.North) + MaxSnapDistM) / CellSizeM);

                for (int cx = minCx; cx <= maxCx; cx++)
                {
                    for (int cy = minCy; cy <= maxCy; cy++)
                    {
                        var key = (cx, cy);
                        if (!grid.TryGetValue(key, out var list))
                        {
                            list = new List<RoadSeg>(4);
                            grid[key] = list;
                        }
                        list.Add(seg);
                    }
                }
            }
        }

        // 2. Find closest parallel swisstopo road centerline for each route station
        var rawDx = new double[n];
        var rawDy = new double[n];
        var matchedClass = new int[n];
        Array.Fill(matchedClass, -1);
        int snappedCount = 0;

        for (int i = 0; i < n; i++)
        {
            var s = stations[i];
            int prev = Math.Max(0, i - 1);
            int next = Math.Min(n - 1, i + 1);
            double rdx = stations[next].East - stations[prev].East;
            double rdy = stations[next].North - stations[prev].North;
            double rLen = double.Hypot(rdx, rdy);
            if (rLen < 1e-4) continue;
            double rux = rdx / rLen;
            double ruy = rdy / rLen;

            int cx = (int)Math.Floor(s.East / CellSizeM);
            int cy = (int)Math.Floor(s.North / CellSizeM);

            double bestScore = double.PositiveInfinity;
            double bestDx = 0;
            double bestDy = 0;
            int bestCls = -1;

            for (int ox = -1; ox <= 1; ox++)
            {
                for (int oy = -1; oy <= 1; oy++)
                {
                    if (!grid.TryGetValue((cx + ox, cy + oy), out var list)) continue;
                    for (int k = 0; k < list.Count; k++)
                    {
                        var seg = list[k];
                        double align = Math.Abs(rux * seg.Ux + ruy * seg.Uy);
                        if (align < MinParallelDot) continue;

                        double sdx = seg.Bx - seg.Ax;
                        double sdy = seg.By - seg.Ay;
                        double l2 = sdx * sdx + sdy * sdy;
                        double t = l2 > 1e-6 ? Math.Clamp(((s.East - seg.Ax) * sdx + (s.North - seg.Ay) * sdy) / l2, 0.0, 1.0) : 0.0;
                        double px = seg.Ax + sdx * t;
                        double py = seg.Ay + sdy * t;
                        double dist = double.Hypot(px - s.East, py - s.North);
                        if (dist > MaxSnapDistM) continue;

                        // Slightly prefer major roads over tiny service driveways at equal distance
                        double classPenalty = seg.ClassCode >= 6 ? 1.4 : 0.0;
                        double score = dist + classPenalty;
                        if (score < bestScore)
                        {
                            bestScore = score;
                            bestDx = px - s.East;
                            bestDy = py - s.North;
                            bestCls = seg.ClassCode;
                        }
                    }
                }
            }

            if (bestCls >= 0)
            {
                rawDx[i] = bestDx;
                rawDy[i] = bestDy;
                matchedClass[i] = bestCls;
                snappedCount++;
            }
        }

        if (snappedCount == 0) return 0;

        // 3. Smooth the lateral snap vector with a 5-point triangular filter so junctions & curves stay silky smooth
        var smoothDx = new double[n];
        var smoothDy = new double[n];
        double[] weights = [0.12, 0.22, 0.32, 0.22, 0.12];
        for (int i = 0; i < n; i++)
        {
            double sx = 0, sy = 0, sw = 0;
            for (int w = -2; w <= 2; w++)
            {
                int idx = Math.Clamp(i + w, 0, n - 1);
                double wt = weights[w + 2];
                sx += rawDx[idx] * wt;
                sy += rawDy[idx] * wt;
                sw += wt;
            }
            smoothDx[i] = sx / sw;
            smoothDy[i] = sy / sw;
        }

        // 4. Apply aligned LV95 coordinates, convert back to WGS84, and adapt street width to swisstopo class
        double minE = double.PositiveInfinity, maxE = double.NegativeInfinity;
        double minN = double.PositiveInfinity, maxN = double.NegativeInfinity;

        for (int i = 0; i < n; i++)
        {
            var s = stations[i];
            if (Math.Abs(smoothDx[i]) > 0.05 || Math.Abs(smoothDy[i]) > 0.05)
            {
                s.East += smoothDx[i];
                s.North += smoothDy[i];
                var (lat, lon, _) = SwissCoordinates.LV95ToWgs84(s.East, s.North, s.ElevationM);
                s.Lat = lat;
                s.Lon = lon;
            }

            // Adapt width cleanly to matched swisstopo road class (narrow residential village streets stay 4.8m!)
            if (matchedClass[i] >= 0 && s.Surface != "cobblestone")
            {
                s.RoadWidthM = matchedClass[i] switch
                {
                    0 or 1 => 7.2, // motorway / trunk
                    2 => 6.6,      // primary
                    3 => 6.0,      // secondary
                    4 => 5.6,      // tertiary
                    5 => 4.8,      // minor / residential village street
                    _ => 4.2,      // service lane
                };
            }

            if (s.East < minE) minE = s.East;
            if (s.East > maxE) maxE = s.East;
            if (s.North < minN) minN = s.North;
            if (s.North > maxN) maxN = s.North;
        }

        // Recompute smooth headings & curvatures along the aligned centerline
        for (int i = 0; i < n; i++)
        {
            int p = Math.Max(0, i - 1);
            int nx = Math.Min(n - 1, i + 1);
            double de = stations[nx].East - stations[p].East;
            double dn = stations[nx].North - stations[p].North;
            stations[i].HeadingRad = Math.Atan2(de, dn);
        }
        for (int i = 1; i < n - 1; i++)
        {
            double dh = stations[i + 1].HeadingRad - stations[i - 1].HeadingRad;
            while (dh > Math.PI) dh -= Math.PI * 2;
            while (dh < -Math.PI) dh += Math.PI * 2;
            double ds = Math.Max(1.0, stations[i + 1].DistanceM - stations[i - 1].DistanceM);
            stations[i].Curvature = Math.Clamp(dh / ds, -0.18, 0.18);
        }

        route.OriginLV95.East = stations[0].East;
        route.OriginLV95.North = stations[0].North;
        route.BoundsLV95.MinEast = minE;
        route.BoundsLV95.MaxEast = maxE;
        route.BoundsLV95.MinNorth = minN;
        route.BoundsLV95.MaxNorth = maxN;

        return snappedCount;
    }
}
