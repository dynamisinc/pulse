namespace Pulse.WebApi.Tests.Telemetry;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.ApplicationInsights.Channel;
using Microsoft.ApplicationInsights.DataContracts;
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
        var channel = new RecordingChannel();
        using var host = new WebApplicationFactory<Program>().WithWebHostBuilder(builder =>
        {
            builder.UseSetting(
                "ApplicationInsights:ConnectionString",
                "InstrumentationKey=00000000-0000-0000-0000-000000000001;IngestionEndpoint=https://localhost:1/");
            builder.UseSetting("ApplicationInsights:EnableAdaptiveSampling", "false");
            builder.ConfigureTestServices(services => services.AddSingleton<ITelemetryChannel>(channel));
        });
        using var client = host.CreateClient();

        using var response = await client.GetAsync(new Uri($"/hubs/exercise?{parameter}=hub-secret", UriKind.Relative));

        // The SDK records a request just after the response has gone out.
        var recorded = channel.HubRequests();
        for (var waited = 0; recorded.Count == 0 && waited < 50; waited++)
        {
            await Task.Delay(100);
            recorded = channel.HubRequests();
        }

        recorded.Should().ContainSingle().Which.Url.OriginalString.Should().Contain("=REDACTED");
        recorded.Single().Url.OriginalString.Should().NotContain("hub-secret");
    }

    private sealed class RecordingChannel : ITelemetryChannel
    {
        public ConcurrentQueue<ITelemetry> Sent { get; } = new();

        public bool? DeveloperMode { get; set; } = true;

        public string EndpointAddress { get; set; } = "https://localhost:1/";

        public List<RequestTelemetry> HubRequests() =>
            Sent.OfType<RequestTelemetry>().Where(r => r.Url?.AbsolutePath == "/hubs/exercise").ToList();

        public void Send(ITelemetry item) => Sent.Enqueue(item);

        public void Flush()
        {
        }

        public void Dispose()
        {
        }
    }
}
