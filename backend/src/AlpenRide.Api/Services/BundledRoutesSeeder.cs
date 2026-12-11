using AlpenRide.Core;
using AlpenRide.Geo;

namespace AlpenRide.Api.Services;

public static class BundledRoutesSeeder
{
    private sealed record SegmentOverride(
        double StartFrac,
        double EndFrac,
        string? Surface = null,
        string? Structure = null,
        double? RoadWidthM = null,
        string? PlaceName = null);

    private sealed record BundledSpec(
        string Id,
        string Name,
        string Region,
        string Description,
        string DefaultSurface,
        double DefaultRoadWidthM,
        RawGpxPoint[] Waypoints,
        SegmentOverride[] Overrides);

    private static readonly BundledSpec[] Specs =
    [
        new(
            "swiss-gotthard-tremola",
            "St. Gotthard Pass — Via Tremola",
            "Ticino (Airolo → Passo del San Gottardo)",
            "Historic 19th-century alpine monument road featuring 24 iconic granite cobblestone hairpins and stone galleries climbing to 2,091 m.",
            "asphalt",
            4.8,
            [
                new(46.5286, 8.6095, 1175),
                new(46.5356, 8.5948, 1320),
                new(46.5435, 8.5778, 1560),
                new(46.5494, 8.5765, 1805),
                new(46.5564, 8.5665, 2091),
            ],
            [
                new(0.0, 0.25, PlaceName: "Airolo — Strada del Gottardo"),
                new(0.25, 0.36, Structure: "gallery", PlaceName: "Motto Bartola Gallery"),
                new(0.36, 0.92, Surface: "cobblestone", RoadWidthM: 4.2, PlaceName: "Via Tremola — Historic Cobbles"),
                new(0.92, 1.0, Surface: "cobblestone", PlaceName: "Passo del San Gottardo (2,091 m)"),
            ]),
        new(
            "swiss-furka-east",
            "Furka Pass — East Ascent (Realp)",
            "Uri / Valais (Realp → Furkapass)",
            "Dramatic high-alpine climb from Realp past Tiefenbach and sweeping hairpins to 2,429 m.",
            "asphalt",
            6.0,
            [
                new(46.5992, 8.5028, 1538),
                new(46.5882, 8.4720, 1860),
                new(46.5786, 8.4450, 2145),
                new(46.5726, 8.4152, 2429),
            ],
            [
                new(0.0, 0.3, PlaceName: "Realp — Furkastrasse"),
                new(0.3, 0.65, PlaceName: "Tiefenbach"),
                new(0.65, 1.0, PlaceName: "Furkapass (2,429 m)"),
            ]),
        new(
            "swiss-albula-bergun",
            "Albulapass — Bergün to Summit",
            "Graubünden (Bergün → Preda → Albulapass)",
            "Scenic Grisons pass beside the UNESCO Albula railway viaducts, larch forests, and turquoise Palpuognasee.",
            "asphalt",
            5.4,
            [
                new(46.6298, 9.7462, 1367),
                new(46.5880, 9.7760, 1789),
                new(46.5823, 9.8378, 2312),
            ],
            [
                new(0.0, 0.4, PlaceName: "Bergün / Bravuogn"),
                new(0.4, 0.7, PlaceName: "Preda — Palpuognasee"),
                new(0.7, 1.0, PlaceName: "Albulapass (2,312 m)"),
            ]),
        new(
            "swiss-susten-east",
            "Susten Pass — East Ascent (Wassen)",
            "Uri (Wassen → Sustenpass)",
            "Steady engineered Swiss alpine pass with stone bridges, rock tunnels, and glacier views climbing to 2,224 m.",
            "asphalt",
            6.4,
            [
                new(46.7072, 8.6004, 930),
                new(46.7222, 8.5560, 1420),
                new(46.7374, 8.5130, 1850),
                new(46.7294, 8.4468, 2224),
            ],
            [
                new(0.0, 0.25, PlaceName: "Wassen — Sustenstrasse"),
                new(0.38, 0.42, Structure: "bridge", PlaceName: "Meienreuss Bridge"),
                new(0.86, 0.91, Structure: "tunnel", PlaceName: "Susten Summit Tunnel"),
                new(0.91, 1.0, PlaceName: "Sustenpass (2,224 m)"),
            ]),
    ];

    public static void SeedIfMissing(AppDatabase db)
    {
        var existingIds = db.ListRoutes().Select(r => r.Id).ToHashSet(StringComparer.Ordinal);
        foreach (var spec in Specs)
        {
            if (existingIds.Contains(spec.Id)) continue;
            var pkg = GpxAndRouteBuilder.BuildRoutePackage(
                new ParsedGpx(spec.Name, spec.Description, spec.Waypoints.ToList()),
                id: spec.Id,
                nameOverride: spec.Name,
                region: spec.Region,
                stationSpacingM: 10.0,
                defaultRoadWidthM: spec.DefaultRoadWidthM,
                defaultSurface: spec.DefaultSurface);

            double total = Math.Max(1.0, pkg.TotalDistanceM);
            foreach (var st in pkg.Stations)
            {
                double frac = st.DistanceM / total;
                foreach (var ov in spec.Overrides)
                {
                    if (frac >= ov.StartFrac && frac <= ov.EndFrac)
                    {
                        if (ov.Surface != null) st.Surface = ov.Surface;
                        if (ov.Structure != null) st.Structure = ov.Structure;
                        if (ov.RoadWidthM.HasValue) st.RoadWidthM = ov.RoadWidthM.Value;
                        if (ov.PlaceName != null) st.PlaceName = ov.PlaceName;
                    }
                }
            }
            db.SaveRoute(pkg, isBundled: true);
        }
    }
}
