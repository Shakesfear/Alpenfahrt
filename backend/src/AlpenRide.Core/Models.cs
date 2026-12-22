using System.Text.Json;
using System.Text.Json.Serialization;

namespace AlpenRide.Core;

public static class AlpenJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
        PropertyNameCaseInsensitive = true,
    };
}

public static class SwisstopoEndpoints
{
    public const string TerrainQuantizedMesh = "https://3d.geo.admin.ch/ch.swisstopo.terrain.3d/v1/";
    public const string SwissImageWmts3857 = "https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg";
    public const string Buildings3dTiles = "https://3d.geo.admin.ch/ch.swisstopo.swissbuildings3d.3d/v1/tileset.json";
    public const string ProfileRestApi = "https://api3.geo.admin.ch/rest/services/profile.json";
    public const string HeightRestApi = "https://api3.geo.admin.ch/rest/services/height";
}

public sealed record WGS84Coordinate(double Lat, double Lon, double? Elevation = null);

public sealed class LV95Coordinate
{
    public double East { get; set; }
    public double North { get; set; }
    public double Elevation { get; set; }

    public LV95Coordinate() { }
    public LV95Coordinate(double east, double north, double elevation)
    {
        East = east;
        North = north;
        Elevation = elevation;
    }
}

public sealed class RouteBoundsLV95
{
    public double MinEast { get; set; }
    public double MaxEast { get; set; }
    public double MinNorth { get; set; }
    public double MaxNorth { get; set; }
}

public sealed class RouteStation
{
    public double DistanceM { get; set; }
    public double Lat { get; set; }
    public double Lon { get; set; }
    public double East { get; set; }
    public double North { get; set; }
    public double ElevationM { get; set; }
    public double Grade { get; set; }
    public double Curvature { get; set; }
    public double HeadingRad { get; set; }
    public double RoadWidthM { get; set; } = 6.0;
    public string Surface { get; set; } = "asphalt";
    public string Structure { get; set; } = "normal";
    public string? RoadClass { get; set; }
    public int? Lanes { get; set; }
    public string? PlaceName { get; set; }
    public bool? SharedRoad { get; set; }
}

public sealed class RoutePackage
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string? Description { get; set; }
    public string? Region { get; set; }
    public bool IsSwiss { get; set; }
    public double StationSpacingM { get; set; } = 10.0;
    public double TotalDistanceM { get; set; }
    public double TotalAscentM { get; set; }
    public double TotalDescentM { get; set; }
    public double MinElevationM { get; set; }
    public double MaxElevationM { get; set; }
    public LV95Coordinate OriginLV95 { get; set; } = new();
    public RouteBoundsLV95 BoundsLV95 { get; set; } = new();
    public bool? RoadSnapped { get; set; }
    public bool? OsmRoadClassified { get; set; }
    public bool? Dtm2Verified { get; set; }
    public List<RouteStation> Stations { get; set; } = new();
}

public sealed class RouteSummary
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string? Region { get; set; }
    public bool IsBundled { get; set; }
    public double TotalDistanceM { get; set; }
    public double TotalAscentM { get; set; }
    public double MaxElevationM { get; set; }
    public long CreatedAt { get; set; }
}

public sealed class WeatherState
{
    public string Preset { get; set; } = "alpine_morning";
    public double TemperatureC { get; set; } = 16;
    public double ReferenceElevationM { get; set; } = 1000;
    public double SeaLevelPressureHpa { get; set; } = 1013.25;
    public double HumidityPct { get; set; } = 55;
    public double WindSpeedMs { get; set; } = 2.0;
    public double WindFromDeg { get; set; } = 225;
    public double PrecipitationMmH { get; set; } = 0;
    public double FreezingLevelM { get; set; } = 2800;
    public double FogDensity { get; set; } = 0.08;
    public double FogTopElevationM { get; set; } = 750;
    public double CloudCover { get; set; } = 0.25;
    public double Wetness { get; set; } = 0;
    public double TimeOfDayHours { get; set; } = 9.5;
    public double SnowDepthM { get; set; } = 0;
    public double SnowfallCmH { get; set; } = 0;
    public double SnowAgeHours { get; set; } = 12;
    public double LakeIceFraction { get; set; } = 0;
    public string RoadClearState { get; set; } = "dry";
    public double? SoilTemp0Cm { get; set; }
    public string? SnowSource { get; set; }
    public double? WindGustsMs { get; set; }
    public double? CapeJkg { get; set; }
    public double? VisibilityM { get; set; }
    public double? ShortwaveWm2 { get; set; }
    public double? SoilMoisture { get; set; }
    public string? SeasonPhase { get; set; }
    public double? RainbowIntensity { get; set; }
    public double? LightningRate { get; set; }
}

public sealed class BuildingFootprint
{
    public string Id { get; set; } = string.Empty;
    public List<double[]> FootprintLV95 { get; set; } = new();
    public double GroundElevationM { get; set; }
    public double WallHeightM { get; set; }
    public double RoofHeightM { get; set; }
    public string RoofShape { get; set; } = "gabled";
    public string Style { get; set; } = "village_plaster";
    public string? BuildingType { get; set; }
}

public sealed class CacheStats
{
    public int ElevationCells { get; set; }
    public int OverpassCorridors { get; set; }
    public int WeatherCells { get; set; }
    public int Routes { get; set; }
    public int TerrainTiles { get; set; }
}
