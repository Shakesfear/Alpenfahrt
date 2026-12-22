using AlpenRide.Api.Services;
using Xunit;

namespace AlpenRide.Tests;

public sealed class WinterSnowpackTests
{
    [Fact]
    public void ComputeSnowpackMetrics_CoversAllFiveRoadClearStates()
    {
        var dry = WeatherService.ComputeSnowpackMetrics(16.0, 500.0, 0.0, 0.0, 0.0, 0);
        Assert.Equal("dry", dry.RoadClearState);
        Assert.Equal(0.0, dry.LakeIceFraction);

        var dampSalt = WeatherService.ComputeSnowpackMetrics(2.0, 800.0, 0.35, 0.0, 0.0, 61);
        Assert.Equal("damp_salt", dampSalt.RoadClearState);

        var slush = WeatherService.ComputeSnowpackMetrics(0.5, 1400.0, 0.70, 0.25, 2.0, 73);
        Assert.Equal("slush", slush.RoadClearState);
        Assert.InRange(slush.SnowAgeHours, 1.0, 8.0);

        var packed = WeatherService.ComputeSnowpackMetrics(-6.0, 2100.0, 0.20, 0.90, 3.0, 75);
        Assert.Equal("packed_snow", packed.RoadClearState);
        Assert.True(packed.LakeIceFraction > 0.7);

        var blackIce = WeatherService.ComputeSnowpackMetrics(-0.5, 900.0, 0.45, 0.01, 0.0, 0, soilTemp0Cm: -1.0);
        Assert.Equal("black_ice", blackIce.RoadClearState);
    }

    [Fact]
    public void ComputeSnowpackMetrics_LakeIceScalesWithElevationAndTemperature()
    {
        var valleyThaw = WeatherService.ComputeSnowpackMetrics(3.0, 410.0, 0.1, 0.0, 0.0, 0);
        var valleyFreeze = WeatherService.ComputeSnowpackMetrics(-2.0, 410.0, 0.2, 0.4, 1.0, 71);
        var alpineFreeze = WeatherService.ComputeSnowpackMetrics(-6.0, 2100.0, 0.1, 1.4, 0.0, 0);

        Assert.Equal(0.0, valleyThaw.LakeIceFraction);
        Assert.True(valleyFreeze.LakeIceFraction > 0.15 && valleyFreeze.LakeIceFraction < 0.75);
        Assert.True(alpineFreeze.LakeIceFraction > valleyFreeze.LakeIceFraction);
    }

    [Fact]
    public void HighPassSnowPreset_HasRealisticPhysicalSnowpackDefaults()
    {
        var snow = WeatherService.Presets["high_pass_snow"];
        Assert.True(snow.TemperatureC < 0.0);
        Assert.InRange(snow.SnowDepthM, 0.5, 2.5);
        Assert.True(snow.SnowfallCmH > 1.0);
        Assert.InRange(snow.SnowAgeHours, 1.0, 12.0);
        Assert.InRange(snow.LakeIceFraction, 0.2, 0.8);
        Assert.Equal("slush", snow.RoadClearState);
    }

    [Fact]
    public void AllFiveWinterPresets_AreConfiguredWithDistinctPhysicalConditions()
    {
        var keys = new[] { "winter_bluebird", "high_pass_snow", "winter_blizzard", "march_thaw", "winter_alpenglow" };
        foreach (var k in keys)
        {
            Assert.True(WeatherService.Presets.TryGetValue(k, out var ws), $"Missing preset {k}");
            Assert.InRange(ws!.SnowDepthM, 0.25, 2.5);
            Assert.InRange(ws.LakeIceFraction, 0.1, 0.95);
            Assert.NotEqual("dry", ws.RoadClearState);
        }

        Assert.True(WeatherService.Presets["winter_blizzard"].WindSpeedMs > 12.0);
        Assert.True(WeatherService.Presets["winter_bluebird"].CloudCover < 0.2);
        Assert.True(WeatherService.Presets["march_thaw"].TemperatureC > 0.0);
        Assert.Equal("slush", WeatherService.Presets["march_thaw"].RoadClearState);
        Assert.InRange(WeatherService.Presets["winter_alpenglow"].TimeOfDayHours, 16.0, 17.5);
    }

    [Fact]
    public void ComputeNonWinterMetrics_DetectsSeasonsStormLightningAndRainbows()
    {
        var spring = WeatherService.ComputeNonWinterMetrics(4, 0.0, 0.0, 0.25, 0.0, 620.0, 1, 10.5);
        Assert.Equal("spring", spring.SeasonPhase);
        Assert.Equal(0.0, spring.LightningRate);
        Assert.Equal(0.0, spring.RainbowIntensity);

        var storm = WeatherService.ComputeNonWinterMetrics(7, 0.0, 12.0, 0.96, 1300.0, 80.0, 95, 16.5);
        Assert.Equal("summer", storm.SeasonPhase);
        Assert.InRange(storm.LightningRate, 0.6, 1.0);
        Assert.Equal(0.0, storm.RainbowIntensity);

        var rainbow = WeatherService.ComputeNonWinterMetrics(7, 0.0, 0.8, 0.50, 120.0, 420.0, 61, 17.7);
        Assert.Equal("summer", rainbow.SeasonPhase);
        Assert.True(rainbow.RainbowIntensity > 0.5);

        var autumn = WeatherService.ComputeNonWinterMetrics(10, 0.0, 0.0, 0.30, 0.0, 400.0, 2, 15.0);
        Assert.Equal("autumn", autumn.SeasonPhase);
    }

    [Fact]
    public void NonWinterPhase0Presets_HaveDistinctPhysicalAttributes()
    {
        Assert.Equal("spring", WeatherService.Presets["spring_blossom"].SeasonPhase);
        Assert.Equal("autumn", WeatherService.Presets["golden_autumn"].SeasonPhase);
        Assert.True(WeatherService.Presets["after_storm_rainbow"].RainbowIntensity > 0.7);
        Assert.True(WeatherService.Presets["thunderstorm"].LightningRate > 0.6);
    }
}
