namespace Pulse.WebApi.Features.Identity.Sessions;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>
/// Keeps a participant's sessions on the persona and role their enrollment holds (#1099). A post is attributed from the
/// session, so the two must agree whatever order a sign-in and a persona change commit in.
/// </summary>
/// <remarks>
/// A persona change commits the enrollment first and calls <see cref="FollowEnrollmentAsync"/> after. A sign-in commits its
/// session first and compares with the enrollment after. So either the sign-in sees the change, or the change sees the
/// session. Sessions are always set from what the enrollment holds NOW, under its row lock, never from what a caller
/// remembers, so of two changes at once the one that lasts is the one the sessions follow.
/// </remarks>
internal static class ParticipantSessionBinding
{
    /// <summary>
    /// Takes the row lock on an account's enrollment for the rest of the caller's transaction. Changes nothing.
    /// </summary>
    internal static Task<int> LockEnrollmentAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, CancellationToken cancellationToken) =>
        // org-scope-exempt(ResolvedScope): both ids come from the server-resolved exercise and an account inside it.
        dbContext.Enrollments
            .IgnoreQueryFilters()
            .Where(e => e.ExerciseId == exerciseId
                && dbContext.Accounts.IgnoreQueryFilters().Any(
                    a => a.Id == accountId && a.ExerciseId == exerciseId && a.EnrollmentId == e.Id))
            .ExecuteUpdateAsync(set => set.SetProperty(e => e.Role, e => e.Role), cancellationToken);

    /// <summary>The persona and role an account's enrollment holds now, or <c>null</c> when there is none.</summary>
    internal static Task<HeldPersona?> ReadAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, CancellationToken cancellationToken) =>
        // org-scope-exempt(ResolvedScope): as above.
        dbContext.Accounts
            .IgnoreQueryFilters()
            .AsNoTracking()
            .Where(a => a.Id == accountId && a.ExerciseId == exerciseId)
            .Select(a => new HeldPersona(a.Enrollment.PersonaId, a.Enrollment.Role))
            .FirstOrDefaultAsync(cancellationToken);

    /// <summary>Sets every session of the account that is still usable to the persona and role its enrollment holds.</summary>
    /// <returns>How many sessions changed.</returns>
    internal static async Task<int> FollowEnrollmentAsync(
        PulseDbContext dbContext, Guid exerciseId, Guid accountId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        await using var transaction = await dbContext.Database.BeginTransactionAsync(cancellationToken);
        await LockEnrollmentAsync(dbContext, exerciseId, accountId, cancellationToken);
        if (await ReadAsync(dbContext, exerciseId, accountId, cancellationToken) is not { } held)
        {
            return 0;
        }

        // Session is NOT IExerciseScoped: the ExerciseId predicate is the isolation here, not a style point.
        var moved = await dbContext.Sessions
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
        await transaction.CommitAsync(cancellationToken);

        return moved;
    }
}

/// <summary>The persona and role an enrollment holds.</summary>
/// <param name="PersonaId">The persona, or <c>null</c> when none is bound.</param>
/// <param name="Role">The enrollment role.</param>
internal sealed record HeldPersona(Guid? PersonaId, string Role);
