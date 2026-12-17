namespace Pulse.WebApi.Features.Channels.Social;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social;

/// <summary>Registers channels-foundation story 18's paired social poster (called from <c>AddChannels()</c>).</summary>
public static class PairedSocialPosterServiceCollectionExtensions
{
    /// <summary>
    /// Registers the real <see cref="IPairedSocialPoster"/> (replacing the funnel's "no poster" default) and its funnel
    /// call. Every registration is a <c>TryAdd</c>: idempotent, and a host or test that registered its own poster first keeps
    /// it.
    /// </summary>
    /// <remarks>
    /// <see cref="PostIngestService"/> is the host's own registration (<c>AddSocialPostWrite()</c>, which <c>Program.cs</c>
    /// calls before <c>AddChannels()</c>); the <c>TryAdd</c> here only fills it in for a smaller host that wires the channels
    /// without the Social write slice, so the publish funnel always resolves. It is the same type, never a second funnel.
    /// </remarks>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddPairedSocialPoster(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<PostIngestService>();
        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<IPairedPostPublisher, FunnelPairedPostPublisher>();
        services.TryAddScoped<IPairedSocialPoster, PairedSocialPoster>();
        return services;
    }
}
