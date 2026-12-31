namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// A planner's or controller's credential actions over ONE participant account of the resolved exercise
/// (identity-auth-roles/21 AC "Admin reset" participant half and AC "Temporary password"; decisions 7 and 8):
/// <list type="bullet">
///   <item><description><c>POST /api/staff/roster/{id}/password-reset</c> — an account-keyed <c>reset</c> link, shown
///   ONCE to the staff caller (copy-link), and also emailed to the account when a mailer is configured and the account
///   has an email. Staff never see or choose the participant's password.</description></item>
///   <item><description><c>POST /api/staff/roster/{id}/temporary-password</c> — for an account with NO email only: a
///   one-time typeable temporary password, shown ONCE, valid for 72 h and for one sign-in, which then forces a change
///   (see <c>ParticipantLoginService</c>).</description></item>
/// </list>
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical, XC-001/COR-001).</b> The exercise is only the server-resolved <see cref="IExerciseContext"/>,
/// re-checked against the caller's persisted staff session (the <c>ParticipantAccessService</c> pattern). The account is
/// read under the central exercise filter, so another exercise's (or another customer's) account id is the same bare 404
/// as an unknown id. <see cref="Session"/> is unscoped, so session sweeps carry explicit <c>ExerciseId</c> and
/// <c>AccountId</c> predicates.
/// </para>
/// <para>
/// <b>Telemetry.</b> One XC-004 event per action, in the same unit of work: <c>participant.password.reset-issued</c> /
/// <c>participant.password.temporary-set</c>, staff actor (role + acting staff user), target = the account. Never the
/// link, the token or the password.
/// </para>
/// </remarks>
public sealed partial class ParticipantCredentialAdminService
{
    /// <summary>The 409 error code for a disabled account (a link or password for it could never be used).</summary>
    public const string AccountDisabledError = "account-disabled";

    /// <summary>The 409 error code for a temporary password asked for an account that HAS an email (send a reset link).</summary>
    public const string AccountHasEmailError = "account-has-email";

    /// <summary>
    /// The 409 error code while the exercise does not accept passwords (story 22): neither a reset link nor a temporary
    /// password would get anyone in, and a temporary password would sign the person out.
    /// </summary>
    public const string PasswordsOffError = "passwords-off";

    /// <summary>How long a temporary password works (decision 8).</summary>
    public static readonly TimeSpan TemporaryPasswordLifetime = TimeSpan.FromHours(72);

    private const string StaffSessionKind = "staff";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _currentStaffSession;
    private readonly ExerciseFactsReader _factsReader;
    private readonly CredentialTokenService _tokens;
    private readonly JoinUrlBuilder _urls;
    private readonly IPulseMailer _mailer;
    private readonly ParticipantPasswordHasher _hasher;
    private readonly TimeProvider _timeProvider;
    private readonly ISessionConnectionRevoker _connectionRevoker;
    private readonly IExerciseClock? _exerciseClock;
    private readonly ILogger<ParticipantCredentialAdminService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (the only scoping source).</param>
    /// <param name="currentStaffSession">Identifies the authenticated staff caller.</param>
    /// <param name="factsReader">The exercise facts (organization, zone, scenario instant).</param>
    /// <param name="tokens">The credential-token lifecycle.</param>
    /// <param name="urls">The validated <c>Authentication:FrontendBaseUrl</c>.</param>
    /// <param name="mailer">The credential mailer.</param>
    /// <param name="hasher">The participant credential hasher (the one the participant sign-in verifies with).</param>
    /// <param name="timeProvider">The server wall clock (one read per action).</param>
    /// <param name="connectionRevoker">Cuts the live hub connections of the sessions a temporary password ends.</param>
    /// <param name="exerciseClock">The native exercise clock for scenario time, when the host has one.</param>
    /// <param name="logger">Logs a mailer failure (the exception type only) and a failed connection cut.</param>
    public ParticipantCredentialAdminService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor currentStaffSession,
        ExerciseFactsReader factsReader,
        CredentialTokenService tokens,
        JoinUrlBuilder urls,
        IPulseMailer mailer,
        ParticipantPasswordHasher hasher,
        TimeProvider timeProvider,
        ISessionConnectionRevoker connectionRevoker,
        IExerciseClock? exerciseClock = null,
        ILogger<ParticipantCredentialAdminService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(currentStaffSession);
        ArgumentNullException.ThrowIfNull(factsReader);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(urls);
        ArgumentNullException.ThrowIfNull(mailer);
        ArgumentNullException.ThrowIfNull(hasher);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(connectionRevoker);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _currentStaffSession = currentStaffSession;
        _factsReader = factsReader;
        _tokens = tokens;
        _urls = urls;
        _mailer = mailer;
        _hasher = hasher;
        _timeProvider = timeProvider;
        _connectionRevoker = connectionRevoker;
        _exerciseClock = exerciseClock;
        _logger = logger ?? NullLogger<ParticipantCredentialAdminService>.Instance;
    }

    /// <summary>Issues a reset link for the participant <paramref name="accountId"/> (decision 7).</summary>
    /// <param name="accountId">The account id (route value), resolved under the central filter.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<ParticipantCredentialAdminResult> IssueResetLinkAsync(Guid accountId, CancellationToken cancellationToken = default)
    {
        var staff = await ResolveStaffAsync(cancellationToken);
        if (staff is null)
        {
            return ParticipantCredentialAdminResult.Unauthenticated();
        }

        // Checked before the id is read, so it discloses nothing about the id.
        if (!_urls.TryGetParticipantBase(staff.ExerciseId, out var baseUrl))
        {
            return ParticipantCredentialAdminResult.Unavailable();
        }

        var account = await FindAccountAsync(accountId, cancellationToken);
        if (account is null)
        {
            return ParticipantCredentialAdminResult.NotFound();
        }

        if (account.DisabledAt is not null)
        {
            return ParticipantCredentialAdminResult.Conflict(AccountDisabledError);
        }

        if (!staff.PasswordsAllowed)
        {
            return ParticipantCredentialAdminResult.Conflict(PasswordsOffError);
        }

        var email = string.IsNullOrWhiteSpace(account.Email) ? null : account.Email;
        var emailAttempted = email is not null && _mailer.IsConfigured;

        IssuedCredentialToken issued;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            issued = await _tokens.StageIssueAsync(
                CredentialTokenPurposes.Reset,
                CredentialSubject.ForAccount(account.Id),
                staff.OrganizationId,
                issuedByPersonId: staff.StaffUserId,
                staff.Now,
                cancellationToken: cancellationToken);

            _dbContext.TelemetryEvents.Add(ParticipantCredentialTelemetry.ResetIssued(
                staff.ExerciseId, staff.Actor, account.Id, emailAttempted, staff.Time));

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        var resetUrl = ParticipantForgotPasswordService.BuildResetUrl(baseUrl, issued.RawToken);
        if (emailAttempted)
        {
            // The token is committed; a misbehaving mailer must never turn this into a 500 that hides the only copy of the
            // link (the staff reset's S-007 rule). The exception type only.
            try
            {
                await _mailer.SendCredentialLinkAsync(
                    new CredentialMail
                    {
                        Purpose = CredentialTokenPurposes.Reset,
                        Template = CredentialMailTemplate.PasswordReset,
                        ParticipantWorld = true, // #895: no product name, no Pulse support footer (the fiction).
                        RecipientAddress = email!,
                        Link = resetUrl,
                    },
                    cancellationToken);
            }
            catch (Exception exception) when (exception is not OperationCanceledException)
            {
                LogMailerFailed(exception.GetType().Name);
            }
        }

        return ParticipantCredentialAdminResult.ResetLink(resetUrl);
    }

    /// <summary>Sets a one-time temporary password for the participant <paramref name="accountId"/> (decision 8).</summary>
    /// <param name="accountId">The account id (route value), resolved under the central filter.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<ParticipantCredentialAdminResult> SetTemporaryPasswordAsync(Guid accountId, CancellationToken cancellationToken = default)
    {
        var staff = await ResolveStaffAsync(cancellationToken);
        if (staff is null)
        {
            return ParticipantCredentialAdminResult.Unauthenticated();
        }

        var account = await FindAccountAsync(accountId, cancellationToken);
        if (account is null)
        {
            return ParticipantCredentialAdminResult.NotFound();
        }

        if (account.DisabledAt is not null)
        {
            return ParticipantCredentialAdminResult.Conflict(AccountDisabledError);
        }

        if (!staff.PasswordsAllowed)
        {
            return ParticipantCredentialAdminResult.Conflict(PasswordsOffError);
        }

        if (!string.IsNullOrWhiteSpace(account.Email))
        {
            // A participant with an email gets a reset link instead: nobody but them ever sees a password.
            return ParticipantCredentialAdminResult.Conflict(AccountHasEmailError);
        }

        var temporaryPassword = SharedCredentialPasswordGenerator.Generate();
        var hash = _hasher.Hash(temporaryPassword);
        var now = staff.Now;
        var expiresAt = now + TemporaryPasswordLifetime;
        List<Guid> revoked;

        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // One conditional statement (as the reset path does): a Disable, or an email added, that commits between the read
            // above and here leaves the account untouched instead of giving it a temporary password.
            var changed = await _dbContext.Accounts
                .Where(a => a.Id == account.Id
                    && a.ExerciseId == staff.ExerciseId
                    && a.DisabledAt == null
                    && (a.Email == null || a.Email.Trim() == string.Empty))
                .ExecuteUpdateAsync(
                    set => set
                        .SetProperty(a => a.CredentialHash, hash)
                        .SetProperty(a => a.TemporaryPasswordExpiresAt, (DateTimeOffset?)expiresAt)
                        .SetProperty(a => a.FailedLoginCount, 0)
                        .SetProperty(a => a.LockedOutUntil, (DateTimeOffset?)null),
                    cancellationToken);
            if (changed != 1)
            {
                await transaction.RollbackAsync(cancellationToken);
                var current = await _dbContext.Accounts
                    .AsNoTracking()
                    .Where(a => a.Id == account.Id)
                    .Select(a => new { a.DisabledAt, a.Email })
                    .SingleOrDefaultAsync(cancellationToken);
                if (current is null)
                {
                    return ParticipantCredentialAdminResult.NotFound();
                }

                // Disabled wins; otherwise the only other way to lose the update is an email (SQL TRIM strips spaces only,
                // so a tab- or newline-only address lands here too and is still "has an email", never "disabled").
                return ParticipantCredentialAdminResult.Conflict(
                    current.DisabledAt is not null ? AccountDisabledError : AccountHasEmailError);
            }

            // A credential change (§3.3, Copilot review 5): every outstanding token of the account is void, and every live
            // session ends.
            var voided = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                _dbContext, CredentialSubject.ForAccount(account.Id), staff.OrganizationId, now, cancellationToken);
            revoked = await PasswordResetService.StageRevokeAccountSessionsAsync(
                _dbContext, staff.ExerciseId, account.Id, issuedAtOrBefore: null, now, cancellationToken);

            _dbContext.TelemetryEvents.Add(ParticipantCredentialTelemetry.TemporaryPasswordSet(
                staff.ExerciseId, staff.Actor, account.Id, revoked.Count, voided, expiresAt, staff.Time));

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        // The Disable pattern (easy-login Gate-2 S-2): a sign-in whose post-mint re-read ran just before the commit (and so
        // saw the old hash) committed its session before that re-read; this sweep, after the commit, ends it.
        var sweepUntil = _timeProvider.GetUtcNow();
        var late = await PasswordResetService.StageRevokeAccountSessionsAsync(
            _dbContext, staff.ExerciseId, account.Id, sweepUntil, sweepUntil, cancellationToken);
        if (late.Count > 0)
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            revoked.AddRange(late);
        }

        await CutConnectionsAsync(revoked, cancellationToken);
        return ParticipantCredentialAdminResult.TemporaryPassword(temporaryPassword, expiresAt);
    }

    /// <summary>The account by id under the central exercise filter (tracked), or <c>null</c> (unknown or another exercise's).</summary>
    private async Task<Account?> FindAccountAsync(Guid accountId, CancellationToken cancellationToken) =>
        accountId == Guid.Empty
            ? null
            : await _dbContext.Accounts.FirstOrDefaultAsync(a => a.Id == accountId, cancellationToken);

    /// <summary>
    /// The authenticated staff caller on the resolved exercise, or <c>null</c> (fail closed): a live staff session whose
    /// persisted row agrees on owner, kind and bound exercise, on an exercise that exists (<c>ParticipantAccessService</c>).
    /// </summary>
    private async Task<StaffCaller?> ResolveStaffAsync(CancellationToken cancellationToken)
    {
        var current = await _currentStaffSession.GetCurrentStaffSessionAsync(cancellationToken);
        if (current is null)
        {
            return null;
        }

        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // Session is unscoped: looked up by its own id, then re-checked against the accessor and the resolved scope.
        var session = await _dbContext.Sessions
            .AsNoTracking()
            .Where(s => s.Id == current.SessionId)
            .Select(s => new { s.StaffUserId, s.Kind, s.ExerciseId, s.Role })
            .FirstOrDefaultAsync(cancellationToken);
        if (session is null
            || session.StaffUserId != current.StaffUserId
            || !string.Equals(session.Kind, StaffSessionKind, StringComparison.Ordinal)
            || session.ExerciseId != exerciseId)
        {
            return null;
        }

        var facts = await _factsReader.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return null;
        }

        var now = _timeProvider.GetUtcNow();
        return new StaffCaller(
            current.StaffUserId,
            exerciseId,
            facts.OrganizationId,
            new EasyLoginStaffActor(current.StaffUserId, session.Role),
            now,
            EasyLoginEventTime.For(exerciseId, facts, _exerciseClock, now),
            facts.SignInMethods.HasFlag(ExerciseSignInMethods.Password));
    }

    private async Task CutConnectionsAsync(List<Guid> revoked, CancellationToken cancellationToken)
    {
        if (revoked.Count == 0)
        {
            return;
        }

        try
        {
            await _connectionRevoker.RevokeAsync(revoked, cancellationToken);
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            // The sessions are already revoked in the database; a surviving connection is refused on its next call.
            LogConnectionCutFailed(revoked.Count, exception.GetType().Name);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "The participant reset email failed after the link was issued ({ExceptionType}); the link was returned to staff.")]
    private partial void LogMailerFailed(string exceptionType);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "{Count} revoked participant session(s) could not have their live connections cut ({ExceptionType}); the temporary password has committed.")]
    private partial void LogConnectionCutFailed(int count, string exceptionType);

    /// <summary>The resolved staff caller: identity, exercise, its organization, the event actor and the action's clock read.</summary>
    private sealed record StaffCaller(
        Guid StaffUserId,
        Guid ExerciseId,
        Guid OrganizationId,
        EasyLoginStaffActor Actor,
        DateTimeOffset Now,
        EasyLoginEventTime Time,
        bool PasswordsAllowed);
}

/// <summary>The outcome kind of a <see cref="ParticipantCredentialAdminService"/> action.</summary>
public enum ParticipantCredentialAdminOutcome
{
    /// <summary>A reset link was issued — <c>200 {"resetUrl":"…"}</c>, once.</summary>
    ResetLink,

    /// <summary>A temporary password was set — <c>200 {"temporaryPassword":"…","expiresAt":"…"}</c>, once.</summary>
    TemporaryPassword,

    /// <summary>No staff caller on the resolved exercise — 401, fail closed.</summary>
    Unauthenticated,

    /// <summary>Unknown account, or another exercise's — the bare 404.</summary>
    NotFound,

    /// <summary><c>account-disabled</c>, <c>account-has-email</c> or <c>passwords-off</c> — 409.</summary>
    Conflict,

    /// <summary>No frontend base URL is configured, so no link can be built — 503.</summary>
    Unavailable,
}

/// <summary>The result of a <see cref="ParticipantCredentialAdminService"/> action. <see cref="ToString"/> withholds secrets.</summary>
public sealed class ParticipantCredentialAdminResult
{
    private ParticipantCredentialAdminResult(ParticipantCredentialAdminOutcome outcome) => Outcome = outcome;

    /// <summary>Which outcome occurred.</summary>
    public ParticipantCredentialAdminOutcome Outcome { get; }

    /// <summary>The single-use reset link (<see cref="ParticipantCredentialAdminOutcome.ResetLink"/>). Never log it.</summary>
    public string? ResetUrl { get; private init; }

    /// <summary>The temporary password in clear, ONCE (<see cref="ParticipantCredentialAdminOutcome.TemporaryPassword"/>). Never log it.</summary>
    public string? Password { get; private init; }

    /// <summary>When the temporary password stops working.</summary>
    public DateTimeOffset? ExpiresAt { get; private init; }

    /// <summary>The 409 / 503 error code.</summary>
    public string? Error { get; private init; }

    /// <summary>A reset link.</summary>
    /// <param name="resetUrl">The link.</param>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult ResetLink(string resetUrl) =>
        new(ParticipantCredentialAdminOutcome.ResetLink) { ResetUrl = resetUrl };

    /// <summary>A temporary password.</summary>
    /// <param name="password">The password in clear.</param>
    /// <param name="expiresAt">Its expiry.</param>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult TemporaryPassword(string password, DateTimeOffset expiresAt) =>
        new(ParticipantCredentialAdminOutcome.TemporaryPassword) { Password = password, ExpiresAt = expiresAt };

    /// <summary>A 401.</summary>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult Unauthenticated() => new(ParticipantCredentialAdminOutcome.Unauthenticated);

    /// <summary>The bare 404.</summary>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult NotFound() => new(ParticipantCredentialAdminOutcome.NotFound);

    /// <summary>A 409 carrying <paramref name="error"/>.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult Conflict(string error) =>
        new(ParticipantCredentialAdminOutcome.Conflict) { Error = error };

    /// <summary>A 503.</summary>
    /// <returns>The result.</returns>
    public static ParticipantCredentialAdminResult Unavailable() =>
        new(ParticipantCredentialAdminOutcome.Unavailable) { Error = AdminPasswordResetService.LinkUnavailableError };

    /// <inheritdoc />
    public override string ToString() => $"ParticipantCredentialAdminResult {{ Outcome = {Outcome} }}";
}
