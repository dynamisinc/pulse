namespace Pulse.WebApi.Features.Identity.Accounts;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The participant credential-login funnel behind <c>POST /api/auth/login</c> (COR-011). It verifies a
/// <c>{username, password}</c> against an <see cref="Account"/> IN THE HOST-RESOLVED EXERCISE (story 08 →
/// <see cref="IExerciseContext"/>) and, on success, mints a <c>participant</c>-kind story-03 session through the
/// injected <see cref="ISessionIssuer"/>. Everything fails CLOSED: an unresolved host scope, an unknown handle,
/// a credential-less account, or a wrong password all yield NO session. It emits exactly one XC-004 <c>login</c>
/// event per attempt (success AND failure) in the same unit of work as the account mutation. Scoped lifetime,
/// matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical, XC-001/COR-001).</b> The account lookup runs through the B0 GLOBAL query
/// filter, which confines it to <see cref="IExerciseContext.CurrentExerciseId"/> — the host-resolved exercise
/// for this pre-auth request. A handle that exists only in exercise B is therefore INVISIBLE on exercise A's
/// host, so a cross-exercise login can never resolve. The scope is NEVER taken from the request body.
/// </para>
/// <para>
/// <b>No self-registration.</b> This service exposes only login; there is no create-account path here (COR-011 —
/// participants never provision their own accounts; that is the staff-only <see cref="AccountProvisioningService"/>).
/// </para>
/// <para>
/// <b>Server-authoritative &amp; scenario time.</b> Wall-clock is the server clock (one read shared by the
/// account mutation and its telemetry). Scenario time is the exercise's stored
/// <see cref="Exercise.CurrentScenarioTime"/> (a documented B2 placeholder until the COR-050 backend clock lands
/// in B3; falls back to the wall clock when unset). Brute-force lockout is deliberately NOT handled here (it is
/// story 07); per-IP rate limiting is applied at the endpoint (NFR-009). The password is never logged (NFR-009).
/// </para>
/// <para>
/// <b>A Disable racing the sign-in (easy-login Gate-2 W-001, story 03's join pattern).</b> The session is minted FIRST
/// and the account re-read, untracked, after it exists: a Disable committed before the re-read ends the fresh session at
/// once and the attempt is the ordinary <see cref="ParticipantLoginOutcome.RejectedCredential"/> with the wrong-password
/// failure event. A Disable that commits after the re-read reads the sessions to end only AFTER that commit (Gate-2
/// S-2), and this session was committed before the re-read, so the Disable's own sweep ends it. <c>LastLoginAt</c> and
/// the success event are written only once the re-read passes. Every <c>login</c> event carries <c>"method":"password"</c>
/// (easy-login Gate-2 S-1), an additive payload field matching the link and word sign-ins; its clock is unchanged.
/// </para>
/// <para>
/// <b>A password change racing the sign-in (identity-auth-roles/21).</b> The same re-read also requires
/// <c>Account.CredentialHash</c> to still be the hash this attempt verified: a reset or a temporary password committed
/// before the re-read ends the fresh session and the attempt is the ordinary refusal, so a session can never be minted
/// from a password that has already been replaced. (A change that commits after the re-read sweeps the session itself.)
/// </para>
/// <para>
/// <b>A temporary password (identity-auth-roles/21, decision 8).</b> When the account's
/// <see cref="Account.TemporaryPasswordExpiresAt"/> is set: an EXPIRED one is the ordinary refusal (after
/// <c>Verify()</c>, so the timing is unchanged); a verified, unexpired one mints NO session. In one transaction it is SPENT
/// by one conditional statement (<c>CredentialHash</c> and the expiry become <c>null</c>, only while both are still what
/// this attempt read), a 15-minute account <c>reset</c> token is staged
/// (<see cref="CredentialTokenService.StageIssueToVerifiedHolderAsync"/>), and one <c>login</c> event with outcome
/// <c>password-change-required</c> is written; the answer is <see cref="ParticipantLoginOutcome.PasswordChangeRequired"/>
/// carrying the raw token, which the participant page posts to <c>POST /api/auth/password/reset</c>. A lost race (two
/// sign-ins with the same temporary password, or a staff change in between) is the ordinary refusal.
/// </para>
/// </remarks>
public sealed class ParticipantLoginService
{
    /// <summary>
    /// The longest RAW username a login accepts (4 × <see cref="AccountFieldRules.MaxUsernameLength"/>), checked
    /// before sanitizing. Longer is a 400 (DoS guard on an anonymous endpoint).
    /// </summary>
    public const int MaxRawUsernameLength = 4 * AccountFieldRules.MaxUsernameLength;

    private const string ParticipantSessionKind = "participant";
    private const string ParticipantActorKind = "participant";

    /// <summary>The v0 actor kind for an identity-less (failed) attempt — see <see cref="BuildLoginTelemetry"/> (#356).</summary>
    private const string SystemActorKind = "system";
    private const string SystemChannel = "system";
    private const string LoginEventType = "login";
    private const string AttemptedHandleTargetType = "accountHandle";
    private const string SuccessOutcomePayload = "{\"outcome\":\"success\",\"method\":\"password\"}";
    private const string FailureOutcomePayload = "{\"outcome\":\"failure\",\"method\":\"password\"}";
    private const string FallbackTimeZone = "UTC";
    private const string PasswordChangeRequiredPayload = "{\"outcome\":\"password-change-required\",\"method\":\"temporary-password\"}";

    /// <summary>How long the reset token a temporary-password sign-in answers stays redeemable (decision 8: short).</summary>
    public static readonly TimeSpan TemporaryPasswordChangeLifetime = TimeSpan.FromMinutes(15);

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ISessionIssuer _sessionIssuer;
    private readonly ParticipantPasswordHasher _passwordHasher;
    private readonly CredentialTokenService _credentialTokens;

    /// <summary>Creates the participant-login funnel over its collaborators.</summary>
    /// <param name="dbContext">The persistence context the account mutation and telemetry event are written through.</param>
    /// <param name="exerciseContext">The host-resolved exercise scope the login matches an account against.</param>
    /// <param name="sessionIssuer">The story-03 session-issuance seam this login calls to mint the participant session.</param>
    /// <param name="passwordHasher">The slow-KDF credential verifier (constant-time, enumeration-resistant).</param>
    /// <param name="credentialTokens">
    /// Stages the reset token a temporary-password sign-in answers (identity-auth-roles/21); one over the same unit of
    /// work when not supplied.
    /// </param>
    public ParticipantLoginService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ISessionIssuer sessionIssuer,
        ParticipantPasswordHasher passwordHasher,
        CredentialTokenService? credentialTokens = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(sessionIssuer);
        ArgumentNullException.ThrowIfNull(passwordHasher);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _sessionIssuer = sessionIssuer;
        _passwordHasher = passwordHasher;
        _credentialTokens = credentialTokens ?? new CredentialTokenService(dbContext, TimeProvider.System);
    }

    /// <summary>
    /// Authenticates a participant login attempt in the host-resolved exercise and, on success, mints a
    /// participant session. Emits exactly one XC-004 <c>login</c> event (success or failure) in the same unit of
    /// work as the account mutation.
    /// </summary>
    /// <param name="request">The login request (username, password). The password is never logged.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A result the endpoint maps to a status: authenticated (session), invalid input (400), rejected credential (401), or unresolved scope (401).</returns>
    public async Task<ParticipantLoginResult> LoginAsync(ParticipantLoginRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        // 1. Validate the request shape (400). Sanitize the handle identically to how it is sanitized on ingest,
        //    so a legitimate (markup-free) handle round-trips to the stored value. The password is bounded (a DoS
        //    guard on the slow KDF) but never trimmed / normalized / logged.
        var rawUsername = request.Username?.Trim();
        if (string.IsNullOrEmpty(rawUsername))
        {
            return ParticipantLoginResult.Invalid("username is required.");
        }

        if (string.IsNullOrEmpty(request.Password) || request.Password.Length > AccountFieldRules.MaxPasswordLength)
        {
            return ParticipantLoginResult.Invalid($"password is required (1-{AccountFieldRules.MaxPasswordLength} characters).");
        }

        // DoS guard (Wave 1b Gate-2 M-1): this endpoint is ANONYMOUS, so the raw handle is bounded before the
        // sanitizer sees it. The raw cap is 4 × MaxUsernameLength on purpose: a handle that only LOOKS long because
        // of markup still reaches the normal validation below, and a 257-1,024-character handle reaches it too and
        // gets the SAME 400 text from AccountFieldRules.TryNormalizeUsername (the rule accounts are created under,
        // so no stored handle is longer). The two refusals are indistinguishable by message (Wave 3 Gate-2 S-5).
        if (rawUsername.Length > MaxRawUsernameLength)
        {
            return ParticipantLoginResult.Invalid($"username must be at most {AccountFieldRules.MaxUsernameLength} characters.");
        }

        // The same trim → sanitize → trim → length rule the account was stored under, so a legitimate handle
        // round-trips to the stored value and an impossible one is a 400, not a credential check.
        if (!AccountFieldRules.TryNormalizeUsername(rawUsername, out var username, out var usernameError))
        {
            return ParticipantLoginResult.Invalid(usernameError);
        }

        // 2. Scope comes ONLY from the resolved exercise context (host-resolved for this pre-auth request), never
        //    the body. An unresolved scope fails closed (401) with no telemetry — there is no valid exercise to
        //    stamp an event against.
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return ParticipantLoginResult.ScopeUnresolved();
        }

        // 3. R6: the resolved scope must be a live Exercise before anything is stamped with it. Exercise is the
        //    unscoped scope root, so this read is unfiltered.
        // org-scope-exempt(ResolvedScope): scope.Value is the host-resolved exercise from IExerciseContext,
        // never a login-body field, so this read is confined to the exercise the participant reached.
        var exercise = await _dbContext.Exercises
            .AsNoTracking()
            .FirstOrDefaultAsync(e => e.Id == scope.Value, cancellationToken);

        if (exercise is null)
        {
            return ParticipantLoginResult.ScopeUnresolved();
        }

        var now = DateTimeOffset.UtcNow;
        var scenarioTime = exercise.CurrentScenarioTime ?? now;

        // 4. Resolve the account within the host-resolved scope. The GLOBAL query filter confines this to the
        //    resolved exercise — a handle from another exercise is simply invisible (the isolation guarantee).
        //    Tracked (not AsNoTracking): a successful login updates LastLoginAt.
        //    identity-auth-roles/16: the enrollment (role + persona) is loaded with it, under the same filter.
        var account = await _dbContext.Accounts
            .Include(a => a.Enrollment)
            .FirstOrDefaultAsync(a => a.Username == username, cancellationToken);

        // 5. Verify the credential. Verify() runs an equivalent PBKDF2 derivation even when the account is unknown
        //    or credential-less, so timing does not distinguish those cases from a wrong password (enumeration
        //    resistance). A null/empty stored hash can never authenticate.
        var authenticated = _passwordHasher.Verify(account?.CredentialHash, request.Password);

        // easy-login/03 (EL-8): a person staff have DISABLED is refused here too, deliberately AFTER Verify() has run,
        // so the timing, the 401 and the failure event are exactly those of a wrong password. Likewise a legacy account
        // whose enrollment carries a STAFF role (migrated by AdminIdentityFoundation; no longer creatable): this path
        // mints participant-world sessions only (XC-002), the same gate the join-link and day-word paths apply. And, by the
        // same "one rule for all" (2026-10-19), an exercise whose lifecycle refuses participant reads (build, archived,
        // unknown) admits no sign-in: the identical refusal, so the response never reveals the lifecycle state.
        // identity-auth-roles/22: an exercise that does not allow passwords is the identical refusal too.
        // identity-auth-roles/21: an EXPIRED temporary password is the identical refusal (also after Verify()).
        if (account is null || !authenticated || account.DisabledAt is not null
            || !ParticipantSessionRequests.IsParticipantWorldRole(account.Enrollment.Role)
            || !ExerciseLifecycleStates.IsParticipantSignInAllowed(exercise.Status)
            || !exercise.SignInMethods.HasFlag(ExerciseSignInMethods.Password)
            || (account.TemporaryPasswordExpiresAt is { } expired && expired <= now))
        {
            // Fail closed: no session, and a failure event with NO session identity (target = the sanitized
            // attempted handle for audit). One SaveChanges — the write-guard runs here against the valid scope.
            return await RejectAsync(scope.Value, now, scenarioTime, exercise.TimeZone, username, cancellationToken);
        }

        // The hash this attempt verified: the post-mint re-read (step 7) and the temporary-password spend both require it.
        var verifiedHash = account.CredentialHash;

        // identity-auth-roles/21 (decision 8): a verified, unexpired TEMPORARY password mints no session.
        if (account.TemporaryPasswordExpiresAt is { } temporaryExpiresAt)
        {
            return await SpendTemporaryPasswordAsync(
                account, verifiedHash!, temporaryExpiresAt, exercise.OrganizationId, scope.Value, now, scenarioTime, exercise.TimeZone, username, cancellationToken);
        }

        // 6. Mint the participant session through the story-03 issuer (it owns Session persistence + the raw
        //    token). Bound exercise = the host-resolved scope; principal/persona/acting-human come from the
        //    account. ActingHumanId derives from the account id when the account carries none (COR-018 1:1 case).
        //    Nothing about the sign-in is recorded yet: nothing is pending, so the issuer commits only the session.
        var issued = await _sessionIssuer.IssueAsync(
            new SessionIssueRequest
            {
                ExerciseId = scope.Value,
                Kind = ParticipantSessionKind,
                Role = account.Enrollment.Role,
                PrincipalId = account.Id.ToString(),
                ActingHumanId = string.IsNullOrEmpty(account.ActingHumanId) ? account.Id.ToString() : account.ActingHumanId,
                IsReadOnly = false,
                AccountId = account.Id,
                StaffUserId = null,
                PersonaId = account.Enrollment.PersonaId,
                PersonId = account.Enrollment.PersonId,
            },
            cancellationToken);

        // 7. easy-login Gate-2 W-001: re-read the account, untracked, now that the session exists. A Disable committed
        //    before this read fails the check (its sweep may have run before the session existed). One that commits
        //    after it sweeps only after committing (Gate-2 S-2), when this session already exists, so it ends it.
        var accountId = account.Id;
        // identity-auth-roles/21: and the hash must still be the one verified (a reset / temporary password racing it).
        var stillEnabled = await _dbContext.Accounts
            .AsNoTracking()
            .AnyAsync(
                a => a.ExerciseId == scope.Value && a.Id == accountId && a.DisabledAt == null && a.CredentialHash == verifiedHash,
                cancellationToken);

        if (!stillEnabled)
        {
            // End the session just minted (explicit ExerciseId: Session is unscoped) and refuse exactly as a disabled
            // account is refused above, in one unit of work. No success event was written for it.
            var issuedId = issued.Session.Id;
            var raced = await _dbContext.Sessions
                .FirstOrDefaultAsync(s => s.Id == issuedId && s.ExerciseId == scope.Value, cancellationToken);
            if (raced is not null)
            {
                raced.RevokedAt ??= DateTimeOffset.UtcNow;
            }

            return await RejectAsync(scope.Value, now, scenarioTime, exercise.TimeZone, username, cancellationToken);
        }

        // 8. Success: record the last successful login and emit one success event in ONE unit of work with the
        //    mutation (the write-guard validates the scoped telemetry row carries the non-empty ExerciseId), only
        //    now that the account is known to be enabled after its session exists.
        account.LastLoginAt = now;
        _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
            scope.Value, participantId: account.Id.ToString(), outcome: SuccessOutcomePayload, now: now,
            scenarioTime: scenarioTime, timeZone: exercise.TimeZone, attemptedHandle: null));
        await _dbContext.SaveChangesAsync(cancellationToken);

        return ParticipantLoginResult.Authenticated(issued);
    }

    /// <summary>
    /// Spends a verified, unexpired temporary password (decision 8): ONE conditional statement clears the hash and the
    /// expiry only while both are still what this attempt read (so two sign-ins with the same temporary password cannot
    /// both win, and a staff change in between wins over it), a short-lived account reset token is staged, and one
    /// <c>login</c> event (<c>password-change-required</c>) is written — all in one transaction. No session is minted.
    /// </summary>
    private async Task<ParticipantLoginResult> SpendTemporaryPasswordAsync(
        Account account,
        string verifiedHash,
        DateTimeOffset temporaryExpiresAt,
        Guid organizationId,
        Guid exerciseId,
        DateTimeOffset now,
        DateTimeOffset scenarioTime,
        string timeZone,
        string attemptedHandle,
        CancellationToken cancellationToken)
    {
        var accountId = account.Id;
        IssuedCredentialToken issued;
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            var spent = await _dbContext.Accounts
                .Where(a => a.ExerciseId == exerciseId
                    && a.Id == accountId
                    && a.DisabledAt == null
                    && a.CredentialHash == verifiedHash
                    && a.TemporaryPasswordExpiresAt == temporaryExpiresAt)
                .ExecuteUpdateAsync(
                    set => set
                        .SetProperty(a => a.CredentialHash, (string?)null)
                        .SetProperty(a => a.TemporaryPasswordExpiresAt, (DateTimeOffset?)null),
                    cancellationToken);
            if (spent != 1)
            {
                await transaction.RollbackAsync(cancellationToken);
                return await RejectAsync(exerciseId, now, scenarioTime, timeZone, attemptedHandle, cancellationToken);
            }

            issued = await _credentialTokens.StageIssueToVerifiedHolderAsync(
                CredentialSubject.ForAccount(accountId), organizationId, now, TemporaryPasswordChangeLifetime, cancellationToken);

            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, participantId: accountId.ToString(), outcome: PasswordChangeRequiredPayload, now: now,
                scenarioTime: scenarioTime, timeZone: timeZone, attemptedHandle: null));
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        return ParticipantLoginResult.PasswordChangeRequired(issued.RawToken);
    }

    /// <summary>
    /// The fail-closed refusal: one identity-less failure event (target = the sanitized attempted handle), saved with
    /// anything the caller staged (a raced session's revocation) in one <c>SaveChanges</c>.
    /// </summary>
    private async Task<ParticipantLoginResult> RejectAsync(
        Guid exerciseId,
        DateTimeOffset now,
        DateTimeOffset scenarioTime,
        string timeZone,
        string attemptedHandle,
        CancellationToken cancellationToken)
    {
        _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
            exerciseId, participantId: null, outcome: FailureOutcomePayload, now: now,
            scenarioTime: scenarioTime, timeZone: timeZone, attemptedHandle: attemptedHandle));
        await _dbContext.SaveChangesAsync(cancellationToken);

        return ParticipantLoginResult.RejectedCredential();
    }

    /// <summary>
    /// Builds one XC-004 participant-login event against the locked v0 envelope: <c>channel: 'system'</c>, event
    /// type <c>login</c>. On SUCCESS the actor is the participant (<c>actor.kind: 'participant'</c> +
    /// <c>participantId</c> = the account id); on FAILURE no account was resolved, so the actor is the SYSTEM
    /// recording an identity-less attempt (<c>actor.kind: 'system'</c>) and <c>target</c> carries the sanitized
    /// attempted handle instead. All off-envelope empty strings are null-omitted (the v0 schema types optional
    /// ids as <c>min(1).optional()</c>).
    /// </summary>
    /// <remarks>
    /// The actor kind is DERIVED from whether an identity was resolved, never hardcoded (#356). The v0 envelope
    /// conditionally requires <c>actor.participantId</c> whenever <c>actor.kind</c> is <c>'participant'</c>
    /// (<c>telemetryEventV0Schema.superRefine</c> / <see cref="TelemetryEnvelopeRules"/>), so claiming the
    /// participant kind for an attempt that resolved NO participant emits a row the <c>POST /api/telemetry</c>
    /// ingest mirror rejects with a 400 — and which the <c>PulseDbContext</c> write-guard now blocks outright.
    /// <c>'system'</c> is the correct kind for an identity-less auth attempt and matches what the sibling
    /// <c>StaffLoginService</c> and <c>SharedReadOnlyLoginService</c> already stamp.
    /// </remarks>
    private static TelemetryEvent BuildLoginTelemetry(
        Guid exerciseId,
        string? participantId,
        string outcome,
        DateTimeOffset now,
        DateTimeOffset scenarioTime,
        string timeZone,
        string? attemptedHandle) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        SchemaVersion = "v0",
        ExerciseId = exerciseId,
        EventType = LoginEventType,
        Channel = SystemChannel,
        Actor = new TelemetryActor
        {
            // Derived, not hardcoded: an identity-less (failed) attempt is a SYSTEM actor, because the v0
            // envelope requires participantId whenever kind is 'participant' (#356).
            Kind = string.IsNullOrEmpty(participantId) ? SystemActorKind : ParticipantActorKind,
            ParticipantId = string.IsNullOrEmpty(participantId) ? null : participantId,
        },
        WallClockTime = now,
        ScenarioTime = scenarioTime,
        TimeZone = string.IsNullOrEmpty(timeZone) ? FallbackTimeZone : timeZone,
        Target = string.IsNullOrEmpty(attemptedHandle)
            ? null
            : new TelemetryTarget { EntityType = AttemptedHandleTargetType, EntityId = attemptedHandle },
        Payload = outcome,
        EmittedAt = now,
    };
}

/// <summary>The outcome kind of a <see cref="ParticipantLoginService.LoginAsync"/> call.</summary>
public enum ParticipantLoginOutcome
{
    /// <summary>Credentials verified against an in-exercise account and a participant session was issued.</summary>
    Authenticated,

    /// <summary>The request failed validation (missing/oversized field) — the endpoint returns 400.</summary>
    Invalid,

    /// <summary>The credential was rejected (unknown handle / credential-less / wrong password / disabled account / an exercise whose lifecycle refuses participant reads) — 401, fail closed.</summary>
    RejectedCredential,

    /// <summary>No exercise scope resolved from the host — the endpoint returns 401 (fail closed, no telemetry).</summary>
    ScopeUnresolved,

    /// <summary>
    /// identity-auth-roles/21 (decision 8): a verified, unexpired TEMPORARY password was spent and NO session was minted;
    /// the endpoint answers <c>200 {"passwordChangeRequired":true,"resetToken":"…"}</c>, no-store.
    /// </summary>
    PasswordChangeRequired,
}

/// <summary>
/// The result of a participant-login attempt. <see cref="ParticipantLoginOutcome.Authenticated"/> carries the
/// issued session; <see cref="ParticipantLoginOutcome.Invalid"/> carries a reason; the fail-closed outcomes carry
/// neither.
/// </summary>
public sealed class ParticipantLoginResult
{
    private ParticipantLoginResult(ParticipantLoginOutcome outcome, SessionIssueResult? issued, string? validationError)
    {
        Outcome = outcome;
        Issued = issued;
        ValidationError = validationError;
    }

    /// <summary>Which outcome occurred.</summary>
    public ParticipantLoginOutcome Outcome { get; }

    /// <summary>The issued session + raw token(s) — non-null only when <see cref="Outcome"/> is <see cref="ParticipantLoginOutcome.Authenticated"/>.</summary>
    public SessionIssueResult? Issued { get; }

    /// <summary>The validation message — non-null only when <see cref="Outcome"/> is <see cref="ParticipantLoginOutcome.Invalid"/>.</summary>
    public string? ValidationError { get; }

    /// <summary>
    /// The raw short-lived reset token — non-null only when <see cref="Outcome"/> is
    /// <see cref="ParticipantLoginOutcome.PasswordChangeRequired"/>. A bearer credential: never log it.
    /// </summary>
    public string? ResetToken { get; private init; }

    /// <summary>A spent temporary password: no session, a short-lived reset token instead.</summary>
    /// <param name="resetToken">The raw reset token.</param>
    /// <returns>A password-change-required result.</returns>
    public static ParticipantLoginResult PasswordChangeRequired(string resetToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(resetToken);
        return new ParticipantLoginResult(ParticipantLoginOutcome.PasswordChangeRequired, null, null) { ResetToken = resetToken };
    }

    /// <inheritdoc />
    public override string ToString() => $"ParticipantLoginResult {{ Outcome = {Outcome} }}";

    /// <summary>A successful login carrying the issued session.</summary>
    /// <param name="issued">The issuer result.</param>
    /// <returns>An authenticated result.</returns>
    public static ParticipantLoginResult Authenticated(SessionIssueResult issued)
    {
        ArgumentNullException.ThrowIfNull(issued);
        return new ParticipantLoginResult(ParticipantLoginOutcome.Authenticated, issued, null);
    }

    /// <summary>A rejected request (bad body).</summary>
    /// <param name="validationError">The human-readable reason.</param>
    /// <returns>An invalid result.</returns>
    public static ParticipantLoginResult Invalid(string validationError) =>
        new(ParticipantLoginOutcome.Invalid, null, validationError);

    /// <summary>The fail-closed result for a rejected credential.</summary>
    /// <returns>A rejected-credential result.</returns>
    public static ParticipantLoginResult RejectedCredential() =>
        new(ParticipantLoginOutcome.RejectedCredential, null, null);

    /// <summary>The fail-closed result for an unresolved host scope.</summary>
    /// <returns>A scope-unresolved result.</returns>
    public static ParticipantLoginResult ScopeUnresolved() =>
        new(ParticipantLoginOutcome.ScopeUnresolved, null, null);
}
