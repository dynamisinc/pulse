namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using System;
using System.IO;
using FluentAssertions;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;

/// <summary>
/// Weather story 04 AC "Severity map in one place" (D4-010 #6, C-2): the one pinned table and the pinned
/// "all hazards × warning = emergency" rule. Pure; no host, no SQL.
/// </summary>
public sealed class WeatherAlertSeverityMapTests
{
    /// <summary>Every hazard in the closed vocabulary (WX-010).</summary>
    /// <returns>One row per hazard.</returns>
    public static TheoryData<string> Hazards()
    {
        var data = new TheoryData<string>();
        foreach (var hazard in WeatherVocabulary.Hazards)
        {
            data.Add(hazard);
        }

        return data;
    }

    [Theory]
    [MemberData(nameof(Hazards))]
    public void AllHazards_Warning_IsEmergency(string hazard) =>
        WeatherAlertSeverityMap.For("warning", hazard).Should().Be(
            "emergency", "C-2 'for now': every warning raises the emergency band, whatever the hazard ({0})", hazard);

    [Theory]
    [MemberData(nameof(Hazards))]
    public void AllHazards_WatchIsAdvisory_AndAdvisoryIsInfo(string hazard)
    {
        WeatherAlertSeverityMap.For("watch", hazard).Should().Be("advisory");
        WeatherAlertSeverityMap.For("advisory", hazard).Should().Be("info");
    }

    [Fact]
    public void TheHazard_IsAcceptedAndIgnored_EvenWhenItIsNotInTheVocabulary() =>
        WeatherAlertSeverityMap.For("warning", "not-a-hazard").Should().Be("emergency", "the hazard is deliberately ignored for now");

    [Fact]
    public void AnUnknownProductType_IsRefused_NeverGuessed()
    {
        var act = () => WeatherAlertSeverityMap.For("statement", "tornado");

        act.Should().Throw<ArgumentException>().WithParameterName("productType");
    }

    [Fact]
    public void TheMapFile_CarriesTheForNowAndRevisitNote()
    {
        var source = File.ReadAllText(Path.Combine(
            FindRepositoryRoot(), "src", "Pulse.WebApi", "Features", "Weather", "Delivery", "WeatherAlertSeverityMap.cs"));

        source.Should().Contain("for now", "D4-010 #6 is a 'for now' decision and the file must say so");
        source.Should().Contain("graded per-hazard mapping", "the revisit (backlog) note must sit beside the table");
    }

    private static string FindRepositoryRoot()
    {
        var directory = new DirectoryInfo(AppContext.BaseDirectory);
        while (directory is not null)
        {
            if (File.Exists(Path.Combine(directory.FullName, "pulse.slnx")))
            {
                return directory.FullName;
            }

            directory = directory.Parent;
        }

        throw new InvalidOperationException("Could not locate pulse.slnx.");
    }
}
