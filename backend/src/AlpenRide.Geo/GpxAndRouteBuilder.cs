using System.Globalization;
using System.Xml.Linq;
using AlpenRide.Core;

namespace AlpenRide.Geo;

public sealed record RawGpxPoint(double Lat, double Lon, double? ElevationM = null);

public sealed record ParsedGpx(string Name, string? Description, List<RawGpxPoint> Points);

public static class GpxAndRouteBuilder
{
    public static ParsedGpx ParseGpxXml(string gpxXml)
    {
        var doc = XDocument.Parse(gpxXml);
        var points = new List<RawGpxPoint>();

        string? name = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "name")?.Value?.Trim();
        string? desc = doc.Descendants().FirstOrDefault(e => e.Name.LocalName == "desc")?.Value?.Trim();

        var ptElems = doc.Descendants()
            .Where(e => e.Name.LocalName is "trkpt" or "rtept")
            .ToList();

        foreach (var el in ptElems)
        {
            var latStr = el.Attribute("lat")?.Value;
            var lonStr = el.Attribute("lon")?.Value;
            if (!double.TryParse(latStr, NumberStyles.Float, CultureInfo.InvariantCulture, out var lat) ||
                !double.TryParse(lonStr, NumberStyles.Float, CultureInfo.InvariantCulture, out var lon))
            {
                continue;
            }

            double? ele = null;
            var eleEl = el.Elements().FirstOrDefault(e => e.Name.LocalName == "ele");
            if (eleEl != null &&
                double.TryParse(eleEl.Value, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsedEle))
            {
                ele = parsedEle;
            }
            points.Add(new RawGpxPoint(lat, lon, ele));
        }

        if (points.Count < 2)
            throw new InvalidOperationException("GPX file must contain at least 2 valid track/route points.");

        return new ParsedGpx(string.IsNullOrWhiteSpace(name) ? "Imported GPX Route" : name, desc, points);
    }

    public static double[] SavitzkyGolaySmooth(IReadOnlyList<double> values, int windowSize = 11)
    {
        int n = values.Count;
        var output = new double[n];
        if (n < 5)
        {
            for (int i = 0; i < n; i++) output[i] = values[i];
            return output;
        }

        int w = Math.Max(5, windowSize % 2 == 0 ? windowSize + 1 : windowSize);
        int half = w / 2;
        var weights = new double[w];
        double s0 = 0, s2 = 0, s4 = 0;
        for (int k = -half; k <= half; k++)
        {
            s0 += 1;
            s2 += k * k;
            s4 += (double)k * k * k * k;
        }
        double denom = s0 * s4 - s2 * s2;
        for (int k = -half; k <= half; k++)
            weights[k + half] = (s4 - s2 * k * k) / denom;

        for (int i = 0; i < n; i++)
        {
            double sum = 0;
            for (int k = -half; k <= half; k++)
            {
                int idx = Math.Clamp(i + k, 0, n - 1);
                sum += values[idx] * weights[k + half];
            }
            output[i] = sum;
        }
        return output;
    }

    private static double CatmullRom(double p0, double p1, double p2, double p3, double t)
    {
        var t2 = t * t;
        var t3 = t2 * t;
        return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
    }

    private static double SignedMengerCurvature(
        double ax, double ay, double bx, double by, double cx, double cy)
    {
        var abx = bx - ax; var aby = by - ay;
        var bcx = cx - bx; var bcy = cy - by;
        var cax = ax - cx; var cay = ay - cy;
        var cross = abx * bcy - aby * bcx;
        var denom = Math.Sqrt((abx * abx + aby * aby) * (bcx * bcx + bcy * bcy) * (cax * cax + cay * cay));
        if (denom < 1e-6) return 0;
        // Negate cross so right turns are positive curvature (matching packages/geo)
        return Math.Clamp(-2.0 * cross / denom, -0.25, 0.25);
    }

    public static RoutePackage BuildRoutePackage(
        ParsedGpx parsed,
        string id,
        string? nameOverride = null,
        string? region = null,
        double stationSpacingM = 10.0,
        double defaultRoadWidthM = 6.0,
        string defaultSurface = "asphalt",
        string defaultStructure = "normal",
        int smoothWindow = 11,
        double maxGradeClamp = 0.30)
    {
        var rawLV95 = new List<(double Lat, double Lon, double East, double North, double Ele, double CumDist)>(parsed.Points.Count);
        foreach (var pt in parsed.Points)
        {
            var lv = SwissCoordinates.Wgs84ToLV95(pt.Lat, pt.Lon, pt.ElevationM ?? 1000.0);
            if (rawLV95.Count > 0)
            {
                var prev = rawLV95[^1];
                var segLen = Math.Sqrt((lv.East - prev.East) * (lv.East - prev.East) + (lv.North - prev.North) * (lv.North - prev.North));
                if (segLen < 0.5) continue;
                rawLV95.Add((pt.Lat, pt.Lon, lv.East, lv.North, lv.Elevation, prev.CumDist + segLen));
            }
            else
            {
                rawLV95.Add((pt.Lat, pt.Lon, lv.East, lv.North, lv.Elevation, 0));
            }
        }

        if (rawLV95.Count < 2)
            throw new InvalidOperationException("Route has fewer than 2 distinct geospatial points.");

        double totalRawDist = rawLV95[^1].CumDist;
        int stationCount = Math.Max(2, (int)Math.Floor(totalRawDist / stationSpacingM) + 1);
        var sampled = new (double Dist, double Lat, double Lon, double East, double North, double Ele)[stationCount];

        int segIdx = 0;
        int lastIdx = rawLV95.Count - 1;
        for (int i = 0; i < stationCount; i++)
        {
            double targetD = i == stationCount - 1 ? totalRawDist : i * stationSpacingM;
            while (segIdx < lastIdx - 1 && rawLV95[segIdx + 1].CumDist < targetD) segIdx++;

            var p1 = rawLV95[segIdx];
            var p2 = rawLV95[segIdx + 1];
            var p0 = rawLV95[Math.Max(0, segIdx - 1)];
            var p3 = rawLV95[Math.Min(lastIdx, segIdx + 2)];

            double segSpan = p2.CumDist - p1.CumDist;
            double t = segSpan > 1e-6 ? Math.Clamp((targetD - p1.CumDist) / segSpan, 0.0, 1.0) : 0.0;

            sampled[i] = (
                targetD,
                CatmullRom(p0.Lat, p1.Lat, p2.Lat, p3.Lat, t),
                CatmullRom(p0.Lon, p1.Lon, p2.Lon, p3.Lon, t),
                CatmullRom(p0.East, p1.East, p2.East, p3.East, t),
                CatmullRom(p0.North, p1.North, p2.North, p3.North, t),
                p1.Ele + (p2.Ele - p1.Ele) * t
            );
        }

        double exactDist = 0;
        sampled[0].Dist = 0;
        for (int i = 1; i < stationCount; i++)
        {
            exactDist += Math.Sqrt(
                (sampled[i].East - sampled[i - 1].East) * (sampled[i].East - sampled[i - 1].East) +
                (sampled[i].North - sampled[i - 1].North) * (sampled[i].North - sampled[i - 1].North));
            sampled[i].Dist = exactDist;
        }

        var rawEles = new double[stationCount];
        for (int i = 0; i < stationCount; i++) rawEles[i] = sampled[i].Ele;
        var smoothEles = SavitzkyGolaySmooth(rawEles, smoothWindow);

        var stations = new List<RouteStation>(stationCount);
        double minE = double.PositiveInfinity, maxE = double.NegativeInfinity;
        double minN = double.PositiveInfinity, maxN = double.NegativeInfinity;
        double minEle = double.PositiveInfinity, maxEle = double.NegativeInfinity;
        double ascent = 0, descent = 0;
        int swissCount = 0;

        for (int i = 0; i < stationCount; i++)
        {
            var curr = sampled[i];
            var ele = smoothEles[i];
            int prevIdx = Math.Max(0, i - 1);
            int nextIdx = Math.Min(stationCount - 1, i + 1);
            var prev = sampled[prevIdx];
            var next = sampled[nextIdx];

            double dDist = next.Dist - prev.Dist;
            double grade = dDist > 1e-4 ? Math.Clamp((smoothEles[nextIdx] - smoothEles[prevIdx]) / dDist, -maxGradeClamp, maxGradeClamp) : 0;
            double heading = Math.Atan2(next.East - prev.East, next.North - prev.North);
            if (heading < 0) heading += Math.PI * 2.0;

            double curv = (i > 0 && i < stationCount - 1)
                ? SignedMengerCurvature(prev.East, prev.North, curr.East, curr.North, next.East, next.North)
                : 0;

            if (curr.East < minE) minE = curr.East;
            if (curr.East > maxE) maxE = curr.East;
            if (curr.North < minN) minN = curr.North;
            if (curr.North > maxN) maxN = curr.North;
            if (ele < minEle) minEle = ele;
            if (ele > maxEle) maxEle = ele;
            if (i > 0)
            {
                var diff = ele - smoothEles[i - 1];
                if (diff > 0) ascent += diff; else descent += -diff;
            }
            if (SwissCoordinates.IsWithinSwitzerland(curr.Lat, curr.Lon)) swissCount++;

            stations.Add(new RouteStation
            {
                DistanceM = curr.Dist,
                Lat = curr.Lat,
                Lon = curr.Lon,
                East = curr.East,
                North = curr.North,
                ElevationM = ele,
                Grade = grade,
                Curvature = curv,
                HeadingRad = heading,
                RoadWidthM = defaultRoadWidthM,
                Surface = defaultSurface,
                Structure = defaultStructure,
            });
        }

        if (stations.Count >= 3)
        {
            var rawCurv = stations.Select(s => s.Curvature).ToArray();
            for (int i = 1; i < stations.Count - 1; i++)
                stations[i].Curvature = 0.25 * rawCurv[i - 1] + 0.5 * rawCurv[i] + 0.25 * rawCurv[i + 1];
        }

        DeduplicateSharedRoadStations(stations);

        return new RoutePackage
        {
            Id = id,
            Name = nameOverride ?? parsed.Name,
            Description = parsed.Description,
            Region = region,
            IsSwiss = swissCount >= stations.Count * 0.5,
            StationSpacingM = stationSpacingM,
            TotalDistanceM = stations[^1].DistanceM,
            TotalAscentM = ascent,
            TotalDescentM = descent,
            MinElevationM = minEle,
            MaxElevationM = maxEle,
            OriginLV95 = new LV95Coordinate(stations[0].East, stations[0].North, stations[0].ElevationM),
            BoundsLV95 = new RouteBoundsLV95 { MinEast = minE, MaxEast = maxE, MinNorth = minN, MaxNorth = maxN },
            Stations = stations,
        };
    }

    private sealed record PrimarySegRef(
        double Ax, double Ay, double Az,
        double Bx, double By, double Bz,
        double Tx, double Ty,
        double DistM, double RoadWidthM);

    public static int DeduplicateSharedRoadStations(
        List<RouteStation> stations,
        double minArcSepM = 100.0,
        double maxLatDistM = 16.0,
        double maxEleDiffM = 2.5,
        double minAlign = 0.65,
        int blendN = 4)
    {
        int n = stations.Count;
        if (n < 4) return 0;

        const double cellSize = 30.0;
        double maxLatDistSq = maxLatDistM * maxLatDistM;
        var tanX = new double[n];
        var tanY = new double[n];
        for (int i = 0; i < n; i++)
        {
            var prev = stations[Math.Max(0, i - 1)];
            var next = stations[Math.Min(n - 1, i + 1)];
            double dx = next.East - prev.East, dy = next.North - prev.North;
            double len = Math.Sqrt(dx * dx + dy * dy);
            if (len > 1e-6) { tanX[i] = dx / len; tanY[i] = dy / len; }
            else { tanX[i] = 0; tanY[i] = 1; }
        }

        var grid = new Dictionary<(int, int), List<PrimarySegRef>>();
        void AddSeg(PrimarySegRef seg)
        {
            int minCx = (int)Math.Floor(Math.Min(seg.Ax, seg.Bx) / cellSize);
            int maxCx = (int)Math.Floor(Math.Max(seg.Ax, seg.Bx) / cellSize);
            int minCy = (int)Math.Floor(Math.Min(seg.Ay, seg.By) / cellSize);
            int maxCy = (int)Math.Floor(Math.Max(seg.Ay, seg.By) / cellSize);
            for (int cx = minCx; cx <= maxCx; cx++)
            {
                for (int cy = minCy; cy <= maxCy; cy++)
                {
                    if (!grid.TryGetValue((cx, cy), out var list))
                    {
                        list = new List<PrimarySegRef>();
                        grid[(cx, cy)] = list;
                    }
                    list.Add(seg);
                }
            }
        }

        var matches = new (double East, double North, double Ele, double Width)?[n];
        for (int j = 0; j < n; j++)
        {
            var sj = stations[j];
            int cx = (int)Math.Floor(sj.East / cellSize);
            int cy = (int)Math.Floor(sj.North / cellSize);

            double bestDistSq = maxLatDistSq;
            (double East, double North, double Ele, double Width)? best = null;

            for (int dx = -1; dx <= 1; dx++)
            {
                for (int dy = -1; dy <= 1; dy++)
                {
                    if (!grid.TryGetValue((cx + dx, cy + dy), out var bucket)) continue;
                    foreach (var seg in bucket)
                    {
                        if (sj.DistanceM - seg.DistM < minArcSepM) continue;
                        if (Math.Abs(tanX[j] * seg.Tx + tanY[j] * seg.Ty) < minAlign) continue;

                        double abx = seg.Bx - seg.Ax, aby = seg.By - seg.Ay;
                        double abLenSq = abx * abx + aby * aby;
                        double t = abLenSq > 1e-6 ? Math.Clamp(((sj.East - seg.Ax) * abx + (sj.North - seg.Ay) * aby) / abLenSq, 0.0, 1.0) : 0.0;
                        double px = seg.Ax + abx * t, py = seg.Ay + aby * t;
                        double dSq = (sj.East - px) * (sj.East - px) + (sj.North - py) * (sj.North - py);
                        if (dSq >= bestDistSq) continue;

                        double pz = seg.Az + (seg.Bz - seg.Az) * t;
                        if (Math.Abs(sj.ElevationM - pz) > maxEleDiffM) continue;

                        bestDistSq = dSq;
                        best = (px, py, pz, seg.RoadWidthM);
                    }
                }
            }

            if (best.HasValue)
            {
                matches[j] = best;
            }
            else if (j + 1 < n)
            {
                var sn = stations[j + 1];
                double sdx = sn.East - sj.East, sdy = sn.North - sj.North;
                double sLen = Math.Sqrt(sdx * sdx + sdy * sdy);
                if (sLen > 1e-4)
                    AddSeg(new PrimarySegRef(sj.East, sj.North, sj.ElevationM, sn.East, sn.North, sn.ElevationM, sdx / sLen, sdy / sLen, sj.DistanceM, sj.RoadWidthM));
            }
        }

        // Require >= 3 consecutive matched stations
        int idx = 0;
        while (idx < n)
        {
            if (!matches[idx].HasValue) { idx++; continue; }
            int end = idx;
            while (end < n && matches[end].HasValue) end++;
            if (end - idx < 3) for (int k = idx; k < end; k++) matches[k] = null;
            idx = end;
        }

        int merged = 0;
        idx = 0;
        while (idx < n)
        {
            if (!matches[idx].HasValue) { stations[idx].SharedRoad = false; idx++; continue; }
            int end = idx;
            while (end < n && matches[end].HasValue) end++;
            int ramp = Math.Min(blendN, (end - idx) / 2);
            for (int k = idx; k < end; k++)
            {
                var s = stations[k];
                var m = matches[k]!.Value;
                double w = 1.0;
                int fromStart = k - idx;
                int fromEnd = end - 1 - k;
                if (ramp > 0 && fromStart < ramp && idx > 0)
                    w = 0.5 - 0.5 * Math.Cos((fromStart + 1.0) / (ramp + 1.0) * Math.PI);
                else if (ramp > 0 && fromEnd < ramp && end < n)
                    w = 0.5 - 0.5 * Math.Cos((fromEnd + 1.0) / (ramp + 1.0) * Math.PI);

                s.East += (m.East - s.East) * w;
                s.North += (m.North - s.North) * w;
                s.ElevationM += (m.Ele - s.ElevationM) * w;
                s.RoadWidthM = m.Width;
                s.SharedRoad = true;
                var (wLat, wLon, _) = SwissCoordinates.LV95ToWgs84(s.East, s.North, s.ElevationM);
                s.Lat = wLat;
                s.Lon = wLon;
                merged++;
            }
            idx = end;
        }

        if (merged > 0)
        {
            for (int k = 0; k < n; k++)
            {
                var prev = stations[Math.Max(0, k - 1)];
                var next = stations[Math.Min(n - 1, k + 1)];
                double dE = next.East - prev.East, dN = next.North - prev.North;
                if (dE * dE + dN * dN > 1e-6)
                {
                    double h = Math.Atan2(dE, dN);
                    stations[k].HeadingRad = h < 0 ? h + Math.PI * 2.0 : h;
                }
                double dD = next.DistanceM - prev.DistanceM;
                if (dD > 1e-3)
                    stations[k].Grade = Math.Clamp((next.ElevationM - prev.ElevationM) / dD, -0.3, 0.3);
            }
        }

        return merged;
    }

    /// <summary>
    /// Repairs bare-earth DTM (`swissALTI3D`) anomalies on Swiss roads:
    /// 1. Detects river/railway bridge & viaduct dropouts (steep plunge &lt; -13% followed within 350 m
    ///    by a steep recovery &gt; +13% back to approach height), interpolates a clean bridge deck,
    ///    and marks spanned stations with `Structure = "bridge"`.
    /// 2. Clamps remaining unphysical cliff-edge elevation spikes (|grade| &gt; 16%) via iterative
    ///    slope relaxation while keeping genuine Swiss climbs intact.
    /// Returns true if any station elevation or structure was repaired.
    /// </summary>
    public static bool SanitizeRouteElevations(RoutePackage route, double maxRoadGrade = 0.16)
    {
        var stations = route.Stations;
        int n = stations.Count;
        if (n < 5) return false;

        var origEles = new double[n];
        var eles = new double[n];
        for (int i = 0; i < n; i++)
        {
            origEles[i] = stations[i].ElevationM;
            eles[i] = stations[i].ElevationM;
        }

        bool changed = false;

        double SegGrade(int i)
        {
            double dd = Math.Max(1.0, stations[i + 1].DistanceM - stations[i].DistanceM);
            return (eles[i + 1] - eles[i]) / dd;
        }

        // Pass 1: Detect & bridge bare-earth DTM dropouts (rivers, railway cuts, viaducts)
        int idx = 0;
        while (idx < n - 3)
        {
            if (SegGrade(idx) < -0.13)
            {
                // Walk back up to 4 stations to the clean bridge approach lip
                int start = idx;
                while (start > 0 && idx - start < 4 && SegGrade(start - 1) < -0.05)
                    start--;

                double startEle = eles[start];
                double startDist = stations[start].DistanceM;
                double minEle = startEle;
                double minGrade = 0;
                double maxRecoveryGrade = 0;
                int bestEnd = -1;

                // Scan ahead up to 350m for the far bridge abutment recovery
                for (int j = start + 2; j < n && stations[j].DistanceM - startDist <= 360.0; j++)
                {
                    double g = SegGrade(j - 1);
                    if (g < minGrade) minGrade = g;
                    if (eles[j] < minEle) minEle = eles[j];
                    if (g > maxRecoveryGrade && eles[j] > minEle + 0.5) maxRecoveryGrade = g;

                    double dropDepth = startEle - minEle;
                    if (dropDepth >= 3.0 && maxRecoveryGrade > 0.12 && eles[j] >= startEle - 4.5)
                    {
                        // Walk forward up to 4 stations while still climbing steeply to reach the true far abutment
                        int end = j;
                        while (end + 1 < n && end - j < 5 && stations[end + 1].DistanceM - startDist <= 380.0 && SegGrade(end) > 0.05)
                            end++;

                        // Verify if another immediate span follows (double-span viaduct / river + rail)
                        bool hasNextDrop = end + 3 < n && (SegGrade(end) < -0.13 || SegGrade(end + 1) < -0.13);
                        bestEnd = end;
                        if (!hasNextDrop) break;
                    }
                }

                if (bestEnd > start + 1)
                {
                    double endEle = eles[bestEnd];
                    double spanDist = Math.Max(1.0, stations[bestEnd].DistanceM - startDist);
                    double maxDrop = startEle - minEle;
                    bool isGenuineDeepBridge = maxDrop >= 5.5 && spanDist >= 70.0;
                    for (int k = start + 1; k < bestEnd; k++)
                    {
                        double t = (stations[k].DistanceM - startDist) / spanDist;
                        double deckEle = startEle + (endEle - startEle) * t;
                        if (isGenuineDeepBridge && deckEle - origEles[k] >= 4.2)
                        {
                            stations[k].Structure = "bridge";
                        }
                        if (deckEle > eles[k] + 0.15)
                        {
                            eles[k] = deckEle;
                            changed = true;
                        }
                    }
                    idx = bestEnd;
                    continue;
                }
            }
            idx++;
        }

        // Pass 1b: Linearly interpolate any already-tagged bridge or tunnel span between its approach & exit abutments
        // so bare-earth DTM2 never dips into river gorges under bridges or climbs mountain ridges over alpine tunnels!
        for (int s = 1; s < n - 1; s++)
        {
            var stName = stations[s].Structure;
            if (stName != "bridge" && stName != "tunnel") continue;
            int spanStart = s - 1;
            int spanEnd = s;
            while (spanEnd < n - 1 && stations[spanEnd].Structure == stName) spanEnd++;
            double d0 = stations[spanStart].DistanceM;
            double d1 = stations[spanEnd].DistanceM;
            double spanLen = d1 - d0;
            if (spanLen >= 8.0 && spanLen <= 1800.0)
            {
                double e0 = eles[spanStart];
                double e1 = eles[spanEnd];
                for (int k = spanStart + 1; k < spanEnd; k++)
                {
                    double t = (stations[k].DistanceM - d0) / spanLen;
                    double target = e0 + (e1 - e0) * t;
                    if (Math.Abs(target - eles[k]) > 0.15)
                    {
                        eles[k] = target;
                        changed = true;
                    }
                }
            }
            s = spanEnd;
        }

        // Pass 2: Iterative grade-rate relaxation + bidirectional exact clamp to eliminate ANY remaining >maxRoadGrade DTM cliff spikes!
        var touched = new bool[n];
        for (int iter = 0; iter < 64; iter++)
        {
            bool anyClamped = false;
            for (int i = 0; i < n - 1; i++)
            {
                double dd = stations[i + 1].DistanceM - stations[i].DistanceM;
                if (dd < 0.5) continue;
                double diff = eles[i + 1] - eles[i];
                double maxDiff = maxRoadGrade * dd;
                if (Math.Abs(diff) > maxDiff)
                {
                    double excess = (Math.Abs(diff) - maxDiff) * Math.Sign(diff);
                    eles[i] += excess * 0.5;
                    eles[i + 1] -= excess * 0.5;
                    touched[i] = true;
                    touched[i + 1] = true;
                    anyClamped = true;
                    changed = true;
                }
            }
            if (!anyClamped) break;
        }
        // Final guaranteed forward+backward clamp sweep at maxRoadGrade * 1.15 so NO outlier ever survives
        double hardMaxGrade = maxRoadGrade * 1.15;
        for (int i = 1; i < n; i++)
        {
            double dd = stations[i].DistanceM - stations[i - 1].DistanceM;
            if (dd < 0.5) continue;
            double maxDiff = hardMaxGrade * dd;
            double clamped = Math.Clamp(eles[i], eles[i - 1] - maxDiff, eles[i - 1] + maxDiff);
            if (Math.Abs(clamped - eles[i]) > 1e-4)
            {
                eles[i] = clamped;
                touched[i] = true;
                changed = true;
            }
        }
        for (int i = n - 2; i >= 0; i--)
        {
            double dd = stations[i + 1].DistanceM - stations[i].DistanceM;
            if (dd < 0.5) continue;
            double maxDiff = hardMaxGrade * dd;
            double clamped = Math.Clamp(eles[i], eles[i + 1] - maxDiff, eles[i + 1] + maxDiff);
            if (Math.Abs(clamped - eles[i]) > 1e-4)
            {
                eles[i] = clamped;
                touched[i] = true;
                changed = true;
            }
        }

        // Distance-weighted smoothing around repaired segments so unevenly-spaced stations NEVER get a steep sub-segment spike!
        if (changed)
        {
            for (int pass = 0; pass < 2; pass++)
            {
                var next = (double[])eles.Clone();
                for (int i = 1; i < n - 1; i++)
                {
                    if (touched[i] || stations[i].Structure == "bridge" ||
                        touched[Math.Max(0, i - 1)] || touched[Math.Min(n - 1, i + 1)])
                    {
                        double dPrev = Math.Max(0.5, stations[i].DistanceM - stations[i - 1].DistanceM);
                        double dNext = Math.Max(0.5, stations[i + 1].DistanceM - stations[i].DistanceM);
                        double interp = (eles[i - 1] * dNext + eles[i + 1] * dPrev) / (dPrev + dNext);
                        next[i] = 0.5 * eles[i] + 0.5 * interp;
                    }
                }
                eles = next;
            }
            // Final exact grade guard after smoothing so no short sub-segment ever exceeds hardMaxGrade
            for (int i = 1; i < n; i++)
            {
                double dd = stations[i].DistanceM - stations[i - 1].DistanceM;
                if (dd < 0.5) continue;
                double maxDiff = hardMaxGrade * dd;
                eles[i] = Math.Clamp(eles[i], eles[i - 1] - maxDiff, eles[i - 1] + maxDiff);
            }

            double minE = double.PositiveInfinity, maxE = double.NegativeInfinity, asc = 0, desc = 0;
            for (int i = 0; i < n; i++)
            {
                stations[i].ElevationM = eles[i];
                if (eles[i] < minE) minE = eles[i];
                if (eles[i] > maxE) maxE = eles[i];
                if (i > 0)
                {
                    double d = eles[i] - eles[i - 1];
                    if (d > 0) asc += d; else desc += -d;
                }
                int p = Math.Max(0, i - 1);
                int nx = Math.Min(n - 1, i + 1);
                double dd = stations[nx].DistanceM - stations[p].DistanceM;
                stations[i].Grade = dd > 1e-4 ? Math.Clamp((eles[nx] - eles[p]) / dd, -0.30, 0.30) : 0;
            }
            route.MinElevationM = minE;
            route.MaxElevationM = maxE;
            route.TotalAscentM = asc;
            route.TotalDescentM = desc;
            route.OriginLV95.Elevation = stations[0].ElevationM;
            DeduplicateSharedRoadStations(stations);
        }

        return changed;
    }
}
