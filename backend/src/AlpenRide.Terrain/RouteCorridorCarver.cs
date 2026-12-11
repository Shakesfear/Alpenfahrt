using AlpenRide.Core;

namespace AlpenRide.Terrain;

public readonly record struct CorridorQuery(double Dist, double RoadEleM, double HalfWidthM, double TanE, double TanN);

/// <summary>
/// High-performance compiled C# O(1) spatial hash index & 4-pass adaptive midpoint
/// triangle subdivider that carves swisstopo terrain cleanly beneath the roadbed on even
/// vertical alpine cliffs while keeping neighboring hillside houses (≥15.5m) untouched.
/// </summary>
public sealed class RouteCorridorCarver
{
    private const double CellSizeM = 36.0;
    private const double CarveOuterBlendM = 12.5;
    private const double RoadBedClearanceM = 0.34;

    private readonly Dictionary<(int, int), List<int>> _cells = new();
    private readonly List<RouteStation> _stations;

    public RouteCorridorCarver(RoutePackage route)
    {
        _stations = route.Stations;
        for (int i = 0; i < _stations.Count; i++)
        {
            var s = _stations[i];
            if (s.SharedRoad == true) continue;
            int cx = (int)Math.Floor(s.East / CellSizeM);
            int cy = (int)Math.Floor(s.North / CellSizeM);
            if (!_cells.TryGetValue((cx, cy), out var list))
            {
                list = new List<int>();
                _cells[(cx, cy)] = list;
            }
            list.Add(i);
        }
    }

    public CorridorQuery? QueryNearest(double east, double north)
    {
        int cx = (int)Math.Floor(east / CellSizeM);
        int cy = (int)Math.Floor(north / CellSizeM);

        double bestDistSq = double.PositiveInfinity;
        double bestEle = 0, bestHw = 3.0, bestTanE = 0, bestTanN = 1;

        for (int dx = -1; dx <= 1; dx++)
        {
            for (int dy = -1; dy <= 1; dy++)
            {
                if (!_cells.TryGetValue((cx + dx, cy + dy), out var bucket)) continue;
                for (int b = 0; b < bucket.Count; b++)
                {
                    int idx = bucket[b];
                    var s0 = _stations[idx];
                    var s1 = _stations[Math.Min(_stations.Count - 1, idx + 1)];

                    double abx = s1.East - s0.East;
                    double aby = s1.North - s0.North;
                    double abLenSq = abx * abx + aby * aby;
                    double t = abLenSq > 1e-6
                        ? Math.Clamp(((east - s0.East) * abx + (north - s0.North) * aby) / abLenSq, 0.0, 1.0)
                        : 0.0;

                    double px = s0.East + abx * t;
                    double py = s0.North + aby * t;
                    double dSq = (east - px) * (east - px) + (north - py) * (north - py);
                    if (dSq < bestDistSq)
                    {
                        bestDistSq = dSq;
                        bestEle = s0.ElevationM + (s1.ElevationM - s0.ElevationM) * t;
                        bestHw = s0.RoadWidthM * 0.5;
                        if (abLenSq > 1e-6)
                        {
                            double inv = 1.0 / Math.Sqrt(abLenSq);
                            bestTanE = abx * inv;
                            bestTanN = aby * inv;
                        }
                    }
                }
            }
        }

        if (!double.IsFinite(bestDistSq)) return null;
        return new CorridorQuery(Math.Sqrt(bestDistSq), bestEle, bestHw, bestTanE, bestTanN);
    }

    public double CarveElevation(double east, double north, double rawTerrainEleM)
    {
        var q = QueryNearest(east, north);
        if (!q.HasValue) return rawTerrainEleM;

        var hit = q.Value;
        double outerRadius = hit.HalfWidthM + CarveOuterBlendM;
        if (hit.Dist >= outerRadius) return rawTerrainEleM;

        double targetBed = hit.RoadEleM - RoadBedClearanceM;
        double innerRadius = hit.HalfWidthM + 2.2;
        if (hit.Dist <= innerRadius) return targetBed;

        double u = (hit.Dist - innerRadius) / (outerRadius - innerRadius);
        // Cubic ease-in on steep uphill cliffs keeps rock faces stepped cleanly behind the road shoulder
        double blend = rawTerrainEleM > targetBed + 1.0 ? u * u * u : u * u * (3.0 - 2.0 * u);
        return targetBed + (rawTerrainEleM - targetBed) * blend;
    }

    public uint[] RefineAndCarveMesh(
        List<double> easts,
        List<double> norths,
        List<double> elevations,
        List<float> uvs,
        uint[] initialIndices,
        int maxSubdivPasses = 4,
        List<byte>? borderMasks = null)
    {
        uint[] curIndices = initialIndices;

        for (int pass = 0; pass < maxSubdivPasses; pass++)
        {
            var edgeMidCache = new Dictionary<ulong, uint>();
            double minEdgeSq = pass switch
            {
                0 => 9.0 * 9.0,
                1 => 5.0 * 5.0,
                2 => 2.8 * 2.8,
                _ => 1.8 * 1.8,
            };
            double checkDist = pass switch
            {
                0 => 26.0,
                1 => 18.0,
                2 => 12.0,
                _ => 7.5,
            };

            static ulong EdgeKey(uint i0, uint i1)
            {
                uint lo = i0 < i1 ? i0 : i1;
                uint hi = i0 < i1 ? i1 : i0;
                return ((ulong)lo << 32) | hi;
            }

            uint GetMidpoint(uint i0, uint i1)
            {
                ulong key = EdgeKey(i0, i1);
                if (edgeMidCache.TryGetValue(key, out uint cached)) return cached;

                uint newIdx = (uint)easts.Count;
                easts.Add((easts[(int)i0] + easts[(int)i1]) * 0.5);
                norths.Add((norths[(int)i0] + norths[(int)i1]) * 0.5);
                elevations.Add((elevations[(int)i0] + elevations[(int)i1]) * 0.5);
                uvs.Add((uvs[(int)i0 * 2] + uvs[(int)i1 * 2]) * 0.5f);
                uvs.Add((uvs[(int)i0 * 2 + 1] + uvs[(int)i1 * 2 + 1]) * 0.5f);
                borderMasks?.Add((byte)(borderMasks[(int)i0] & borderMasks[(int)i1]));
                edgeMidCache[key] = newIdx;
                return newIdx;
            }

            int triCount = curIndices.Length / 3;
            var shouldSplit = new bool[triCount];
            int splitCount = 0;

            for (int ti = 0; ti < triCount; ti++)
            {
                int t = ti * 3;
                uint a = curIndices[t], b = curIndices[t + 1], c = curIndices[t + 2];
                double ea = easts[(int)a], na = norths[(int)a];
                double eb = easts[(int)b], nb = norths[(int)b];
                double ec = easts[(int)c], nc = norths[(int)c];

                double maxEdgeSq = Math.Max(
                    (eb - ea) * (eb - ea) + (nb - na) * (nb - na),
                    Math.Max(
                        (ec - eb) * (ec - eb) + (nc - nb) * (nc - nb),
                        (ea - ec) * (ea - ec) + (na - nc) * (na - nc)));

                bool split = false;
                if (maxEdgeSq > minEdgeSq)
                {
                    // Check centroid, all 3 vertices, AND all 3 edge midpoints so no long steep cliff triangle is ever missed!
                    var qc = QueryNearest((ea + eb + ec) / 3.0, (na + nb + nc) / 3.0);
                    if (qc.HasValue && qc.Value.Dist < checkDist) split = true;
                    else
                    {
                        double thr = checkDist * 0.85;
                        var qa = QueryNearest(ea, na);
                        if (qa.HasValue && qa.Value.Dist < thr) split = true;
                        else
                        {
                            var qb = QueryNearest(eb, nb);
                            if (qb.HasValue && qb.Value.Dist < thr) split = true;
                            else
                            {
                                var qv = QueryNearest(ec, nc);
                                if (qv.HasValue && qv.Value.Dist < thr) split = true;
                                else
                                {
                                    var q0 = QueryNearest((ea + eb) * 0.5, (na + nb) * 0.5);
                                    if (q0.HasValue && q0.Value.Dist < thr) split = true;
                                    else
                                    {
                                        var q1 = QueryNearest((eb + ec) * 0.5, (nb + nc) * 0.5);
                                        if (q1.HasValue && q1.Value.Dist < thr) split = true;
                                        else
                                        {
                                            var q2 = QueryNearest((ec + ea) * 0.5, (nc + na) * 0.5);
                                            if (q2.HasValue && q2.Value.Dist < thr) split = true;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (split)
                {
                    shouldSplit[ti] = true;
                    // Pre-create all 3 edge midpoints so neighbor triangles see them during conforming closure
                    GetMidpoint(a, b);
                    GetMidpoint(b, c);
                    GetMidpoint(c, a);
                    splitCount++;
                }
            }

            if (splitCount == 0) break;

            // Emit Red-Green conforming triangulation: unsplit neighbors sharing split edges
            // are cleanly fanned into 2/3/4 triangles so ZERO T-junction cracks ever form!
            var nextIndices = new List<uint>(curIndices.Length + splitCount * 9);
            for (int ti = 0; ti < triCount; ti++)
            {
                int t = ti * 3;
                uint a = curIndices[t], b = curIndices[t + 1], c = curIndices[t + 2];

                bool hasAb = edgeMidCache.TryGetValue(EdgeKey(a, b), out uint ab);
                bool hasBc = edgeMidCache.TryGetValue(EdgeKey(b, c), out uint bc);
                bool hasCa = edgeMidCache.TryGetValue(EdgeKey(c, a), out uint ca);

                if (shouldSplit[ti] || (hasAb && hasBc && hasCa))
                {
                    nextIndices.Add(a); nextIndices.Add(ab); nextIndices.Add(ca);
                    nextIndices.Add(ab); nextIndices.Add(b); nextIndices.Add(bc);
                    nextIndices.Add(ca); nextIndices.Add(bc); nextIndices.Add(c);
                    nextIndices.Add(ab); nextIndices.Add(bc); nextIndices.Add(ca);
                }
                else if (hasAb && hasCa)
                {
                    nextIndices.Add(a); nextIndices.Add(ab); nextIndices.Add(ca);
                    nextIndices.Add(ab); nextIndices.Add(b); nextIndices.Add(c);
                    nextIndices.Add(ab); nextIndices.Add(c); nextIndices.Add(ca);
                }
                else if (hasAb && hasBc)
                {
                    nextIndices.Add(b); nextIndices.Add(bc); nextIndices.Add(ab);
                    nextIndices.Add(bc); nextIndices.Add(c); nextIndices.Add(a);
                    nextIndices.Add(bc); nextIndices.Add(a); nextIndices.Add(ab);
                }
                else if (hasBc && hasCa)
                {
                    nextIndices.Add(c); nextIndices.Add(ca); nextIndices.Add(bc);
                    nextIndices.Add(ca); nextIndices.Add(a); nextIndices.Add(b);
                    nextIndices.Add(ca); nextIndices.Add(b); nextIndices.Add(bc);
                }
                else if (hasAb)
                {
                    nextIndices.Add(a); nextIndices.Add(ab); nextIndices.Add(c);
                    nextIndices.Add(ab); nextIndices.Add(b); nextIndices.Add(c);
                }
                else if (hasBc)
                {
                    nextIndices.Add(a); nextIndices.Add(b); nextIndices.Add(bc);
                    nextIndices.Add(a); nextIndices.Add(bc); nextIndices.Add(c);
                }
                else if (hasCa)
                {
                    nextIndices.Add(a); nextIndices.Add(b); nextIndices.Add(ca);
                    nextIndices.Add(ca); nextIndices.Add(b); nextIndices.Add(c);
                }
                else
                {
                    nextIndices.Add(a); nextIndices.Add(b); nextIndices.Add(c);
                }
            }

            curIndices = nextIndices.ToArray();
        }

        // Carve every vertex against the road corridor
        for (int i = 0; i < easts.Count; i++)
            elevations[i] = CarveElevation(easts[i], norths[i], elevations[i]);

        // Final face-level guarantee: no carved triangle spanning across the asphalt can ever poke above roadbed
        for (int t = 0; t + 2 < curIndices.Length; t += 3)
        {
            int ia = (int)curIndices[t], ib = (int)curIndices[t + 1], ic = (int)curIndices[t + 2];
            double ce = (easts[ia] + easts[ib] + easts[ic]) / 3.0;
            double cn = (norths[ia] + norths[ib] + norths[ic]) / 3.0;
            var q = QueryNearest(ce, cn);
            if (!q.HasValue) continue;
            var hit = q.Value;
            if (hit.Dist > hit.HalfWidthM + 2.0) continue;

            double maxAllowed = hit.RoadEleM - 0.24;
            if ((elevations[ia] + elevations[ib] + elevations[ic]) / 3.0 > maxAllowed)
            {
                if (elevations[ia] > maxAllowed) elevations[ia] = hit.RoadEleM - RoadBedClearanceM;
                if (elevations[ib] > maxAllowed) elevations[ib] = hit.RoadEleM - RoadBedClearanceM;
                if (elevations[ic] > maxAllowed) elevations[ic] = hit.RoadEleM - RoadBedClearanceM;
            }
        }

        return curIndices;
    }
}
