namespace Pulse.WebApi.Features.LiveAi;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data;

/// <summary>
/// The stored <see cref="ILiveAiPolicy"/> (autonomy-safety story 08): live AI is allowed when the exercise's switch AND
/// its organization's switch are both on.
/// </summary>
/// <remarks>
/// <b>Read fresh every time, never cached.</b> A switch applies to the next call on every instance and survives a
/// restart. <b>Fails closed:</b> an unknown exercise is refused, and a database fault propagates, so no live call is made.
/// Singleton (the generate stage that calls it is one), so each read opens its own scope.
/// </remarks>
public sealed class StoredLiveAiPolicy : ILiveAiPolicy
{
    private readonly IServiceScopeFactory _scopes;
    private readonly bool _providerIsLive;

    /// <summary>Creates the policy.</summary>
    /// <param name="scopes">Opens the per-read persistence scope.</param>
    /// <param name="options">The startup generation configuration.</param>
    public StoredLiveAiPolicy(IServiceScopeFactory scopes, IOptions<GenerationOptions> options)
    {
        ArgumentNullException.ThrowIfNull(scopes);
        ArgumentNullException.ThrowIfNull(options);

        _scopes = scopes;
        _providerIsLive = OfflineOnlyLiveAiPolicy.IsLiveProvider(options.Value);
    }

    /// <inheritdoc />
    public async Task<bool> IsGenerationAllowedAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        if (!_providerIsLive)
        {
            return true;
        }

        if (exerciseId == Guid.Empty)
        {
            return false;
        }

        await using var scope = _scopes.CreateAsyncScope();
        var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

        // org-scope-exempt(ResolvedScope): exerciseId is server-resolved by every caller (the loop's registration or the
        // request's IExerciseContext), and only a yes/no leaves this method.
        return await dbContext.Exercises
            .AsNoTracking()
            .AnyAsync(
                exercise => exercise.Id == exerciseId
                    && exercise.LiveAiEnabled
                    // org-scope-exempt(TenantRoot): a by-id probe of that exercise's OWN organization, yes/no only.
                    && dbContext.Organizations.Any(o => o.Id == exercise.OrganizationId && o.LiveAiEnabled),
                cancellationToken)
            .ConfigureAwait(false);
    }
}
