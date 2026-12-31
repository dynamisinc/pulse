namespace Pulse.WebApi.Tests.Telemetry;

using System;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.ApplicationInsights.DataContracts;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Telemetry;

/// <summary>A session token sent in a hub address never reaches Application Insights.</summary>
public sealed class SessionTokenTelemetryInitializerTests
{
    [Theory]
    [InlineData("https://api.example.com/hubs/exercise?access_token=secret", "https://api.example.com/hubs/exercise?access_token=REDACTED")]
    [InlineData("https://api.example.com/hubs/exercise?id=7&Access_Token=secret&x=1", "https://api.example.com/hubs/exercise?id=7&Access_Token=REDACTED&x=1")]
    [InlineData("https://api.example.com/hubs/exercise?access%5Ftoken=secret&x=a%20b", "https://api.example.com/hubs/exercise?access%5Ftoken=REDACTED&x=a%20b")]
    [InlineData("https://api.example.com/api/feed?limit=5", "https://api.example.com/api/feed?limit=5")]
    public void Initialize_RequestAddress_LosesOnlyTheTokenValue(string recorded, string expected)
    {
        var request = new RequestTelemetry { Url = new Uri(recorded) };

        new SessionTokenTelemetryInitializer().Initialize(request);

        request.Url.OriginalString.Should().Be(expected);
    }

    [Theory]
    [InlineData("access_token")]
    [InlineData("access%5Ftoken")]
    public async Task HubRequest_ThroughTheRealHost_IsRecordedWithoutItsToken(string parameter)
    {
        var recorder = new RequestRecorder();
        using var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting(
                "ApplicationInsights:ConnectionString",
                "InstrumentationKey=00000000-0000-0000-0000-000000000001;IngestionEndpoint=https://localhost:1/");
            builder.UseSetting("ApplicationInsights:EnableAdaptiveSampling", "false");
            builder.ConfigureTestServices(services => services.AddSingleton<IStartupFilter>(recorder));
        });
        using var client = host.CreateClient();

        using var response = await client.GetAsync(new Uri($"/hubs/exercise?{parameter}=hub-secret", UriKind.Relative));

        // The SDK finishes the record just after the response has gone out.
        recorder.Recorded.Should().NotBeNull("the SDK records every request");
        for (var waited = 0; !UrlOf(recorder).Contains("=REDACTED", StringComparison.Ordinal) && waited < 50; waited++)
        {
            await Task.Delay(100);
        }

        UrlOf(recorder).Should().Contain("=REDACTED").And.NotContain("hub-secret");
    }

    private static string UrlOf(RequestRecorder recorder) => recorder.Recorded?.Url?.OriginalString ?? string.Empty;

    /// <summary>
    /// Keeps the record the SDK made for the request, from the request itself. The SDK listens process-wide: with a second
    /// application still running from another test, either one may make the record and send it through its own channel.
    /// </summary>
    private sealed class RequestRecorder : IStartupFilter
    {
        public RequestTelemetry? Recorded { get; private set; }

        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next) => app =>
        {
            app.Use((context, following) =>
            {
                Recorded = context.Features.Get<RequestTelemetry>();
                return following(context);
            });
            next(app);
        };
    }
}
