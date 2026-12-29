namespace Pulse.WebApi.Features.ExerciseResolution;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;

/// <summary>
/// Default <see cref="IHostExerciseResolver"/> — a straightforward per-request lookup of the
/// <see cref="Data.Entities.Exercise"/> whose provisioned <c>Hostname</c> (subdomain) or optional
/// <c>BrandedDomain</c> matches the request host, exact-match and case-normalized (COR-008, NFR-004).
/// <see cref="Data.Entities.Exercise"/> is NOT an <see cref="IExerciseScoped"/> entity, so the read is not
/// itself scope-filtered — that is what lets it discover the scope in the first place.
/// </summary>
/// <remarks>
/// <para>
/// <b>Why a fresh DI scope per lookup (the always-Critical correctness point).</b> <see cref="PulseDbContext"/>
/// captures its scope ONCE, at construction, from the injected <see cref="IExerciseContext"/>. If this
/// resolver used the <i>request-scoped</i> context, that context would be built (and its filter locked to
/// the still-unset <see cref="System.Guid.Empty"/>) BEFORE the middleware writes the resolved scope — so
/// every later scoped read on that same instance would wrongly see zero rows. Opening a short-lived
/// <see cref="IServiceScope"/> here keeps the lookup fully isolated: the request-scoped context is left
/// untouched and is constructed lazily by the endpoint AFTER the middleware has set the scope, capturing the
/// correct exercise. Registered as a singleton (it is stateless and holds only the scope factory).
/// </para>
/// <para>
/// <b>Fail closed on any resolution error.</b> A malformed host is rejected before the query
/// (<see cref="ExerciseHostName.TryNormalize"/>). A failure of the lookup itself is NOT "no exercise": it is
/// logged and rethrown as <see cref="ScopeLookupUnavailableException"/>, which the middleware turns into an
/// unset scope plus a retryable 503 (#1020). Returning <c>null</c> here made a brief database fault answer a
/// signed-in participant 403. No scope is ever set on a failure, so it stays fail-closed (zero rows).
/// </para>
/// </remarks>
public sealed partial class HostExerciseResolver : IHostExerciseResolver
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly ILogger<HostExerciseResolver> _logger;
    private readonly ExerciseBaseDomain _baseDomain;

    /// <summary>Creates the resolver over the root scope factory it uses to open isolated lookup scopes.</summary>
    /// <param name="scopeFactory">Factory for the short-lived DI scope each lookup runs in (see remarks).</param>
    /// <param name="logger">Diagnostics logger (a failed lookup is logged as a warning).</param>
    /// <param name="baseDomain">The environment's base domain for bare stored labels.</param>
    public HostExerciseResolver(
        IServiceScopeFactory scopeFactory,
        ILogger<HostExerciseResolver> logger,
        ExerciseBaseDomain baseDomain)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(logger);

        _scopeFactory = scopeFactory;
        _logger = logger;
        _baseDomain = baseDomain ?? throw new ArgumentNullException(nameof(baseDomain));
    }

    /// <inheritdoc />
    public async Task<Guid?> ResolveExerciseIdAsync(string? rawHost, CancellationToken cancellationToken)
    {
        // NFR-004: validate/normalize BEFORE any query. A malformed host is never used to build a lookup.
        if (!ExerciseHostName.TryNormalize(rawHost, out var host))
        {
            return null;
        }

        try
        {
            // Isolated lookup scope — never the request-scoped PulseDbContext (see the class remarks). The
            // fresh context's own scope is irrelevant: Exercise is unscoped, so the query is not filtered.
            await using var scope = _scopeFactory.CreateAsyncScope();
            var dbContext = scope.ServiceProvider.GetRequiredService<PulseDbContext>();

            // Exact match, case-insensitive at the database (SQL_Latin1_General_CP1_CI_AS) against the
            // normalized (lower-cased) host, on either the default subdomain or the optional branded domain.
            // Fetch up to TWO matches so an ambiguous host (one exercise's Hostname equalling a DIFFERENT
            // exercise's BrandedDomain — there is no cross-column uniqueness guard) is detected rather than
            // silently resolved to an arbitrary row (a nondeterministic cross-exercise misroute).
            // With a base domain configured, {label}.{base domain} also matches a bare stored label (ExerciseBaseDomain). A
            // label and a full name that claim the same address are two matches, and so resolve to neither.
            var label = _baseDomain.LabelOf(host);

            // org-scope-exempt(ResolutionRoot): this read IS the scope resolution — a bare Host header mapped
            // to an exercise before any tenant is known. A tenant bound here would return zero rows for every
            // request and blank the platform; the tenant is DERIVED from whichever exercise this resolves to.
            var matchingExerciseIds = await dbContext.Exercises
                .AsNoTracking()
                .Where(exercise => exercise.Hostname == host || exercise.BrandedDomain == host
                    || (label != null && exercise.Hostname == label))
                .Select(exercise => exercise.Id)
                .Take(2)
                .ToListAsync(cancellationToken);

            if (matchingExerciseIds.Count > 1)
            {
                // Fail closed on ambiguity (the always-Critical seam): never pick one of several matches.
                LogAmbiguousHostMatch(host);
                return null;
            }

            return matchingExerciseIds.Count == 1 ? matchingExerciseIds[0] : null;
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            // Fail closed, but say so: "could not ask" is not "no exercise uses this host" (#1020).
            LogResolutionFailed(host, ex);
            throw new ScopeLookupUnavailableException("The host → exercise lookup could not be completed.", ex);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Host → exercise resolution failed for host '{Host}'; leaving scope unresolved.")]
    private partial void LogResolutionFailed(string host, Exception exception);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "Host '{Host}' matched more than one exercise (Hostname/BrandedDomain collision); " +
                  "failing closed and leaving scope unresolved rather than resolving to an arbitrary exercise.")]
    private partial void LogAmbiguousHostMatch(string host);
}
