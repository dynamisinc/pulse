namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Features.Media;

/// <summary>
/// #895: the ONE registration of <see cref="IPulseMailer"/>, shared by every slice that sends a credential email
/// (<c>AddCredentials()</c>, <c>AddOrgPeople()</c>, <c>AddOpsOrganizations()</c>), so whichever registers first, the host
/// gets the same mailer.
/// </summary>
public static class PulseMailerRegistration
{
    /// <summary>The support-address key, verbatim as <c>webapp.bicep</c> provisions it (<c>Email__SupportAddress</c>).</summary>
    public const string SupportAddressKey = "Email:SupportAddress";

    /// <summary>
    /// Registers the mailer (<c>TryAdd</c>, so a test host's fake wins): <see cref="AcsPulseMailer"/> when
    /// <c>Email:Endpoint</c> and <c>Email:SenderAddress</c> are usable (<see cref="LinkEmailSettings.TryRead"/>, the
    /// participant mailer's rule), otherwise <see cref="NullPulseMailer"/>. Decided once, when the singleton is first
    /// resolved (an App Service app-setting change restarts the app).
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddPulseMailer(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IPulseMailer>(CreateMailer);
        return services;
    }

    /// <summary>
    /// The mailer for this host. The ACS transport is the participant link mailer's own singleton when the host registered
    /// it (<c>AddLinkEmail()</c>) and it is configured, so the two share one <c>EmailClient</c>; otherwise a transport built
    /// from the same settings and the same keyless credential selection.
    /// </summary>
    internal static IPulseMailer CreateMailer(IServiceProvider provider)
    {
        var configuration = provider.GetRequiredService<IConfiguration>();
        var settings = LinkEmailSettings.TryRead(configuration, out _);
        if (settings is null)
        {
            return new NullPulseMailer(provider.GetRequiredService<ILogger<NullPulseMailer>>());
        }

        var transport = provider.GetService<IParticipantLinkMailer>() is { IsConfigured: true } shared
            ? shared
            : new AcsParticipantLinkMailer(
                settings,
                provider.GetService<LinkEmailClientSettings>()
                    ?? new LinkEmailClientSettings(MediaEndpoints.CreateCredential(provider.GetRequiredService<IHostEnvironment>())),
                provider.GetRequiredService<ILogger<AcsParticipantLinkMailer>>());

        return new AcsPulseMailer(
            transport,
            configuration[SupportAddressKey],
            provider.GetRequiredService<ILogger<AcsPulseMailer>>());
    }
}
