namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Social.Follows;

/// <summary>
/// Resolves the personas the CURRENT request's session may act as in direct messages: its DM identities (story 01). Today
/// that is exactly the one session-bound persona of a live participant session; story 09 widens the set for org grants.
/// </summary>
public interface IDmIdentityResolver
{
    /// <summary>Resolves (once per request) the caller's DM identities.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The resolution; never <c>null</c>.</returns>
    Task<DmIdentityResolution> ResolveAsync(CancellationToken cancellationToken = default);
}

/// <summary>Why a caller does or does not have DM identities.</summary>
public enum DmIdentityOutcome
{
    /// <summary>The caller has at least one identity in the resolved exercise.</summary>
    Resolved,

    /// <summary>No exercise scope was resolved for the request (fail closed: 401).</summary>
    ScopeUnresolved,

    /// <summary>
    /// The caller is not eligible: a read-only/observer session, a staff session, a session with no persona, or a persona
    /// that does not resolve in this exercise (403).
    /// </summary>
    NotEligible,
}

/// <summary>One persona a session may read and send DMs as.</summary>
/// <param name="PersonaId">The persona.</param>
/// <param name="SessionId">The persisted session acting as it (telemetry attribution).</param>
/// <param name="ActingHumanId">The individual human behind the session (COR-018). Staff/telemetry-only.</param>
/// <param name="Origin">The origin a send records: <c>participant</c> on this route.</param>
public sealed record DmIdentity(Guid PersonaId, Guid SessionId, string ActingHumanId, string Origin);

/// <summary>The outcome of <see cref="IDmIdentityResolver.ResolveAsync"/>.</summary>
public sealed class DmIdentityResolution
{
    private DmIdentityResolution(DmIdentityOutcome outcome, Guid exerciseId, IReadOnlyList<DmIdentity> identities)
    {
        Outcome = outcome;
        ExerciseId = exerciseId;
        Identities = identities;
        PersonaIds = identities.Select(identity => identity.PersonaId).ToArray();
    }

    /// <summary>Which outcome occurred.</summary>
    public DmIdentityOutcome Outcome { get; }

    /// <summary>The server-resolved exercise (meaningful when <see cref="Outcome"/> is <see cref="DmIdentityOutcome.Resolved"/>).</summary>
    public Guid ExerciseId { get; }

    /// <summary>The identities; empty unless resolved.</summary>
    public IReadOnlyList<DmIdentity> Identities { get; }

    /// <summary>The identities' persona ids, for membership queries.</summary>
    public IReadOnlyList<Guid> PersonaIds { get; }

    /// <summary>Whether <paramref name="personaId"/> is one of the caller's identities.</summary>
    /// <param name="personaId">The persona to test.</param>
    /// <returns><c>true</c> when the caller may act as it.</returns>
    public bool Holds(Guid personaId) => PersonaIds.Contains(personaId);

    /// <summary>A resolved set.</summary>
    /// <param name="exerciseId">The server-resolved exercise.</param>
    /// <param name="identities">At least one identity.</param>
    /// <returns>The resolution.</returns>
    public static DmIdentityResolution Resolved(Guid exerciseId, IReadOnlyList<DmIdentity> identities) =>
        new(DmIdentityOutcome.Resolved, exerciseId, identities);

    /// <summary>No scope (401).</summary>
    /// <returns>The resolution.</returns>
    public static DmIdentityResolution ScopeUnresolved() => new(DmIdentityOutcome.ScopeUnresolved, Guid.Empty, []);

    /// <summary>Not eligible (403).</summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <returns>The resolution.</returns>
    public static DmIdentityResolution NotEligible(Guid exerciseId) => new(DmIdentityOutcome.NotEligible, exerciseId, []);
}

/// <summary>
/// Default <see cref="IDmIdentityResolver"/>: the session-bound persona from <see cref="ICurrentSessionPersonaAccessor"/>,
/// for a live <c>participant</c>-kind session only, with the session's exercise re-checked against the request's resolved
/// scope and the persona re-read through the exercise-scoped persona set (COR-001). Scoped, and memoized per request, so
/// the endpoint filter and the handler share one lookup.
/// </summary>
/// <remarks>
/// <b>Fails closed.</b> A staff session (it carries no persona today; a future staff-held persona is still not a participant
/// identity, so a controller can never send on the participant route), a shared read-only session, a session bound to a
/// different exercise than the request's scope, and a persona that does not resolve in scope are all
/// <see cref="DmIdentityOutcome.NotEligible"/>. Nothing here reads the request body.
/// </remarks>
public sealed class DmIdentityResolver : IDmIdentityResolver
{
    /// <summary>The only session kind that has DM identities on the participant routes.</summary>
    public const string ParticipantSessionKind = "participant";

    /// <summary>The origin a participant send records.</summary>
    public const string ParticipantOrigin = "participant";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentSessionPersonaAccessor _sessionPersonaAccessor;
    private Task<DmIdentityResolution>? _resolution;

    /// <summary>Creates the resolver.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001).</param>
    /// <param name="sessionPersonaAccessor">Reads the session's bound persona.</param>
    public DmIdentityResolver(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentSessionPersonaAccessor sessionPersonaAccessor)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(sessionPersonaAccessor);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _sessionPersonaAccessor = sessionPersonaAccessor;
    }

    /// <inheritdoc />
    public Task<DmIdentityResolution> ResolveAsync(CancellationToken cancellationToken = default) =>
        _resolution ??= ResolveCoreAsync(cancellationToken);

    private async Task<DmIdentityResolution> ResolveCoreAsync(CancellationToken cancellationToken)
    {
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return DmIdentityResolution.ScopeUnresolved();
        }

        var sessionPersona = await _sessionPersonaAccessor.GetCurrentSessionPersonaAsync(cancellationToken);
        if (sessionPersona is null
            || !string.Equals(sessionPersona.Kind, ParticipantSessionKind, StringComparison.Ordinal)
            || sessionPersona.ExerciseId != exerciseId)
        {
            return DmIdentityResolution.NotEligible(exerciseId);
        }

        // The persona must resolve in THIS exercise (the central filter, plus the explicit predicate as defense in depth).
        var personaInScope = await _dbContext.Personas
            .AsNoTracking()
            .AnyAsync(
                persona => persona.Id == sessionPersona.PersonaId && persona.ExerciseId == exerciseId,
                cancellationToken);
        if (!personaInScope)
        {
            return DmIdentityResolution.NotEligible(exerciseId);
        }

        return DmIdentityResolution.Resolved(
            exerciseId,
            [new DmIdentity(sessionPersona.PersonaId, sessionPersona.SessionId, sessionPersona.ActingHumanId, ParticipantOrigin)]);
    }
}
