namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The PARTICIPANT half of <c>POST /api/auth/password/reset</c> (identity-auth-roles/21, #576 participant reset): an
/// account-keyed <c>reset</c> token sets a one-off participant account's password.
/// </summary>
/// <remarks>
/// <para>
/// <b>Order.</b> (1) The account the token names is read inside the token's OWN organization (its exercise is joined
/// <c>InOrganization(token.OrganizationId)</c>); a missing or DISABLED account is the uniform <see cref="InvalidTokenError"/>.
/// (2) The password is checked against <see cref="PasswordPolicy"/> with the PARTICIPANT floor (8, §3.2) and the
/// account's display name and email as context words; a refusal does NOT consume the token. (3) In ONE transaction: the
/// token is claimed (a lost race is the uniform error); the account's hash is set with <see cref="ParticipantPasswordHasher"/>
/// (the hasher the participant sign-in verifies with), its failure counter and lockout are cleared and any temporary
/// password expiry is cleared, by ONE conditional statement that also requires the account to be still enabled (a
/// Disable that committed first makes it the uniform error); every other outstanding credential token of the account is
/// voided; every live session of the account is revoked; one XC-004 <c>identity.credential.changed</c> event is written.
/// The answer is 204, as for a staff reset.
/// </para>
/// <para>
/// <b>A sign-in racing the reset.</b> <c>ParticipantLoginService</c> re-reads the account after minting a session and
/// refuses (revoking it) when the hash is no longer the one it verified. A sign-in whose re-read ran just BEFORE this
/// change committed has committed its session before that re-read; the post-commit sweep below then ends it (the
/// Disable pattern, easy-login Gate-2 S-2). The sweep is bounded by a clock read taken after the commit; a session minted
/// in the moments between the commit and that read (with the NEW password, or a link or day word) may also be ended,
/// which costs that participant one more sign-in.
/// </para>
/// <para>
/// <b>Not checked here</b> (recorded follow-ups): the issuer's continued authority (the staff reset's #842 check has no
/// participant analog yet), and <c>Account</c> has no <c>PasswordChangedAt</c>, so <see cref="CredentialTokenService.IsStaleFor"/>
/// cannot apply; the in-transaction voiding statement is what retires older tokens.
/// </para>
/// </remarks>
public sealed partial class PasswordResetService
{
    private static readonly Lazy<ParticipantPasswordHasher> SharedParticipantHasher = new(() => new ParticipantPasswordHasher());

    private async Task<PasswordResetResult> ResetAccountAsync(
        CredentialToken token,
        PasswordResetRequest request,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var accountId = token.AccountId!.Value;

        // An account is exercise-scoped and this route is pre-auth (no exercise scope, or another host's): the account is
        // read by the token's own account id with the exercise filter bypassed, and its exercise must belong to the token's
        // own organization (InOrganization), so a token can never reach another customer's account.
        var target = await (
            from account in _dbContext.Accounts.IgnoreQueryFilters().AsNoTracking()
            join exercise in _dbContext.Exercises.AsNoTracking().InOrganization(token.OrganizationId) on account.ExerciseId equals exercise.Id
            where account.Id == accountId
            select new
            {
                account.ExerciseId,
                account.DisplayName,
                account.Email,
                account.DisabledAt,
                exercise.Name,
                exercise.TimeZone,
                exercise.Status,
                exercise.OrganizationId,
                exercise.CurrentScenarioTime,
                exercise.ParticipantName,
                exercise.SignInMethods,
            }).FirstOrDefaultAsync(cancellationToken);
        if (target is null || target.DisabledAt is not null)
        {
            return PasswordResetResult.Invalid(InvalidTokenError);
        }

        if (!target.SignInMethods.HasFlag(ExerciseSignInMethods.Password))
        {
            // The exercise no longer accepts passwords (story 22): the new one would sign nobody in, and setting it would end
            // the person's session. Not consumed, so the link works again if passwords come back on before it expires.
            return PasswordResetResult.Invalid(InvalidTokenError);
        }

        var policyError = PasswordPolicy.Validate(
            request.NewPassword,
            PasswordAudience.Participant,
            new PasswordContext { Email = target.Email, DisplayName = target.DisplayName });
        if (policyError is not null)
        {
            // Not consumed: the participant can try again with a better password.
            return PasswordResetResult.Invalid(policyError);
        }

        // The slow hash is computed BEFORE the transaction, so no lock is held across it.
        var newHash = _participantHasher.Hash(request.NewPassword!);
        var exerciseId = target.ExerciseId;
        List<Guid> revokedSessionIds;
        DateTimeOffset changedAt;

        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            if (!await _tokens.TryClaimAsync(token.Id, token.OrganizationId, now, cancellationToken))
            {
                await transaction.RollbackAsync(cancellationToken);
                return PasswordResetResult.Invalid(InvalidTokenError);
            }

            changedAt = _timeProvider.GetUtcNow();

            // One conditional statement: only an account that is STILL enabled changes (a Disable committed first matches
            // nothing — the uniform error, and the claim rolls back with it).
            var changed = await _dbContext.Accounts
                .IgnoreQueryFilters()
                .Where(a => a.Id == accountId && a.ExerciseId == exerciseId && a.DisabledAt == null)
                .ExecuteUpdateAsync(
                    set => set
                        .SetProperty(a => a.CredentialHash, newHash)
                        .SetProperty(a => a.FailedLoginCount, 0)
                        .SetProperty(a => a.LockedOutUntil, (DateTimeOffset?)null)
                        .SetProperty(a => a.TemporaryPasswordExpiresAt, (DateTimeOffset?)null),
                    cancellationToken);
            if (changed != 1)
            {
                await transaction.RollbackAsync(cancellationToken);
                return PasswordResetResult.Invalid(InvalidTokenError);
            }

            // The credential-change rule (§3.3): every other outstanding token of BOTH purposes for this account is void.
            var voidedTokens = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                _dbContext, CredentialSubject.ForAccount(accountId), token.OrganizationId, changedAt, cancellationToken);

            revokedSessionIds = await StageRevokeAccountSessionsAsync(_dbContext, exerciseId, accountId, issuedAtOrBefore: null, changedAt, cancellationToken);

            var facts = new ExerciseFacts(
                target.Name, target.TimeZone, target.Status, target.OrganizationId, target.CurrentScenarioTime, target.ParticipantName);
            _dbContext.TelemetryEvents.Add(ParticipantCredentialTelemetry.CredentialChanged(
                exerciseId,
                accountId,
                revokedSessionIds.Count,
                voidedTokens,
                EasyLoginEventTime.For(exerciseId, facts, _exerciseClock, changedAt)));

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // The Disable pattern (see the remarks): a session a racing sign-in committed before its re-read saw the new hash.
        var sweepUntil = _timeProvider.GetUtcNow();
        var late = await StageRevokeAccountSessionsAsync(_dbContext, exerciseId, accountId, sweepUntil, sweepUntil, cancellationToken);
        if (late.Count > 0)
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            revokedSessionIds.AddRange(late);
        }

        await CutRevokedConnectionsAfterCommitAsync(revokedSessionIds, cancellationToken);
        return PasswordResetResult.Ok();
    }

    /// <summary>
    /// Stages (tracked; the caller saves) the revocation of every not-yet-revoked session of one account in its exercise,
    /// optionally only those issued at or before <paramref name="issuedAtOrBefore"/>. <see cref="Session"/> is unscoped, so
    /// the <c>ExerciseId</c> AND <c>AccountId</c> predicates are explicit and load-bearing (gotcha 4).
    /// </summary>
    /// <param name="dbContext">The unit of work.</param>
    /// <param name="exerciseId">The account's exercise.</param>
    /// <param name="accountId">The account.</param>
    /// <param name="issuedAtOrBefore">An upper bound on <c>IssuedAt</c>, or <c>null</c> for every session.</param>
    /// <param name="now">The revocation instant.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The revoked session ids.</returns>
    internal static async Task<List<Guid>> StageRevokeAccountSessionsAsync(
        PulseDbContext dbContext,
        Guid exerciseId,
        Guid accountId,
        DateTimeOffset? issuedAtOrBefore,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var query = dbContext.Sessions.Where(s => s.ExerciseId == exerciseId && s.AccountId == accountId && s.RevokedAt == null);
        if (issuedAtOrBefore is { } bound)
        {
            query = query.Where(s => s.IssuedAt <= bound);
        }

        var sessions = await query.ToListAsync(cancellationToken);
        foreach (var session in sessions)
        {
            session.RevokedAt = now;
        }

        return sessions.Select(s => s.Id).ToList();
    }
}
