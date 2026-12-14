using System.Buffers.Binary;
using System.Text;
using AlpenRide.Geo;

namespace AlpenRide.Vector;

public static class LandcoverBits
{
    public const byte Forest = 0x01;
    public const byte Water = 0x02;
    public const byte Building = 0x04;
    public const byte RockScree = 0x08;
    public const byte Road = 0x10;
}

public sealed class ProcessedWaterPolygon
{
    public required string WaterClass { get; init; }
    public required List<(double East, double North)> OuterRingLV95 { get; init; }
    public required List<List<(double East, double North)>> HolesLV95 { get; init; }
    public double CentroidEast { get; init; }
    public double CentroidNorth { get; init; }
}

public sealed class ProcessedRoadPolyline
{
    public required byte ClassCode { get; init; }
    public required List<(double East, double North)> PointsLV95 { get; init; }
}

public sealed class ProcessedVectorTile
{
    public required int TileX { get; init; }
    public required int TileY { get; init; }
    public required byte[] Mask256 { get; init; }
    public required List<ProcessedWaterPolygon> WaterPolygons { get; init; }
    public required List<ProcessedRoadPolyline> RoadPolylines { get; init; }
}

/// <summary>
/// Processes official swisstopo `ch.swisstopo.base.vt` z=14 MVT `.pbf` tiles in compiled C#:
/// - Scanline even-odd polygon rasterization & thick line stroking into 256x256 bitmasks
/// - MVT 2.1 MultiPolygon & island-hole water extraction clipped cleanly to tile bounds
/// - Surrounding Swiss road network extraction (`motorway`..`service`, excluding tunnels)
/// - Compact `ARV1` binary packer for single-request zero-overhead browser streaming
/// </summary>
public static class SwissVectorTileProcessor
{
    public const uint MagicArv1 = 0x41525631; // "ARV1"
    public const int MaskSize = 256;
    public const int MvtZoom = 14;

    private static readonly Dictionary<string, byte> RoadClassCodes = new(StringComparer.OrdinalIgnoreCase)
    {
        ["motorway"] = 0,
        ["trunk"] = 1,
        ["primary"] = 2,
        ["secondary"] = 3,
        ["tertiary"] = 4,
        ["minor"] = 5,
        ["residential"] = 5,
        ["unclassified"] = 5,
        ["living_street"] = 5,
        ["service"] = 6,
        ["cycleway"] = 7,
        ["track"] = 8,
    };

    public static ProcessedVectorTile ProcessTile(ReadOnlySpan<byte> pbfData, int tileX, int tileY)
    {
        var layers = MvtDecoder.Decode(pbfData);
        var mask = new byte[MaskSize * MaskSize];
        var waterPolys = new List<ProcessedWaterPolygon>();
        var roadLines = new List<ProcessedRoadPolyline>();

        // 1. Forests
        if (layers.TryGetValue("landcover", out var lc))
        {
            RasterizeLayer(lc, mask, LandcoverBits.Forest, p =>
            {
                var cls = GetStringProp(p, "class");
                return cls is "wood" or "forest" or "woodland";
            }, strokeRadius: 0);

            RasterizeLayer(lc, mask, LandcoverBits.RockScree, p =>
            {
                var cls = GetStringProp(p, "class");
                return cls is "rock" or "scree" or "glacier" or "ice";
            }, strokeRadius: 0);
        }

        // 2. Scree
        if (layers.TryGetValue("scree", out var scree))
            RasterizeLayer(scree, mask, LandcoverBits.RockScree, null, strokeRadius: 0);

        // 3. Water & Waterways + 3D Water Polygons
        if (layers.TryGetValue("water", out var water))
        {
            RasterizeLayer(water, mask, LandcoverBits.Water, null, strokeRadius: 0);
            ExtractWaterPolygons(water, tileX, tileY, waterPolys);
        }
        if (layers.TryGetValue("waterway", out var waterway))
            RasterizeLayer(waterway, mask, LandcoverBits.Water, null, strokeRadius: 1);

        // 4. Buildings
        if (layers.TryGetValue("building", out var building))
            RasterizeLayer(building, mask, LandcoverBits.Building, null, strokeRadius: 0);

        // 5. Roads + Surrounding Road Network Polylines
        if (layers.TryGetValue("transportation", out var trans))
        {
            RasterizeLayer(trans, mask, LandcoverBits.Road, null, strokeRadius: 1);
            ExtractRoadPolylines(trans, tileX, tileY, roadLines);
        }

        return new ProcessedVectorTile
        {
            TileX = tileX,
            TileY = tileY,
            Mask256 = mask,
            WaterPolygons = waterPolys,
            RoadPolylines = roadLines,
        };
    }

    /// <summary>
    /// Packs an entire route's processed MVT tiles into a single compact `ARV1` binary buffer:
    /// Header (16 bytes): magic("ARV1"), tileCount, waterPolyCount, roadPolylineCount
    /// Section 1: [int32 tx, int32 ty, byte[65536] mask] * tileCount
    /// Section 2: [byte classLen, utf8 class, uint16 outerCount, (float64 e, float64 n)*outer, uint16 holeCount, (uint16 hLen, (float64 e, float64 n)*hLen)*holeCount] * waterCount
    /// Section 3: [byte classCode, uint16 ptCount, (float64 e, float64 n)*ptCount] * roadCount
    /// </summary>
    public static byte[] PackRouteVectorBundle(IReadOnlyList<ProcessedVectorTile> tiles)
    {
        var allWater = new List<ProcessedWaterPolygon>(256);
        var allRoads = new List<ProcessedRoadPolyline>(2048);

        foreach (var t in tiles)
        {
            foreach (var w in t.WaterPolygons)
            {
                if (allWater.Count >= 1500) break;
                allWater.Add(w);
            }
            foreach (var r in t.RoadPolylines)
            {
                if (allRoads.Count >= 24000) break;
                allRoads.Add(r);
            }
        }

        using var ms = new MemoryStream(tiles.Count * 65544 + allWater.Count * 512 + allRoads.Count * 128 + 64);
        using var bw = new BinaryWriter(ms, Encoding.UTF8, leaveOpen: true);

        bw.Write(MagicArv1);
        bw.Write((uint)tiles.Count);
        bw.Write((uint)allWater.Count);
        bw.Write((uint)allRoads.Count);

        foreach (var t in tiles)
        {
            bw.Write(t.TileX);
            bw.Write(t.TileY);
            bw.Write(t.Mask256);
        }

        foreach (var w in allWater)
        {
            var clsBytes = Encoding.UTF8.GetBytes(w.WaterClass);
            bw.Write((byte)Math.Min(255, clsBytes.Length));
            bw.Write(clsBytes, 0, Math.Min(255, clsBytes.Length));
            bw.Write((ushort)Math.Min(ushort.MaxValue, w.OuterRingLV95.Count));
            for (int i = 0; i < Math.Min(ushort.MaxValue, w.OuterRingLV95.Count); i++)
            {
                bw.Write(w.OuterRingLV95[i].East);
                bw.Write(w.OuterRingLV95[i].North);
            }
            bw.Write((ushort)Math.Min(ushort.MaxValue, w.HolesLV95.Count));
            for (int h = 0; h < Math.Min(ushort.MaxValue, w.HolesLV95.Count); h++)
            {
                var hole = w.HolesLV95[h];
                bw.Write((ushort)Math.Min(ushort.MaxValue, hole.Count));
                for (int i = 0; i < Math.Min(ushort.MaxValue, hole.Count); i++)
                {
                    bw.Write(hole[i].East);
                    bw.Write(hole[i].North);
                }
            }
        }

        foreach (var r in allRoads)
        {
            bw.Write(r.ClassCode);
            bw.Write((ushort)Math.Min(ushort.MaxValue, r.PointsLV95.Count));
            for (int i = 0; i < Math.Min(ushort.MaxValue, r.PointsLV95.Count); i++)
            {
                bw.Write(r.PointsLV95[i].East);
                bw.Write(r.PointsLV95[i].North);
            }
        }

        bw.Flush();
        return ms.ToArray();
    }

    private static string GetStringProp(Dictionary<string, object?> props, string key) =>
        props.TryGetValue(key, out var val) && val is string s ? s.ToLowerInvariant() : string.Empty;

    private static void RasterizeLayer(
        MvtLayer layer,
        byte[] mask,
        byte bit,
        Func<Dictionary<string, object?>, bool>? filter,
        int strokeRadius)
    {
        double scale = (double)MaskSize / Math.Max(1, layer.Extent);
        var xs = new List<double>(32);

        foreach (var feat in layer.Features)
        {
            if (filter != null && !filter(feat.Properties)) continue;
            if (feat.Geometry.Count == 0) continue;

            if (strokeRadius > 0 || feat.Type == MvtGeomType.LineString)
            {
                foreach (var line in feat.Geometry)
                {
                    for (int p = 0; p + 1 < line.Count; p++)
                    {
                        int x0 = (int)Math.Round(line[p].X * scale);
                        int y0 = (int)Math.Round(line[p].Y * scale);
                        int x1 = (int)Math.Round(line[p + 1].X * scale);
                        int y1 = (int)Math.Round(line[p + 1].Y * scale);
                        StrokeLine(mask, bit, x0, y0, x1, y1, Math.Max(1, strokeRadius));
                    }
                }
            }
            else if (feat.Type == MvtGeomType.Polygon)
            {
                // Even-odd scanline fill across all rings (outer + holes) of this polygon feature
                int minY = MaskSize, maxY = -1;
                foreach (var ring in feat.Geometry)
                {
                    foreach (var pt in ring)
                    {
                        int sy = (int)Math.Floor(pt.Y * scale);
                        if (sy < minY) minY = sy;
                        if (sy > maxY) maxY = sy;
                    }
                }
                minY = Math.Clamp(minY, 0, MaskSize - 1);
                maxY = Math.Clamp(maxY, 0, MaskSize - 1);

                for (int y = minY; y <= maxY; y++)
                {
                    double scanY = y + 0.5;
                    xs.Clear();
                    foreach (var ring in feat.Geometry)
                    {
                        int rc = ring.Count;
                        for (int i = 0; i < rc; i++)
                        {
                            var a = ring[i];
                            var b = ring[(i + 1) % rc];
                            double ay = a.Y * scale;
                            double by = b.Y * scale;
                            if ((ay <= scanY && by > scanY) || (by <= scanY && ay > scanY))
                            {
                                double ax = a.X * scale;
                                double bx = b.X * scale;
                                double ix = ax + (scanY - ay) / (by - ay) * (bx - ax);
                                xs.Add(ix);
                            }
                        }
                    }
                    if (xs.Count < 2) continue;
                    xs.Sort();
                    int rowOff = y * MaskSize;
                    for (int k = 0; k + 1 < xs.Count; k += 2)
                    {
                        int xStart = Math.Clamp((int)Math.Ceiling(xs[k] - 0.5), 0, MaskSize - 1);
                        int xEnd = Math.Clamp((int)Math.Floor(xs[k + 1] - 0.5), 0, MaskSize - 1);
                        for (int x = xStart; x <= xEnd; x++)
                            mask[rowOff + x] |= bit;
                    }
                }
            }
        }
    }

    private static void StrokeLine(byte[] mask, byte bit, int x0, int y0, int x1, int y1, int radius)
    {
        int dx = Math.Abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
        int dy = -Math.Abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
        int err = dx + dy;
        int maxSteps = Math.Abs(x1 - x0) + Math.Abs(y1 - y0) + 4;
        for (int s = 0; s < maxSteps; s++)
        {
            for (int oy = -radius; oy <= radius; oy++)
            {
                int py = y0 + oy;
                if ((uint)py >= MaskSize) continue;
                int rowOff = py * MaskSize;
                for (int ox = -radius; ox <= radius; ox++)
                {
                    int px = x0 + ox;
                    if ((uint)px < MaskSize) mask[rowOff + px] |= bit;
                }
            }
            if (x0 == x1 && y0 == y1) break;
            int e2 = 2 * err;
            if (e2 >= dy) { err += dy; x0 += sx; }
            if (e2 <= dx) { err += dx; y0 += sy; }
        }
    }

    private static void ExtractWaterPolygons(MvtLayer water, int tileX, int tileY, List<ProcessedWaterPolygon> output)
    {
        double extent = water.Extent;
        foreach (var feat in water.Features)
        {
            if (feat.Type != MvtGeomType.Polygon) continue;
            var cls = GetStringProp(feat.Properties, "class");
            if (string.IsNullOrEmpty(cls)) cls = "lake";
            if (cls == "pool") continue; // Skip tiny backyard swimming pools

            ProcessedWaterPolygon? current = null;
            foreach (var rawRing in feat.Geometry)
            {
                if (rawRing.Count < 4) continue;
                double area2 = RingSignedArea2(rawRing);
                if (Math.Abs(area2) < 48.0) continue;

                if (area2 < 0)
                {
                    var clipped = ClipPolygonToSquare(rawRing, extent, pad: 2.0);
                    if (clipped.Count < 3 || Math.Abs(RingSignedArea2(clipped)) < 48.0)
                    {
                        current = null;
                        continue;
                    }
                    var ringLV = ToLV95Ring(clipped, tileX, tileY, extent, out double cE, out double cN);
                    if (ringLV.Count < 3) { current = null; continue; }

                    current = new ProcessedWaterPolygon
                    {
                        WaterClass = cls,
                        OuterRingLV95 = ringLV,
                        HolesLV95 = new List<List<(double, double)>>(),
                        CentroidEast = cE,
                        CentroidNorth = cN,
                    };
                    output.Add(current);
                }
                else if (current != null)
                {
                    var clippedHole = ClipPolygonToSquare(rawRing, extent, pad: 0.0);
                    if (clippedHole.Count >= 3 && Math.Abs(RingSignedArea2(clippedHole)) >= 48.0)
                    {
                        var holeLV = ToLV95Ring(clippedHole, tileX, tileY, extent, out _, out _);
                        if (holeLV.Count >= 3) current.HolesLV95.Add(holeLV);
                    }
                }
            }
        }
    }

    private static void ExtractRoadPolylines(MvtLayer trans, int tileX, int tileY, List<ProcessedRoadPolyline> output)
    {
        double extent = trans.Extent;
        foreach (var feat in trans.Features)
        {
            if (feat.Type != MvtGeomType.LineString) continue;
            if (GetStringProp(feat.Properties, "brunnel") == "tunnel") continue;
            var cls = GetStringProp(feat.Properties, "class");
            var sub = GetStringProp(feat.Properties, "subclass");
            var surf = GetStringProp(feat.Properties, "surface");
            var sac = GetStringProp(feat.Properties, "sac_scale");
            if (sub == "steps") continue;
            bool isSteepHiking = sac.Contains("mountain", StringComparison.Ordinal) || sac.Contains("alpine", StringComparison.Ordinal);
            bool isUnpaved = surf is "unpaved" or "gravel" or "dirt" or "ground" or "compacted" or "fine_gravel" or "grass" or "sand";

            byte code;
            if (cls == "track")
            {
                if (isSteepHiking) continue;
                code = isUnpaved ? (byte)9 : (byte)8;
            }
            else if (cls is "footway" or "path" or "cycleway")
            {
                // Skip steep alpine hiking trails (mountain/alpine sac_scale), keep Swiss bike paths (Radwege) & valley gravel tracks!
                if (isSteepHiking) continue;
                code = isUnpaved ? (byte)9 : (byte)7;
            }
            else if (RoadClassCodes.TryGetValue(cls, out byte mapped))
            {
                code = (mapped >= 5 && isUnpaved) ? (byte)9 : mapped;
            }
            else
            {
                continue;
            }

            foreach (var line in feat.Geometry)
            {
                if (line.Count < 2) continue;
                // Clip LineString segments cleanly to [0..extent] so MVT tile overlap buffers never emit double roads!
                var currentRun = new List<(double East, double North)>(line.Count);
                for (int p = 0; p < line.Count - 1; p++)
                {
                    if (!ClipSegmentToSquare(line[p].X, line[p].Y, line[p + 1].X, line[p + 1].Y, extent,
                        out double cx0, out double cy0, out double cx1, out double cy1))
                    {
                        if (currentRun.Count >= 2)
                            output.Add(new ProcessedRoadPolyline { ClassCode = code, PointsLV95 = currentRun });
                        currentRun = new List<(double East, double North)>(8);
                        continue;
                    }

                    var (lat0, lon0) = MercatorPixelToWgs84(tileX, tileY, MvtZoom, cx0, cy0, extent);
                    var lv0 = SwissCoordinates.Wgs84ToLV95(lat0, lon0, 0);
                    var (lat1, lon1) = MercatorPixelToWgs84(tileX, tileY, MvtZoom, cx1, cy1, extent);
                    var lv1 = SwissCoordinates.Wgs84ToLV95(lat1, lon1, 0);

                    if (currentRun.Count == 0)
                    {
                        currentRun.Add((lv0.East, lv0.North));
                    }
                    else if (double.Hypot(lv0.East - currentRun[^1].East, lv0.North - currentRun[^1].North) > 1.5)
                    {
                        if (currentRun.Count >= 2)
                            output.Add(new ProcessedRoadPolyline { ClassCode = code, PointsLV95 = currentRun });
                        currentRun = new List<(double East, double North)>(8) { (lv0.East, lv0.North) };
                    }

                    if (double.Hypot(lv1.East - currentRun[^1].East, lv1.North - currentRun[^1].North) > 0.8)
                        currentRun.Add((lv1.East, lv1.North));
                }
                if (currentRun.Count >= 2)
                    output.Add(new ProcessedRoadPolyline { ClassCode = code, PointsLV95 = currentRun });
            }
        }
    }

    /// <summary>Liang-Barsky 2D segment clipper to [0..extent] x [0..extent] removing MVT buffer duplicates.</summary>
    private static bool ClipSegmentToSquare(
        double x0, double y0, double x1, double y1, double extent,
        out double ox0, out double oy0, out double ox1, out double oy1)
    {
        double dx = x1 - x0;
        double dy = y1 - y0;
        double t0 = 0.0, t1 = 1.0;

        static bool ClipTest(double p, double q, ref double u0, ref double u1)
        {
            if (Math.Abs(p) < 1e-9) return q >= 0;
            double r = q / p;
            if (p < 0) { if (r > u1) return false; if (r > u0) u0 = r; }
            else { if (r < u0) return false; if (r < u1) u1 = r; }
            return true;
        }

        if (!ClipTest(-dx, x0, ref t0, ref t1) ||
            !ClipTest(dx, extent - x0, ref t0, ref t1) ||
            !ClipTest(-dy, y0, ref t0, ref t1) ||
            !ClipTest(dy, extent - y0, ref t0, ref t1))
        {
            ox0 = oy0 = ox1 = oy1 = 0;
            return false;
        }

        ox0 = x0 + t0 * dx;
        oy0 = y0 + t0 * dy;
        ox1 = x0 + t1 * dx;
        oy1 = y0 + t1 * dy;
        return double.Hypot(ox1 - ox0, oy1 - oy0) > 0.5;
    }

    private static List<(double East, double North)> ToLV95Ring(
        List<(double X, double Y)> ring,
        int tileX,
        int tileY,
        double extent,
        out double centroidE,
        out double centroidN)
    {
        var outRing = new List<(double East, double North)>(ring.Count);
        double sumE = 0, sumN = 0;
        foreach (var (px, py) in ring)
        {
            var (lat, lon) = MercatorPixelToWgs84(tileX, tileY, MvtZoom, px, py, extent);
            var lv = SwissCoordinates.Wgs84ToLV95(lat, lon, 0);
            outRing.Add((lv.East, lv.North));
            sumE += lv.East;
            sumN += lv.North;
        }
        centroidE = outRing.Count > 0 ? sumE / outRing.Count : 0;
        centroidN = outRing.Count > 0 ? sumN / outRing.Count : 0;
        return outRing;
    }

    private static (double Lat, double Lon) MercatorPixelToWgs84(
        int tileX, int tileY, int z, double px, double py, double extent)
    {
        double n = Math.Pow(2.0, z);
        double tx = tileX + px / extent;
        double ty = tileY + py / extent;
        double lon = (tx / n) * 360.0 - 180.0;
        double mercN = Math.PI - (2.0 * Math.PI * ty) / n;
        double lat = (180.0 / Math.PI) * Math.Atan(0.5 * (Math.Exp(mercN) - Math.Exp(-mercN)));
        return (lat, lon);
    }

    private static double RingSignedArea2(List<MvtPoint> ring)
    {
        double sum = 0;
        for (int i = 0; i < ring.Count; i++)
        {
            var a = ring[i];
            var b = ring[(i + 1) % ring.Count];
            sum += (double)(b.X - a.X) * (b.Y + a.Y);
        }
        return sum;
    }

    private static double RingSignedArea2(List<(double X, double Y)> ring)
    {
        double sum = 0;
        for (int i = 0; i < ring.Count; i++)
        {
            var a = ring[i];
            var b = ring[(i + 1) % ring.Count];
            sum += (b.X - a.X) * (b.Y + a.Y);
        }
        return sum;
    }

    private static List<(double X, double Y)> ClipPolygonToSquare(List<MvtPoint> ring, double extent, double pad)
    {
        var pts = new List<(double X, double Y)>(ring.Count);
        foreach (var p in ring) pts.Add((p.X, p.Y));
        if (pts.Count > 1 && pts[0] == pts[^1]) pts.RemoveAt(pts.Count - 1);
        if (pts.Count < 3) return [];

        double minB = -pad;
        double maxB = extent + pad;

        static List<(double X, double Y)> ClipEdge(
            List<(double X, double Y)> input,
            Func<(double X, double Y), bool> inside,
            Func<(double X, double Y), (double X, double Y), (double X, double Y)> intersect)
        {
            if (input.Count == 0) return input;
            var output = new List<(double X, double Y)>(input.Count + 2);
            var prev = input[^1];
            bool prevIn = inside(prev);
            foreach (var curr in input)
            {
                bool currIn = inside(curr);
                if (currIn)
                {
                    if (!prevIn) output.Add(intersect(prev, curr));
                    output.Add(curr);
                }
                else if (prevIn)
                {
                    output.Add(intersect(prev, curr));
                }
                prev = curr;
                prevIn = currIn;
            }
            return output;
        }

        pts = ClipEdge(pts, p => p.X >= minB, (a, b) =>
        {
            double t = (minB - a.X) / (Math.Abs(b.X - a.X) > 1e-9 ? b.X - a.X : 1e-9);
            return (minB, a.Y + t * (b.Y - a.Y));
        });
        pts = ClipEdge(pts, p => p.X <= maxB, (a, b) =>
        {
            double t = (maxB - a.X) / (Math.Abs(b.X - a.X) > 1e-9 ? b.X - a.X : 1e-9);
            return (maxB, a.Y + t * (b.Y - a.Y));
        });
        pts = ClipEdge(pts, p => p.Y >= minB, (a, b) =>
        {
            double t = (minB - a.Y) / (Math.Abs(b.Y - a.Y) > 1e-9 ? b.Y - a.Y : 1e-9);
            return (a.X + t * (b.X - a.X), minB);
        });
        pts = ClipEdge(pts, p => p.Y <= maxB, (a, b) =>
        {
            double t = (maxB - a.Y) / (Math.Abs(b.Y - a.Y) > 1e-9 ? b.Y - a.Y : 1e-9);
            return (a.X + t * (b.X - a.X), maxB);
        });

        var clean = new List<(double X, double Y)>(pts.Count);
        foreach (var p in pts)
        {
            if (clean.Count == 0 || Math.Abs(p.X - clean[^1].X) > 1e-4 || Math.Abs(p.Y - clean[^1].Y) > 1e-4)
                clean.Add(p);
        }
        if (clean.Count >= 2 && Math.Abs(clean[0].X - clean[^1].X) <= 1e-4 && Math.Abs(clean[0].Y - clean[^1].Y) <= 1e-4)
            clean.RemoveAt(clean.Count - 1);

        return clean.Count >= 3 ? clean : [];
    }
}
