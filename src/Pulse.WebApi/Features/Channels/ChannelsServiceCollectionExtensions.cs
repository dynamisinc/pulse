namespace Pulse.WebApi.Features.Channels;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Content.Staff;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Channels.Outlets;
using Pulse.WebApi.Features.Channels.Social;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The channels foundation's one DI entry point (FC-9.10), called once from the orchestrator-owned <c>Program.cs</c>.
/// </summary>
/// <remarks>
/// <para>
/// Story 01 shipped schema only — the channel entities live in <c>PulseDbContext</c>, which <c>AddPulsePersistence</c>
/// already registers. Later foundation stories add their registrations here (outlets 03, the publish funnel 04, the
/// scheduler 05, alerts 10 ...), each guarded by its own <c>WebApplicationFactory&lt;Program&gt;</c> wiring test; none of
/// them edits <c>Program.cs</c>. Every registration is a <c>TryAdd</c>, so the call is idempotent.
/// </para>
/// <para>
/// <b>Story 03 (outlets)</b> registers the public <see cref="ISkinOverridesValidator"/> (a pure singleton the portal
/// config API reuses), the defaults catalog and the scoped <see cref="OutletService"/>, whose participant reads are
/// channel-gated through story 08's <c>IChannelEnablement</c> (<c>AddChannelEnablement()</c> below). The service also
/// needs what the host already wires: persistence + exercise scoping, <c>AddExerciseClock()</c>,
/// <c>AddStaffIdentity()</c> (the staff gate and the acting human) and <c>AddMedia()</c> (the logo URL signer).
/// </para>
/// <para>
/// <b>Story 08 (enablement)</b> registers <c>IChannelEnablement</c>, which <c>RequireChannelEnabled</c> and the outlet
/// reads resolve per request.
/// </para>
/// <para>
/// <b>Story 18 (paired post)</b> registers the real <c>IPairedSocialPoster</c>, which posts through the host's
/// <c>PostIngestService</c> (<c>AddSocialPostWrite()</c>).
/// </para>
/// </remarks>
public static class ChannelsServiceCollectionExtensions
{
    /// <summary>Registers the channels foundation's services.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddChannels(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // Story 04: the content publish funnel (IContentPublishService), its sanitizer profiles and startup check.
        services.AddContentPublishFunnel();

        // Story 05: the scheduled-publish runner (hosted service) over the funnel.
        services.AddContentScheduling();

        // Story 03, the outlet registry.
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddSingleton<ISkinOverridesValidator, SkinOverridesValidator>();
        services.TryAddSingleton<OutletDefaultsCatalog>();
        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<OutletService>();

        // Story 10: the alert source, IAlertRaiser and the expiry sweep.
        services.AddChannelAlerts();

        services.AddChannelEnablement(); // 08: IChannelEnablement behind RequireChannelEnabled (FC-7)

        services.AddContentRead(); // 06: the participant read service, projector and IInSimLinkResolver
        // Story 07: the staff content API's service, the funnel's featured-slot half and the content-publish policy.
        services.AddStaffContent();

        // Story 18: the real paired social poster (IPairedSocialPoster) through the post ingest funnel.
        services.AddPairedSocialPoster();
        return services;
    }
}
