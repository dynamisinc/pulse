namespace Pulse.WebApi.Features.Identity.Sessions;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>
/// Keeps a participant's sessions on the persona and role their enrollment holds (#1099). A post is attributed from the
/// session, so the two must agree whatever order a sign-in and a persona change commit in.
/// </summary>
/// <remarks>
/// A persona change moves the sessions it can see in its own transaction (<see cref="MoveSessionsAsync"/>), and calls
/// <see cref="FollowEnrollmentAsync"/> once more after the commit. A sign-in commits its
/// session first and compares with the enrollment after. So either the sign-in sees the change, or the change sees the
/// session. Sessions are always set from what the enrollment holds NOW, under its row lock, never from what a caller
/// remembers, so of two changes at once the one that lasts is the one the sessions follow.
/// </remarks>
internal static class ParticipantSessionBinding
{
    /// <summary>
    /// Takes the row lock on an account's enrollment for the rest of the caller's transaction. Changes nothing.
    /// </summary>
    internal static async Task<int> LockEnrollmentAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, CancellationToken cancellationToken)
    {
        var enrollmentId = await EnrollmentIdAsync(dbContext, exerciseId, accountId, cancellationToken);

        // org-scope-exempt(ResolvedScope): both ids come from the server-resolved exercise and an account inside it.
        return await dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .Where(e => e.ExerciseId == exerciseId && e.Id == enrollmentId)
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Role, e => e.Role), cancellationToken);
    }

    /// <summary>The persona and role an account's enrollment holds now, or <c>null</c> when there is none.</summary>
    internal static async Task<HeldPersona?> ReadAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, CancellationToken cancellationToken)
    {
        var enrollmentId = await EnrollmentIdAsync(dbContext, exerciseId, accountId, cancellationToken);

        // org-scope-exempt(ResolvedScope): the exercise id is server-resolved, and the account id is one inside it.
        return await dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .Where(e => e.ExerciseId == exerciseId && e.Id == enrollmentId)
            .Select(e => new HeldPersona(e.PersonaId, e.Role))
            .FirstOrDefaultAsync(cancellationToken);
    }

    /// <summary><see cref="MoveSessionsAsync"/> in a transaction of its own.</summary>
    /// <returns>How many sessions changed.</returns>
    internal static async Task<int> FollowEnrollmentAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        var moved = await MoveSessionsAsync(dbContext, exerciseId, accountId, now, cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        return moved;
    }

    /// <summary>
    /// Sets every session of the account that is still usable to the persona and role its enrollment holds. The caller owns
    /// the transaction, which keeps the enrollment locked until it ends.
    /// </summary>
    /// <returns>How many sessions changed.</returns>
    internal static async Task<int> MoveSessionsAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await LockEnrollmentAsync(dbContext, exerciseId, accountId, cancellationToken);
        if (await ReadAsync(dbContext, exerciseId, accountId, cancellationToken) is not { } held)
        {
            return 0;
        }

        // Session is NOT IExerciseScoped: the ExerciseId predicate is the isolation here, not a style point.
        return await dbContext.Sessions
            .Where(s => s.ExerciseId == exerciseId
                && s.AccountId == accountId
                && s.RevokedAt == null
                && (s.ExpiresAt > now || s.RefreshExpiresAt > now)
                && (s.PersonaId != held.PersonaId || s.Role != held.Role))
            .ExecuteUpdateAsync(
                set => set
                    .SetProperty(s => s.PersonaId, held.PersonaId)
                    .SetProperty(s => s.Role, held.Role),
                cancellationToken);
    }

    /// <summary>
    /// The account's enrollment, which never changes. Read on its own: a statement that ignores the filters names one table.
    /// </summary>
    private static Task<Guid?> EnrollmentIdAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, CancellationToken cancellationToken) =>
        // org-scope-exempt(ResolvedScope): the exercise id is server-resolved, and the account id is one inside it.
        dbContext.Accounts
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(a => a.Id == accountId && a.ExerciseId == exerciseId)
            .Select(a => (Guid?)a.EnrollmentId)
            .FirstOrDefaultAsync(cancellationToken);
}

/// <summary>The persona and role an enrollment holds.</summary>
/// <param name="PersonaId">The persona, or <c>null</c> when none is bound.</param>
/// <param name="Role">The enrollment role.</param>
internal sealed record HeldPersona(Guid? PersonaId, string Role);
