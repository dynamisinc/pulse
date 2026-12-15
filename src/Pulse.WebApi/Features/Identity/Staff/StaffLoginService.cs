namespace Pulse.WebApi.Features.Identity.Staff;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The staff-login funnel behind <c>POST /api/auth/staff/login</c> (COR-014). It authenticates the presented
/// credential through the provider-agnostic <see cref="IIdentityProvider"/> seam, resolves / provisions the
/// <c>StaffUser</c> from the returned external identity, validates the staff user is assigned to the requested
/// exercise, and mints a story-03 session by calling the injected <see cref="ISessionIssuer"/> — failing
/// CLOSED (no session) on any authentication or authorization failure. It emits exactly one XC-004 telemetry
/// event per login attempt (success and failure), server-stamped. Scoped lifetime, matching the
/// <see cref="PulseDbContext"/> unit of work it writes through.
/// </summary>
/// <remarks>
/// <para>
/// <b>Active exercise is chosen at login (reconciled with the switcher).</b> The login request carries the
/// exercise the staff human is entering — the "selected active exercise" (AC). It is validated to (a) resolve
/// to a real <see cref="Exercise"/> (Wave-0 deferred DB FKs to the service layer, so a dangling/typo'd id must
/// not persist silently) and (b) be in the caller's <c>StaffAssignment</c> set. The session's role is that
/// assignment's role. Switching later without re-login is <c>POST /api/staff/active-exercise</c>
/// (<see cref="StaffAssignmentService"/>).
/// </para>
/// <para>
/// <b>Server-authoritative &amp; fail-closed.</b> Wall-clock is the server clock (one read shared by the entity
/// mutation and its telemetry). Scenario time is the exercise's stored <see cref="Exercise.CurrentScenarioTime"/>
/// (a documented B2 placeholder until the COR-050 backend clock lands in B3; falls back to the wall clock when
/// unset). A rejected credential yields no session and a failure event that carries NO session identity. The
/// <see cref="IIdentityProvider"/> never logs the secret (NFR-009).
/// </para>
/// <para>
/// <b>Fixed slow-hash work (#602 M-2).</b> Every attempt that reaches credential checking (a valid body naming a real
/// exercise) performs EXACTLY <see cref="SlowVerificationsPerAttempt"/> PBKDF2 verification — the provider's real one for
/// a person with a Pulse password, otherwise a dummy (<see cref="StaffPasswordVerifier.PadTo"/>) — so an unknown handle,
/// an allowlist-only staffer, a locked-out person and a Pulse-password person cost the same KDF work. Every such attempt,
/// success included, then waits out <see cref="StaffSignInTiming.ExerciseBoundSignInFloor"/> (#602 W1), so the non-KDF
/// differences (the failure <c>UPDATE</c>, the telemetry write, session issuance) remain only above that floor.
/// </para>
/// </remarks>
public sealed class StaffLoginService
{
    /// <summary>
    /// The fixed number of slow (PBKDF2) verifications every exercise-bound attempt performs (#602 M-2): at most one
    /// person — the handle's Pulse-password person in the exercise's organization — can ever be verified.
    /// </summary>
    public const int SlowVerificationsPerAttempt = 1;

    private const string StaffSessionKind = "staff";
    private const string SystemActorKind = "system";
    private const string SystemChannel = "system";
    private const string LoginEventType = "login";
    private const string SuccessOutcomePayload = "{\"outcome\":\"success\"}";
    private const string FailureOutcomePayload = "{\"outcome\":\"failure\"}";

    private readonly PulseDbContext _dbContext;
    private readonly IIdentityProvider _identityProvider;
    private readonly StaffPasswordVerifier _passwordVerifier;
    private readonly StaffSignInTiming _signInTiming;
    private readonly ISessionIssuer _sessionIssuer;

    /// <summary>Creates the staff-login funnel over its collaborators.</summary>
    /// <param name="dbContext">The persistence context the StaffUser mutation and telemetry event are written through.</param>
    /// <param name="identityProvider">The provider-agnostic staff authentication seam (Phase-1 Dynamis impl).</param>
    /// <param name="passwordVerifier">
    /// The request's counted slow-hash seam — the SAME instance the provider verifies through — used to pad every attempt
    /// to <see cref="SlowVerificationsPerAttempt"/>.
    /// </param>
    /// <param name="signInTiming">The wall-clock floor every attempt past validation ends at (#602 W1).</param>
    /// <param name="sessionIssuer">The story-03 session-issuance seam this login calls to mint the session.</param>
    public StaffLoginService(
        PulseDbContext dbContext,
        IIdentityProvider identityProvider,
        StaffPasswordVerifier passwordVerifier,
        StaffSignInTiming signInTiming,
        ISessionIssuer sessionIssuer)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(identityProvider);
        ArgumentNullException.ThrowIfNull(passwordVerifier);
        ArgumentNullException.ThrowIfNull(signInTiming);
        ArgumentNullException.ThrowIfNull(sessionIssuer);

        _dbContext = dbContext;
        _identityProvider = identityProvider;
        _passwordVerifier = passwordVerifier;
        _signInTiming = signInTiming;
        _sessionIssuer = sessionIssuer;
    }

    /// <summary>
    /// Authenticates a staff login attempt and, on success, mints a session bound to the selected active
    /// exercise. Emits exactly one XC-004 <c>login</c> event (success or failure) in the same unit of work as
    /// the StaffUser mutation, then issues the session through the story-03 issuer.
    /// </summary>
    /// <param name="request">The login request (username, secret, target exercise). The secret is never logged.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A result the endpoint maps to a status: authenticated (session), invalid (400), rejected (401), or not-assigned (403).</returns>
    public async Task<StaffLoginResult> LoginAsync(StaffLoginRequest request, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        // #602 M-2: an attempt that reaches credential checking ends having performed exactly SlowVerificationsPerAttempt
        // PBKDF2 verifications (the provider's real one, or a dummy). Body / exercise validation (400) precedes any
        // credential or person lookup, so it needs none.
        var attemptStart = _signInTiming.Start();
        var slowVerificationsTarget = _passwordVerifier.SlowVerifications + SlowVerificationsPerAttempt;
        var result = await AuthenticateAndIssueAsync(request, cancellationToken);
        if (result.Outcome != StaffLoginOutcome.Invalid)
        {
            _passwordVerifier.PadTo(slowVerificationsTarget, request.Secret!);

            // #602 W1: then the wall-clock floor on every outcome past validation (success included).
            await _signInTiming.WaitForFloorAsync(attemptStart, _signInTiming.ExerciseBoundSignInFloor, cancellationToken);
        }

        return result;
    }

    private async Task<StaffLoginResult> AuthenticateAndIssueAsync(StaffLoginRequest request, CancellationToken cancellationToken)
    {
        // 1. Validate the request shape (400). Nullable scalars → a missing field is a validation concern.
        var username = request.Username?.Trim();
        if (string.IsNullOrEmpty(username) || username.Length > 256)
        {
            return StaffLoginResult.Invalid("username is required (1-256 characters).");
        }

        // The secret is bounded (DoS guard) but never trimmed / normalized / logged.
        if (string.IsNullOrEmpty(request.Secret) || request.Secret.Length > 1024)
        {
            return StaffLoginResult.Invalid("secret is required (1-1024 characters).");
        }

        if (!Guid.TryParse(request.ExerciseId, out var exerciseId) || exerciseId == Guid.Empty)
        {
            return StaffLoginResult.Invalid("exerciseId must be a non-empty GUID.");
        }

        // 2. Validate the exercise resolves to a real Exercise BEFORE anything is stamped with it (Wave-0
        //    deferred FKs → service-layer validation), and load its scenario-time placeholder + time zone for
        //    the telemetry envelope. Exercise is the scope root (never IExerciseScoped), so this is unfiltered.
        // org-scope-exempt(TenantChecked): exerciseId here IS client-supplied (the login body names the
        // exercise), so this read is deliberately unbounded — a tenant bound would need a tenant that does
        // not exist yet. The cross-customer case is refused below by the explicit
        // `staffUser.OrganizationId != exercise.OrganizationId` check, before any session is issued.
        var exercise = await _dbContext.Exercises
            .AsNoTracking()
            .FirstOrDefaultAsync(e => e.Id == exerciseId, cancellationToken);

        if (exercise is null)
        {
            // No valid exercise → no valid telemetry scope; reject as a client error without a scoped event.
            return StaffLoginResult.Invalid("exerciseId does not resolve to a known exercise.");
        }

        var now = DateTimeOffset.UtcNow;
        var scenarioTime = exercise.CurrentScenarioTime ?? now;

        // 3. identity-auth-roles/15 (Gate-1 M-3): a person with a PULSE password gets the same per-person
        //    lockout and disable as the org sign-in. A locked-out or disabled person is refused with the
        //    uniform failure WITHOUT a real verification (the attempt's padding still spends its fixed PBKDF2
        //    work, #602 M-5). Allowlist-only staff (no Pulse password) are not matched here and get no lockout; but
        //    since #839 a DISABLED allowlist-only staffer is refused too, by the mint's person lock below (it
        //    requires DisabledAt IS NULL).
        var passwordPerson = await PulsePasswordIdentityProvider.FindPasswordPersonAsync(
            _dbContext, username, exercise.OrganizationId, cancellationToken);
        if (passwordPerson is not null && StaffSignInLockout.IsBlocked(passwordPerson, now))
        {
            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, role: null, actingHumanId: null, outcome: FailureOutcomePayload,
                now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: null));
            await _dbContext.SaveChangesAsync(cancellationToken);

            return StaffLoginResult.Rejected();
        }

        // 4. Authenticate through the provider-agnostic seam. Never logs the secret.
        //    identity-auth-roles/16: the credentials carry the exercise's organization so the chained Pulse password
        //    provider can resolve the Person by (org, email); the Dynamis provider ignores it.
        var authentication = await _identityProvider.AuthenticateAsync(
            new StaffCredentials { Username = username, Secret = request.Secret, OrganizationId = exercise.OrganizationId },
            cancellationToken);

        if (authentication.Outcome != StaffAuthenticationOutcome.Authenticated || authentication.Identity is null)
        {
            if (passwordPerson is not null)
            {
                // A failed Pulse-password verification counts toward the person's lockout: one atomic UPDATE executed
                // NOW, in its own statement (#602 L-4), not staged with the failure event saved below.
                await StaffSignInLockout.RecordFailureAsync(_dbContext, passwordPerson, now, cancellationToken);
            }

            // Fail closed: rejected credentials get NO session and a failure event with no session identity.
            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, role: null, actingHumanId: null, outcome: FailureOutcomePayload,
                now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: null));
            await _dbContext.SaveChangesAsync(cancellationToken);

            return StaffLoginResult.Rejected();
        }

        var identity = authentication.Identity;

        // 5. Resolve / provision the StaffUser by external subject (unscoped — findable regardless of scope).
        // org-scope-exempt(ResolutionRoot): this read IS the identity resolution — an IdP subject mapped to a
        // staff human before any session or tenant exists. A tenant bound here would lock every human out.
        var staffUser = await _dbContext.StaffUsers
            .FirstOrDefaultAsync(u => u.ExternalSubject == identity.ExternalSubject, cancellationToken);

        if (staffUser is null)
        {
            var newStaffUserId = Guid.NewGuid();
            staffUser = new StaffUser
            {
                Id = newStaffUserId,
                // exercise-isolation/11 (COR-010): a first-seen staff human joins the CUSTOMER that owns the
                // exercise they are logging in to — the only tenant the server can attribute them to here,
                // and never a client-supplied value. (A multi-customer IdP that carries an org claim plugs in
                // exactly here.) The write-guard rejects an empty tenant, so this is not optional.
                OrganizationId = exercise.OrganizationId,
                ExternalSubject = identity.ExternalSubject,
                DisplayName = identity.DisplayName,
                Username = identity.Username,
                CreatedAt = now,

                // identity-auth-roles/16: the staff facet SHARES its Person's primary key, so a first-seen staff
                // human gets their Person in the same unit of work (no email until invited, A2).
                Person = new Person
                {
                    Id = newStaffUserId,
                    OrganizationId = exercise.OrganizationId,
                    DisplayName = Person.BoundDisplayName(identity.DisplayName),
                    CreatedAt = now,
                },
            };
            _dbContext.StaffUsers.Add(staffUser);
        }
        else
        {
            // Keep the recorded identity fresh from the authoritative provider on each login. The
            // OrganizationId is deliberately NOT refreshed: re-homing a staff human across a customer
            // boundary on a routine login is exactly the silent cross-tenant move story 11 exists to prevent.
            staffUser.DisplayName = identity.DisplayName;
            staffUser.Username = identity.Username;
        }

        // exercise-isolation/11 AC3 — reachability is bounded by the tenant. An assignment alone is no longer
        // sufficient: the staff human and the exercise must belong to the SAME customer. This fails closed
        // (403, no session) and is checked BEFORE the assignment lookup below so a cross-tenant attempt never
        // reveals whether an assignment exists. In the single-customer deployment this can only ever be true;
        // it is the guard that keeps it true once there are two.
        if (staffUser.OrganizationId != exercise.OrganizationId)
        {
            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, role: null, actingHumanId: staffUser.Id.ToString(), outcome: FailureOutcomePayload,
                now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: staffUser.Id));
            await _dbContext.SaveChangesAsync(cancellationToken);

            return StaffLoginResult.NotAssigned();
        }

        // #839: from here the mint is serialized against every change that sweeps this person's sessions (a disable, a
        // credential change, an enrollment removal or role change). ONE transaction takes the person-row lock first —
        // conditioned on the password hash that verified (none, for an allowlist sign-in) and on not being disabled —
        // and only then reads the enrollment and inserts the session. A change that locked first has committed, so a
        // changed person is refused here and a removed enrollment is not found below; a change that locks after this
        // waits for the commit and its sweep sees this session. See PersonSessionLock.
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        var verifiedByPassword = passwordPerson is not null && passwordPerson.Id == staffUser.Id;
        var verifiedPasswordHash = verifiedByPassword ? passwordPerson!.PasswordHash : null;

        // #884: a Pulse-password sign-in identified the person by email; an email change since then refuses this mint.
        var verifiedEmail = verifiedByPassword ? passwordPerson!.Email : null;
        if (!await PersonSessionLock.TryLockForMintAsync(
                _dbContext, staffUser.Id, exercise.OrganizationId, verifiedPasswordHash, verifiedEmail, requireOrgAdmin: false, cancellationToken))
        {
            // S-003: nothing staged on the strength of the replaced person (the display-name refresh, anything tracked)
            // lands, and the lockout counter was never cleared for a password that has since been replaced — only the
            // failure telemetry is written.
            await transaction.RollbackAsync(cancellationToken);
            _dbContext.ChangeTracker.Clear();
            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, role: null, actingHumanId: null, outcome: FailureOutcomePayload,
                now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: null));
            await _dbContext.SaveChangesAsync(cancellationToken);

            return StaffLoginResult.Rejected();
        }

        if (passwordPerson is not null)
        {
            // The Pulse password verified AND is still the person's password (the lock above): clear the counter, as the
            // org sign-in does. Saved with whichever event follows, in this transaction.
            await StaffSignInLockout.RecordSuccessAsync(_dbContext, passwordPerson, cancellationToken);
        }

        // 6. Authorization: the staff user must hold a STAFF enrollment in the selected exercise (identity-auth-roles/16:
        //    Enrollment replaces StaffAssignment; StaffUser.Id == Person.Id). Login runs before any exercise scope
        //    exists, so the central exercise filter would match nothing — it is bypassed and the exercise is named
        //    explicitly instead.
        // org-scope-exempt(TenantChecked): the cross-customer case was refused just above by the explicit
        // `staffUser.OrganizationId != exercise.OrganizationId` comparison, so this read only ever sees the caller's
        // own enrollment in an exercise of the caller's own organization.
        var assignment = await _dbContext.Enrollments
            .IgnoreQueryFilters()
            .Active()
            .AsNoTracking()
            .Where(EnrollmentRoles.IsStaffEnrollment)
            .FirstOrDefaultAsync(a => a.PersonId == staffUser.Id && a.ExerciseId == exerciseId, cancellationToken);

        if (assignment is null)
        {
            // Authenticated but not assigned to this exercise → fail closed (403), no session. We DO know the
            // human here, so the failure event carries actingHumanId for audit (but still no issued session).
            _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
                exerciseId, role: null, actingHumanId: staffUser.Id.ToString(), outcome: FailureOutcomePayload,
                now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: staffUser.Id));
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);

            return StaffLoginResult.NotAssigned();
        }

        var role = assignment.Role;

        // LastLoginAt records the last SUCCESSFUL entry — set only now that auth AND assignment both passed
        // (a rejected credential or an unassigned user never updates it).
        staffUser.LastLoginAt = now;

        // 7. Success: persist the StaffUser mutation AND the single success telemetry event in ONE unit of work
        //    (the write-guard runs here — the scoped telemetry row carries the validated, non-empty ExerciseId).
        _dbContext.TelemetryEvents.Add(BuildLoginTelemetry(
            exerciseId, role: role, actingHumanId: staffUser.Id.ToString(), outcome: SuccessOutcomePayload,
            now: now, scenarioTime: scenarioTime, timeZone: exercise.TimeZone, targetStaffUserId: staffUser.Id));
        await _dbContext.SaveChangesAsync(cancellationToken);

        // 8. Mint the session through the story-03 issuer (it owns Session persistence + the raw token). Staff
        //    sessions bind the StaffUser as both principal and acting-human; no account / persona.
        var issued = await _sessionIssuer.IssueAsync(
            new SessionIssueRequest
            {
                ExerciseId = exerciseId,
                Kind = StaffSessionKind,
                Role = role,
                PrincipalId = staffUser.Id.ToString(),
                ActingHumanId = staffUser.Id.ToString(),
                IsReadOnly = false,
                AccountId = null,
                StaffUserId = staffUser.Id,
                PersonaId = null,
                PersonId = staffUser.Id,
            },
            cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        await _sessionIssuer.CutDeferredConnectionsAsync(issued, cancellationToken);

        // isLead is read LIVE from the enrollment (never stored on the session) — here, the one just authorized.
        return StaffLoginResult.Authenticated(issued, assignment.IsLead);
    }

    /// <summary>
    /// Builds one XC-004 staff-auth telemetry event against the locked v0 envelope: <c>actor.kind: 'system'</c>,
    /// <c>channel: 'system'</c>, event type <c>login</c>. Off-envelope empty strings are null-omitted (the v0
    /// schema types the optional actor ids as <c>min(1).optional()</c>).
    /// </summary>
    internal static TelemetryEvent BuildLoginTelemetry(
        Guid exerciseId,
        string? role,
        string? actingHumanId,
        string outcome,
        DateTimeOffset now,
        DateTimeOffset scenarioTime,
        string timeZone,
        Guid? targetStaffUserId) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        SchemaVersion = "v0",
        ExerciseId = exerciseId,
        EventType = LoginEventType,
        Channel = SystemChannel,
        Actor = new TelemetryActor
        {
            Kind = SystemActorKind,
            Role = string.IsNullOrEmpty(role) ? null : role,
            ActingHumanId = string.IsNullOrEmpty(actingHumanId) ? null : actingHumanId,
        },
        WallClockTime = now,
        ScenarioTime = scenarioTime,
        TimeZone = timeZone,
        Target = targetStaffUserId is null
            ? null
            : new TelemetryTarget { EntityType = "staffUser", EntityId = targetStaffUserId.Value.ToString() },
        Payload = outcome,
        EmittedAt = now,
    };
}

/// <summary>The outcome kind of a <see cref="StaffLoginService.LoginAsync"/> call.</summary>
public enum StaffLoginOutcome
{
    /// <summary>Credentials authenticated, the user is assigned, and a session was issued.</summary>
    Authenticated,

    /// <summary>The request failed validation (missing field / unknown exercise) — the endpoint returns 400.</summary>
    Invalid,

    /// <summary>The credentials were rejected — the endpoint returns 401 (fail closed, no session).</summary>
    Rejected,

    /// <summary>Authenticated but not assigned to the requested exercise — the endpoint returns 403 (no session).</summary>
    NotAssigned,
}

/// <summary>
/// The result of a staff-login attempt. <see cref="StaffLoginOutcome.Authenticated"/> carries the issued
/// session; <see cref="StaffLoginOutcome.Invalid"/> carries a human-readable reason; the fail-closed outcomes
/// carry neither.
/// </summary>
public sealed class StaffLoginResult
{
    private StaffLoginResult(StaffLoginOutcome outcome, SessionIssueResult? issued, string? validationError)
    {
        Outcome = outcome;
        Issued = issued;
        ValidationError = validationError;
    }

    /// <summary>Which outcome occurred.</summary>
    public StaffLoginOutcome Outcome { get; }

    /// <summary>The issued session + raw token(s) — non-null only when <see cref="Outcome"/> is <see cref="StaffLoginOutcome.Authenticated"/>.</summary>
    public SessionIssueResult? Issued { get; }

    /// <summary>The validation message — non-null only when <see cref="Outcome"/> is <see cref="StaffLoginOutcome.Invalid"/>.</summary>
    public string? ValidationError { get; }

    /// <summary>A successful login carrying the issued session.</summary>
    /// <param name="issued">The issuer result.</param>
    /// <returns>An authenticated result.</returns>
    /// <param name="isLead">Whether the authorizing enrollment is the exercise's lead controller (read live).</param>
    public static StaffLoginResult Authenticated(SessionIssueResult issued, bool isLead = false)
    {
        ArgumentNullException.ThrowIfNull(issued);
        return new StaffLoginResult(StaffLoginOutcome.Authenticated, issued, null) { IsLead = isLead };
    }

    /// <summary>Whether the session's enrollment is the lead controller (projected onto <c>Session.isLead</c>).</summary>
    public bool IsLead { get; private init; }

    /// <summary>A rejected request (bad body / unknown exercise).</summary>
    /// <param name="validationError">The human-readable reason.</param>
    /// <returns>An invalid result.</returns>
    public static StaffLoginResult Invalid(string validationError) =>
        new(StaffLoginOutcome.Invalid, null, validationError);

    /// <summary>The fail-closed result for rejected credentials.</summary>
    /// <returns>A rejected result.</returns>
    public static StaffLoginResult Rejected() => new(StaffLoginOutcome.Rejected, null, null);

    /// <summary>The fail-closed result for an authenticated-but-unassigned staff user.</summary>
    /// <returns>A not-assigned result.</returns>
    public static StaffLoginResult NotAssigned() => new(StaffLoginOutcome.NotAssigned, null, null);
}

/// <summary>
/// The <c>POST /api/auth/staff/login</c> request body (camelCase JSON). Every scalar is nullable so a missing
/// field is a validation concern (a 400), never a deserialization failure. The <see cref="Secret"/> is never
/// logged / persisted (NFR-009).
/// </summary>
public sealed class StaffLoginRequest
{
    /// <summary>The staff login handle.</summary>
    public string? Username { get; init; }

    /// <summary>The presented secret — validated, never logged or persisted.</summary>
    public string? Secret { get; init; }

    /// <summary>The exercise being entered — the selected active exercise; validated against the caller's assignments.</summary>
    public string? ExerciseId { get; init; }

    /// <summary>
    /// identity-auth-roles/15 (ADMIN-IDENTITY-MODEL §1.2): the org sign-in handle — the person's email (or, for a legacy
    /// allowlisted staffer with no email yet, their allowlist username). Used only by the org sign-in shape (no
    /// <see cref="ExerciseId"/>); see <see cref="OrgStaffLoginService"/>.
    /// </summary>
    public string? Email { get; init; }

    /// <summary>The org sign-in password — validated, never logged or persisted (NFR-009).</summary>
    public string? Password { get; init; }

    /// <summary>The organization's URL slug (<c>console.&lt;domain&gt;/o/{slug}</c>); absent for the email-first org choice.</summary>
    public string? OrgSlug { get; init; }
}
