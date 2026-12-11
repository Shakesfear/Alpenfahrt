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
        double maxLatDistM = 18.0,
        double maxEleDiffM = 8.0,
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
}
