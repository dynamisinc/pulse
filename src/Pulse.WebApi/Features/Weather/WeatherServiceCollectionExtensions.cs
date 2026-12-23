namespace Pulse.WebApi.Features.Weather;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Weather.Contracts;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Pulse.WebApi.Features.Weather.Seed;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Features.Weather.Zones;

/// <summary>
/// The weather channel's one DI entry point (weather-source, E6), called once from the orchestrator-owned <c>Program.cs</c>.
/// Each backend weather story adds its registrations here, guarded by <c>WeatherCompositionRootWiringTests</c>.
/// </summary>
public static class WeatherServiceCollectionExtensions
{
    /// <summary>Registers the weather channel's services.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddWeather(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // Story 01: the two content kinds (FC-7). Scoped, so validation reads the exercise's own zones and products; TryAdd
        // keeps a second call from registering either kind twice.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentKindDescriptor, WeatherProductDescriptor>());
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentKindDescriptor, ForecastDescriptor>());

        // Story 05 Gate 1 M-1 (amends story 01): a warning may be DRAFTED without its IBW, but this FC-7 publish gate holds its
        // publish or schedule until the IBW is filled in. TryAddEnumerable: idempotent.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishGate, WeatherWarningIbwPublishGate>());

        // Story 13 cold review H-2 (amends story 01): a weather product or forecast is published or scheduled only while every
        // zone it names is live, so a draft cannot outlive its zone into force. Grandfathering of already-published items on
        // revise is unchanged. After the IBW gate (first hold wins). TryAddEnumerable: idempotent.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishGate, WeatherZonePublishGate>());

        // Story 13 cold review: the same live-zone check on restore, through F04's opt-in restore seam (no other kind
        // registers one, so restore is unchanged for them). A retracted product whose zone was deleted stays retracted.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentRestoreGate, WeatherZonePublishGate>());

        // Story 15 (amends story 01): a draft or scheduled superseder may name a SCHEDULED product (the scripted chain); this
        // gate holds its PUBLISH until the product it names has gone out under the stamped permalink. After the zone gate.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishGate, WeatherSupersessionPublishGate>());

        // Story 02: the zone model. The catalog backs story 01's zone validation; the service backs /api/weather/zones*.
        // Both scoped, over the request's PulseDbContext. ExerciseFactsReader is AddChannels()'s too (TryAdd: no double).
        services.TryAddScoped<IWeatherZoneCatalog, WeatherZoneCatalog>();
        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<WeatherZoneService>();

        // Story 03: the site read model behind /api/weather/{site,summary}. It projects list rows through the foundation's
        // ParticipantContentProjector (AddContentRead()'s, TryAdd: no double) and reads the zones through WeatherZoneService.
        services.TryAddScoped<ParticipantContentProjector>();
        services.TryAddScoped<WeatherReadService>();

        // Story 04: warning delivery. The planner turns the stored delivery block into the funnel's publish options (the
        // product descriptor takes it through its optional constructor parameter, FC-7a step 3); the observer keeps the
        // alert bar in agreement with the site across supersession, retract, restore and revise. Both scoped; TryAdd*.
        // The observer serializes each exercise's lifecycle steps through a singleton gate.
        services.TryAddScoped<IWeatherDeliveryPlanner, WeatherDeliveryPlanner>();
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishedObserver, WeatherPublishedObserver>());
        services.TryAddSingleton<WeatherAlertLifecycleGate>(); // a per-exercise lock (gate-1 M-2)

        // The re-reconcile sweep (fresh-review CR-B): converges the alert bar on the site every 15 s, per running exercise.
        services.TryAddEnumerable(ServiceDescriptor.Singleton<IHostedService, WeatherAlertReconcileSweeper>());

        // Story 05: the staff timeline read and the issue-update helper (which drafts through the funnel, AddChannels()'s).
        services.TryAddScoped<WeatherTimelineService>();
        services.TryAddScoped<WeatherIssueUpdateService>();

        // Story 15: the scripted-storm sample seed (drafts and schedules through the funnel; the zone through story 02's service).
        services.TryAddScoped<WeatherSampleSeedService>();
        return services;
    }
}
