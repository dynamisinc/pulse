namespace Pulse.WebApi.Tests.Features.Weather.Conformance;

using System;
using System.Net.Http;
using System.Net.Http.Headers;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;

/// <summary>
/// Weather story 14 (#765): the REAL <c>Program</c> host over the fixture database, with the SHIPPED weather kinds left in
/// place. It differs from F06's <see cref="ContentReadFactory"/> on purpose: that factory swaps every content kind for a
/// test kind, so a real weather payload would project through a stand-in (a product through none at all), and the
/// conformance suites prove the weather kinds' own projections. Only three edges are doubled: the media URL signer (no blob
/// storage), the server wall clock (a <see cref="ManualTimeProvider"/>, so a test can step past the alert sweep's raise
/// grace), and the background alert sweep loop, switched off through its shipped key so nothing moves behind a test. A
/// test that wants a sweep runs one itself (<see cref="Sweeper"/>).
/// </summary>
internal sealed class WeatherConformanceFactory : WebApplicationFactory<Program>
{
    private const string ConnectionStringEnvVar = "ConnectionStrings__DefaultConnection";

    public WeatherConformanceFactory(string connectionString) =>
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, connectionString);

    /// <summary>The server wall clock every host service reads.</summary>
    public ManualTimeProvider Time { get; } = new(DateTimeOffset.UtcNow);

    /// <summary>The registered alert re-reconcile sweep (its loop is off; tests call it directly).</summary>
    public WeatherAlertReconcileSweeper Sweeper
    {
        get
        {
            foreach (var hosted in Services.GetServices<IHostedService>())
            {
                if (hosted is WeatherAlertReconcileSweeper sweeper)
                {
                    return sweeper;
                }
            }

            throw new InvalidOperationException("AddWeather() registered no alert sweep.");
        }
    }

    /// <summary>A client whose base address sets the request host, presenting <paramref name="bearerToken"/> (or none).</summary>
    public HttpClient CreateClientFor(string host, string? bearerToken)
    {
        var client = CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
        if (bearerToken is not null)
        {
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);
        }

        return client;
    }

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        ArgumentNullException.ThrowIfNull(builder);

        // The loop is off; the sweep stays registered so a test can run one deterministically (story 04 fresh-review W-2).
        builder.UseSetting(WeatherAlertReconcileSweeper.EnabledKey, "false");
        builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IMediaUrlSigner>();
            services.AddSingleton<IMediaUrlSigner, PathMediaUrlSigner>();
            services.RemoveAll<TimeProvider>();
            services.AddSingleton<TimeProvider>(Time);
        });
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        Environment.SetEnvironmentVariable(ConnectionStringEnvVar, null);
    }
}
