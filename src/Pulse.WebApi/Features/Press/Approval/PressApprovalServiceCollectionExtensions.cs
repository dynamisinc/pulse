namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Registers the press approval gate (press-room story 06, #742). Called once by <c>AddPress()</c> BEFORE story 01/05's seam
/// defaults, whose <c>TryAdd</c>s then become no-ops; a seam a test registers before <c>AddPress()</c> still wins. No
/// <c>Program.cs</c> edit: it rides <c>AddPress()</c> and <c>MapPress()</c>.
/// </summary>
public static class PressApprovalServiceCollectionExtensions
{
    /// <summary>Registers the approval services, the PC-4 seam implementations, the publish gate and the bypass observer.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddPressApproval(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // Scoped, with the PulseDbContext unit of work.
        services.TryAddScoped<PressApprovalClock>();
        services.TryAddScoped<PressReleaseTrail>();
        services.TryAddScoped<PressApproverDirectory>();
        services.TryAddScoped<PressApprovalSettingsService>();
        services.TryAddScoped<PressApprovalPublishLedger>();
        services.TryAddScoped<PressApprovalService>();

        // The story 01/05 seams.
        services.TryAddScoped<IReleaseApprovalGate, ReleaseApprovalGate>();
        services.TryAddScoped<IReleaseApprovalStates>(sp => sp.GetRequiredService<PressReleaseTrail>());
        services.TryAddScoped<IPressApprovalSettings>(sp => sp.GetRequiredService<PressApprovalSettingsService>());
        services.TryAddScoped<IApprovalNotifier, WireApprovalNotifier>();
        services.TryAddScoped<IPressAuditTrail, PressAuditTrail>();

        // F04: the publish-time check (so the F05 runner hits it too), and the after-commit audit row of a staff bypass.
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishGate, ReleaseApprovalPublishGate>());
        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishedObserver, ReleaseApprovalBypassObserver>());

        return services;
    }
}
