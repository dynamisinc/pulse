namespace Pulse.WebApi.Tests.Features.Identity.EasyLogin;

using System;
using System.Collections.Generic;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// easy-login/01 (URLs and days AC, EL-6) — the join URL is <c>{Authentication:FrontendBaseUrl}/join/{token}</c> with a
/// single slash at the join, <c>http</c>/<c>https</c> only, and <c>null</c> (never a guessed host) when the base is
/// unset or not an absolute http(s) URL.
/// </summary>
public sealed class JoinUrlBuilderTests
{
    private const string Token = "AbC-dEf_GhIjKlMnOpQrSt";

    private static readonly Guid ExerciseId = Guid.Parse("11111111-1111-1111-1111-111111111111");

    private static JoinUrlBuilder BuilderFor(string? frontendBaseUrl)
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?> { [JoinUrlBuilder.FrontendBaseUrlKey] = frontendBaseUrl })
            .Build();
        return new JoinUrlBuilder(configuration);
    }

    [Theory]
    [InlineData("https://pulse-uat.cobrasoftware.com", "https://pulse-uat.cobrasoftware.com/join/")]
    [InlineData("https://pulse-uat.cobrasoftware.com/", "https://pulse-uat.cobrasoftware.com/join/")]
    [InlineData("https://pulse-uat.cobrasoftware.com///", "https://pulse-uat.cobrasoftware.com/join/")]
    [InlineData("  https://pulse-uat.cobrasoftware.com/  ", "https://pulse-uat.cobrasoftware.com/join/")]
    [InlineData("http://localhost:5198", "http://localhost:5198/join/")]
    [InlineData("https://spa.example/app", "https://spa.example/app/join/")]
    [InlineData("https://spa.example/app/", "https://spa.example/app/join/")]
    public void Build_JoinsTheBaseAndTokenWithASingleSlash(string configuredBase, string expectedPrefix)
    {
        var builder = BuilderFor(configuredBase);

        builder.Build(ExerciseId, Token).Should().Be(expectedPrefix + Token);
        builder.IsAvailableFor(ExerciseId).Should().BeTrue();
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData("/relative/path")]
    [InlineData("pulse-uat.cobrasoftware.com")]
    [InlineData("ftp://files.example")]
    [InlineData("javascript:alert(1)")]
    [InlineData("file:///etc/passwd")]
    [InlineData("https://spa.example/?next=evil")]
    [InlineData("https://spa.example/#frag")]
    [InlineData("https://user:secret@spa.example")]
    public void Build_ReturnsNull_WhenTheBaseIsUnsetOrNotAnAbsoluteHttpUrl(string? configuredBase)
    {
        var builder = BuilderFor(configuredBase);

        builder.Build(ExerciseId, Token).Should().BeNull(
            "join links are unavailable rather than guessed when the base '{0}' is unusable", configuredBase);
        builder.IsAvailableFor(ExerciseId).Should().BeFalse();
    }

    [Fact]
    public void Build_ReadsTheVerbatimBicepKey()
    {
        JoinUrlBuilder.FrontendBaseUrlKey.Should().Be(
            "Authentication:FrontendBaseUrl", "the key infrastructure/modules/webapp.bicep provisions (Authentication__FrontendBaseUrl)");
        JoinUrlBuilder.JoinPathSegment.Should().Be("join", "the SPA route is /join/:token (story 08)");
    }

    [Fact]
    public void Build_EscapesANonBase64UrlToken_AsOnePathSegment()
    {
        BuilderFor("https://spa.example").Build(ExerciseId, "a/b?c").Should().Be(
            "https://spa.example/join/a%2Fb%3Fc", "whatever the token, it can only ever be one path segment");
    }

    [Fact]
    public void Build_RefusesAnEmptyToken()
    {
        var act = () => BuilderFor("https://spa.example").Build(ExerciseId, string.Empty);

        act.Should().Throw<ArgumentException>();
    }

    [Fact]
    public void Build_FollowsTheConfigurationAtCallTime()
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection().Build();
        var builder = new JoinUrlBuilder(configuration);

        builder.IsAvailableFor(ExerciseId).Should().BeFalse();

        configuration[JoinUrlBuilder.FrontendBaseUrlKey] = "https://spa.example";

        builder.Build(ExerciseId, Token).Should().Be("https://spa.example/join/" + Token);
    }

    private const string SharedSite = "https://shared.example";
    private static readonly Guid SecondExerciseId = Guid.Parse("22222222-2222-2222-2222-222222222222");

    private static JoinUrlBuilder BuilderWithSites(string? sites) => new(new ConfigurationBuilder()
        .AddInMemoryCollection(new Dictionary<string, string?>
        {
            [JoinUrlBuilder.FrontendBaseUrlKey] = SharedSite,
            [JoinUrlBuilder.ExerciseSitesKey] = sites,
        })
        .Build());

    [Fact]
    public void ExerciseSites_GivesAListedExerciseItsOwnSite_AndLeavesEveryOtherLinkAlone()
    {
        var builder = BuilderWithSites($" {SecondExerciseId} = https://second.example/ , ");

        builder.Build(SecondExerciseId, Token).Should().Be("https://second.example/join/" + Token);
        builder.TryGetParticipantBase(SecondExerciseId, out var second).Should().BeTrue();
        second.Should().Be("https://second.example");

        builder.Build(ExerciseId, Token).Should().Be(SharedSite + "/join/" + Token, "an unlisted exercise is unaffected");
        builder.TryGetBase(out var staff).Should().BeTrue();
        staff.Should().Be(SharedSite, "staff links never follow an exercise's site");
    }

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData(" , ")]
    public void ExerciseSites_UnsetOrEmpty_KeepsTheSharedSite(string? sites)
    {
        BuilderWithSites(sites).Build(SecondExerciseId, Token).Should().Be(SharedSite + "/join/" + Token);
    }

    [Theory]
    [InlineData("22222222-2222-2222-2222-222222222222")]
    [InlineData("22222222-2222-2222-2222-222222222222=")]
    [InlineData("22222222-2222-2222-2222-222222222222=second.example")]
    [InlineData("22222222-2222-2222-2222-222222222222=http://second.example")]
    [InlineData("22222222-2222-2222-2222-222222222222=https://second.example/?a=b")]
    [InlineData("22222222-2222-2222-2222-222222222222=https://a.example,22222222-2222-2222-2222-222222222222=https://b.example")]
    [InlineData("22222222-2222-2222-2222-222222222222=https://a.example,22222222-2222-2222-2222-222222222222=https://b.example,22222222-2222-2222-2222-222222222222=https://b.example")]
    public void ExerciseSites_ABadEntryForAnExercise_MeansNoLinks_NeverTheSharedSite(string sites)
    {
        var builder = BuilderWithSites(sites);

        builder.Build(SecondExerciseId, Token).Should().BeNull("the shared site belongs to another exercise");
        builder.IsAvailableFor(SecondExerciseId).Should().BeFalse();
        builder.TryGetParticipantBase(SecondExerciseId, out _).Should().BeFalse();
        builder.IsAvailableFor(ExerciseId).Should().BeTrue("one bad entry must not cost the other exercises their links");
    }

    [Theory]
    [InlineData(null, 0)]
    [InlineData("22222222-2222-2222-2222-222222222222=https://second.example,", 0)]
    [InlineData("22222222-2222-2222-2222-222222222222=http://localhost:5198", 0)]
    [InlineData("22222222-2222-2222-2222-222222222222=https://a.example,22222222-2222-2222-2222-222222222222=https://a.example/", 0)]
    [InlineData("not-an-id=https://second.example", 1)]
    [InlineData("00000000-0000-0000-0000-000000000000=https://second.example", 1)]
    [InlineData("not-an-id=https://a.example,22222222-2222-2222-2222-222222222222=nope", 2)]
    public void ParseExerciseSites_CountsTheEntriesTheStartupCheckWarnsAbout(string? sites, int expected)
    {
        JoinUrlBuilder.ParseExerciseSites(sites, out var rejected);

        rejected.Should().Be(expected);
    }
}
