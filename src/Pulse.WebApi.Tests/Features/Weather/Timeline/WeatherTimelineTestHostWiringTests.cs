namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Xunit;

/// <summary>
/// A Docker-free guard on story 05's HTTP test host (<see cref="WeatherTimelineTestHost"/>): a minimal-API handler resolves its
/// service parameters BEFORE the endpoint filters run, so a registration the host lacks surfaces as a 500 on every call,
/// even an anonymous one. These calls are refused by the staff filter (401) without reaching SQL, so the host runs on a
/// never-connecting connection string. Production wiring (the real <c>Program</c>) is
/// <c>WeatherCompositionRootWiringTests.ProgramCs_ResolvesTheTimelineServiceAndTheIssueUpdateHelper_Scoped</c>.
/// </summary>
public sealed class WeatherTimelineTestHostWiringTests
{
    private const string NeverConnects = "Server=nonexistent;Database=pulse;Trusted_Connection=False;Connect Timeout=1;";

    [Theory]
    [InlineData("GET", "/api/weather/timeline")]
    [InlineData("POST", "/api/weather/products/00000000-0000-0000-0000-000000000001/issue-update")]
    public async Task TheTestHost_ResolvesEveryServiceTheTimelineRoutesNeed_SoAnAnonymousCallIs401NotA500(string method, string path)
    {
        await using var host = await WeatherTimelineTestHost.StartAsync(NeverConnects);
        host.ActAs(null, null);

        using var request = new HttpRequestMessage(new HttpMethod(method), path);
        if (method == "POST")
        {
            request.Content = new StringContent("{\"action\":\"update\"}", System.Text.Encoding.UTF8, "application/json");
        }

        using var response = await host.Client.SendAsync(request);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized,
            "{0} {1}: a 500 here means the host cannot build the handler's services (for example the funnel's IFeedBroadcaster)",
            method,
            path);
    }
}
