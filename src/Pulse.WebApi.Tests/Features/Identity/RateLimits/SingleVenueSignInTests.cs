namespace Pulse.WebApi.Tests.Features.Identity.RateLimits;

using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.RateLimits;
using Xunit;
using static Pulse.WebApi.Tests.Features.Identity.RateLimits.SingleVenueHost;

/// <summary>
/// #934 (JD-05), without a database: with the limits <c>webapp.bicep</c> sets, each participant sign-in route admits 100
/// people from one public IP and still stops at its limit; a missing or bad value falls back to the small default. Every
/// request returns before SQL, after the limiter.
/// </summary>
public sealed class SingleVenueSignInTests
{
    /// <summary>The deployed values cover the worst case in docs/OPERATE.md, and no setting is a refused typo.</summary>
    [Fact]
    public void DeployedLimits_CoverAHundredPeople_AndLeaveStaffSignInAlone()
    {
        var settings = DeployedLimits();
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(settings).Build();
        var easyLogin = EasyLoginOptions.FromConfiguration(configuration);

        easyLogin.JoinPermitPerMinute.Should().BeGreaterThanOrEqualTo(2 * People, "everyone taps the link, and once more, in one window");
        easyLogin.WordPermitPerMinute.Should().Be(People, "one try each in one window, two in two minutes; more only helps a guesser");
        AuthRateLimits.ParticipantLoginPerMinute(configuration).Should().Be(People, "as for the word: there is no participant lockout behind it");
        AuthRateLimits.SharedLoginPerMinute(configuration).Should().Be(People);
        AuthRateLimits.SessionPerMinute(configuration).Should().BeGreaterThanOrEqualTo(
            5 * People, "a page load, two reloads, a token refresh and a sign-out each");

        settings.Should().NotContainKey(StaffKey, "#934 does not loosen staff sign-in");
        AuthRateLimits.StaffLoginPerMinute(configuration).Should().Be(10);
        AuthRateLimits.FindRejectedKeys(configuration).Should().BeEmpty();
        EasyLoginOptions.FindRejectedKeys(configuration).Should().BeEmpty();
    }

    /// <summary>With the deployed values, a route admits exactly its limit from one IP, then answers 429.</summary>
    [Theory]
    [InlineData(JoinRoute, JoinKey)]
    [InlineData(WordRoute, WordKey)]
    [InlineData(LoginRoute, LoginKey)]
    [InlineData(SharedRoute, SharedKey)]
    [InlineData(SessionRoute, SessionKey)]
    public async Task DeployedLimits_AdmitExactlyTheLimitFromOneIp(string route, string key)
    {
        var settings = DeployedLimits();
        using var host = await StartAsync(settings);

        await AssertAdmitsExactlyAsync(host, route, int.Parse(settings[key]!, CultureInfo.InvariantCulture));
    }

    /// <summary>A missing or bad value keeps each route's small built-in limit: never unlimited, never zero.</summary>
    [Theory]
    [InlineData(JoinRoute, JoinKey, null, 30)]
    [InlineData(JoinRoute, JoinKey, "two hundred", 30)]
    [InlineData(WordRoute, WordKey, null, 10)]
    [InlineData(WordRoute, WordKey, "0", 10)]
    [InlineData(LoginRoute, LoginKey, null, 10)]
    [InlineData(LoginRoute, LoginKey, "-100", 10)]
    [InlineData(SharedRoute, SharedKey, null, 5)]
    [InlineData(SharedRoute, SharedKey, "100/min", 5)]
    [InlineData(SessionRoute, SessionKey, null, 60)]
    [InlineData(SessionRoute, SessionKey, "", 60)]
    public async Task AMissingOrBadLimit_FallsBackToTheDefault(string route, string key, string? value, int expected)
    {
        var settings = DeployedLimits();
        settings.Remove(key);
        if (value is not null)
        {
            settings[key] = value;
        }

        using var host = await StartAsync(settings);

        await AssertAdmitsExactlyAsync(host, route, expected);
    }

    private static async Task AssertAdmitsExactlyAsync(IHost host, string route, int limit)
    {
        using var client = Client(host, "venue.pulse.test");
        for (var attempt = 1; attempt <= limit; attempt++)
        {
            using var allowed = await ProbeAsync(client, route);
            allowed.StatusCode.Should().BeOneOf(
                [HttpStatusCode.BadRequest, HttpStatusCode.Unauthorized], "attempt {0} of {1} reaches the handler", attempt, limit);
        }

        using var over = await ProbeAsync(client, route);
        over.StatusCode.Should().Be(HttpStatusCode.TooManyRequests, "{0} admits {1} a minute from one IP", route, limit);
    }

    /// <summary>A request the handler refuses before SQL: a null sign-in body, or a session read with no token.</summary>
    private static Task<HttpResponseMessage> ProbeAsync(HttpClient client, string route) => route == SessionRoute
        ? client.GetAsync(route)
        : client.PostAsync(route, new StringContent("null", Encoding.UTF8, "application/json"));
}
