namespace Pulse.WebApi.Features.Identity.Staff;

using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The ORG staff sign-in (identity-auth-roles/15, COR-077, ADMIN-IDENTITY-MODEL §1.2): <c>POST /api/auth/staff/login
/// {orgSlug?, email, password}</c> and <c>POST /api/auth/staff/login/choose {choiceToken, orgSlug}</c>. Staff sign in
/// to an ORGANIZATION, not an exercise; the session is minted org-scope (<see cref="Session.ExerciseId"/> null) for an
/// org admin, otherwise on the person's most recently used staff enrollment in that organization. The exercise-bound
/// request shape (<c>{username, secret, exerciseId}</c>) stays on <see cref="StaffLoginService"/>, unchanged.
/// </summary>
/// <remarks>
/// <para>
/// <b>The host implies the organization (identity-auth-roles/27, #835).</b> A body with no <c>orgSlug</c> sent to a host
/// that resolved to an exercise is signed in to THAT exercise's organization, exactly as if the organization's slug had
/// been sent: one candidate, never an org choice. A non-org-admin then lands on their staff enrollment in the host
/// exercise when they hold one, otherwise on their most recently used enrollment as before; an org admin still gets org
/// scope. An explicit <c>orgSlug</c> always wins over the host, and an unresolved host keeps the slugless email-first
/// path. A person who is not in the host exercise's organization gets the uniform refusal (they use <c>/o/{slug}</c>).
/// </para>
/// <para>
/// <b>Credentials.</b> Verification goes through the chained <see cref="IIdentityProvider"/> (§1.3): the Pulse password
/// when the person has one, else the Dynamis allowlist keyed on <see cref="StaffUser.ExternalSubject"/>. A verified
/// identity counts for a candidate only when its staff facet IS that candidate person, in that candidate's
/// organization. A subject with no staff facet is never provisioned here (there is no organization to put it in).
/// </para>
/// <para>
/// <b>Lockout attribution (slugless).</b> Up to <see cref="MaxCandidates"/> people share the email across
/// organizations. Locked-out (or disabled) candidates are never verified for real (so they neither count a failure nor
/// unlock). The failure counter goes up only when the attempt fails AS A WHOLE (no candidate verified) — then each tried
/// candidate gets one failure, recorded atomically (<see cref="StaffSignInLockout.RecordFailureAsync"/>); a success in
/// one org never counts against the same email's person in another.
/// </para>
/// <para>
/// <b>Fixed slow-hash work (#602 M-2 / M-5).</b> Every sign-in attempt that passes body validation performs EXACTLY
/// <see cref="SlowVerificationsPerAttempt"/> PBKDF2 verifications: the real ones the provider performs (one per tried
/// candidate with a Pulse password), padded with dummy ones (<see cref="StaffPasswordVerifier.PadTo"/>). So an unknown
/// slug, an unknown email, an allowlist-only staffer, a locked candidate, one or five candidates, success and failure all
/// cost the same KDF work: the slow-hash count does not vary with existence, lock state or candidate count.
/// </para>
/// <para>
/// <b>Plus a wall-clock floor (#602 W1).</b> Equal KDF work alone still leaves the non-KDF work different:
/// <list type="bullet">
///   <item><description>database round-trips (the candidate, slug and staff-facet reads);</description></item>
///   <item><description>the atomic failure <c>UPDATE</c> of each tried candidate, which an unknown email never does;</description></item>
///   <item><description>the audit and telemetry writes;</description></item>
///   <item><description>session issuance on success.</description></item>
/// </list>
/// So every attempt that passed body validation, success included, then waits until
/// <see cref="StaffSignInTiming.OrgSignInFloor"/> has elapsed since it started (<see cref="StaffSignInTiming"/>). The
/// claim is exactly this: equal KDF work plus a wall-clock floor. Residual differences remain only for an attempt whose
/// work runs past the floor, which the defaults are sized to avoid in steady state. Those are bounded by the per-IP
/// staff-login rate limiter and are not claimed uniform. The org choice (<see cref="ChooseAsync"/>) has no floor: it
/// verifies no password, and its paths differ only for a caller who already holds a valid 256-bit choice token, which
/// itself discloses the candidate orgs.
/// </para>
/// <para>
/// <b>The org choice (#602 L-3).</b> A choice is redeemable only from the IP hash it was created from (a mismatch is the
/// uniform refusal and leaves the choice unconsumed), and spent choices are purged opportunistically, in a bounded batch,
/// whenever a choice is created or redeemed (on redemption only past the refusal checks, so a refusal's timing never
/// depends on the backlog): every EXPIRED choice — which is every consumed one too, at most
/// <see cref="ChoiceLifetime"/> after it was issued (a consumed choice is kept until then, so a redemption in flight and
/// the audit trail still see it).
/// </para>
/// <para>
/// <b>Uniform 401.</b> Every refusal (unknown slug, unknown email, wrong password, locked out, no grant, a foreign or
/// spent choice) is the same empty 401. Orgs are disclosed only after the password verified for them.
/// </para>
/// <para>
/// <b>Audit (§7.5).</b> Org-scope sign-in success and refusal and the org choice are <see cref="OrgAuditEvent"/>s in the
/// organization they concern. A sign-in landing on an exercise is the exercise's XC-004 <c>login</c>
/// <see cref="TelemetryEvent"/>, exactly like the exercise-bound path. An attempt with no resolvable organization goes
/// only to the structured application log (a hashed handle — never the password).
/// </para>
/// </remarks>
public sealed partial class OrgStaffLoginService
{
    /// <summary>The most people one slugless sign-in verifies against (bounds the PBKDF2 work per request).</summary>
    public const int MaxCandidates = 5;

    /// <summary>The audit kind of an org sign-in (outcome <see cref="SuccessOutcome"/> or <see cref="RefusedOutcome"/>).</summary>
    public const string SignInAuditKind = "org.signin";

    /// <summary>The audit kind of a consumed org choice.</summary>
    public const string ChoiceAuditKind = "org.signin.choice";

    /// <summary>The audit outcome of a successful sign-in / choice.</summary>
    public const string SuccessOutcome = "success";

    /// <summary>The audit outcome of a refused sign-in.</summary>
    public const string RefusedOutcome = "refused";

    /// <summary>
    /// The fixed number of slow (PBKDF2) verifications every validated sign-in attempt performs (#602 M-2 / M-5): the most
    /// any attempt can need — one per candidate, at most <see cref="MaxCandidates"/>.
    /// </summary>
    public const int SlowVerificationsPerAttempt = MaxCandidates;

    /// <summary>The most expired (incl. expired consumed) choices one opportunistic purge removes (#602 L-3).</summary>
    public const int ChoicePurgeBatchSize = 100;

    /// <summary>The longest accepted choice token (the issued token is 64 hex characters).</summary>
    public const int MaxChoiceTokenLength = 256;

    /// <summary>How long an org choice may be redeemed.</summary>
    public static readonly TimeSpan ChoiceLifetime = TimeSpan.FromMinutes(2);

    private const string StaffSessionKind = "staff";
    private const int MaxPasswordLength = 1024;
    private const string SuccessTelemetryPayload = "{\"outcome\":\"success\"}";

    private readonly PulseDbContext _dbContext;
    private readonly IIdentityProvider _identityProvider;
    private readonly StaffPasswordVerifier _passwordVerifier;
    private readonly StaffSignInTiming _signInTiming;
    private readonly ISessionIssuer _sessionIssuer;
    private readonly ILogger<OrgStaffLoginService> _logger;

    /// <summary>Creates the org sign-in over its collaborators.</summary>
    /// <param name="dbContext">The persistence context (people, choices, audit, telemetry).</param>
    /// <param name="identityProvider">The chained staff provider (Pulse password, then the Dynamis allowlist).</param>
    /// <param name="passwordVerifier">
    /// The request's counted slow-hash seam — the SAME instance the provider verifies through — used to pad every attempt
    /// to <see cref="SlowVerificationsPerAttempt"/>.
    /// </param>
    /// <param name="signInTiming">The wall-clock floor every validated attempt ends at (#602 W1).</param>
    /// <param name="sessionIssuer">The session-issuance seam.</param>
    /// <param name="logger">The structured log the no-resolvable-org attempts go to (never secrets).</param>
    public OrgStaffLoginService(
        PulseDbContext dbContext,
        IIdentityProvider identityProvider,
        StaffPasswordVerifier passwordVerifier,
        StaffSignInTiming signInTiming,
        ISessionIssuer sessionIssuer,
        ILogger<OrgStaffLoginService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(identityProvider);
        ArgumentNullException.ThrowIfNull(passwordVerifier);
        ArgumentNullException.ThrowIfNull(signInTiming);
        ArgumentNullException.ThrowIfNull(sessionIssuer);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _identityProvider = identityProvider;
        _passwordVerifier = passwordVerifier;
        _signInTiming = signInTiming;
        _sessionIssuer = sessionIssuer;
        _logger = logger;
    }

    /// <summary>
    /// Whether a login body is the ORG shape (no <c>exerciseId</c>, and any of <c>email</c> / <c>password</c> /
    /// <c>orgSlug</c>). Every other body keeps going to the exercise-bound <see cref="StaffLoginService"/>, unchanged.
    /// </summary>
    /// <param name="request">The login body.</param>
    /// <returns><c>true</c> for the org shape.</returns>
    public static bool IsOrgShape(StaffLoginRequest request)
    {
        ArgumentNullException.ThrowIfNull(request);
        return request.ExerciseId is null
            && (request.Email is not null || request.Password is not null || request.OrgSlug is not null);
    }

    /// <summary>Signs a staff human in to an organization (by slug, or email-first with an org choice).</summary>
    /// <param name="request">The org-shape login body.</param>
    /// <param name="remoteIp">The caller's IP (hashed onto a created choice; never stored in the clear).</param>
    /// <param name="hostExerciseId">
    /// The exercise the request HOST resolved to (<c>ExerciseResolutionHttpContextItems.GetHostResolvedExerciseId</c>), or
    /// <c>null</c> when it resolved to none. With no <c>orgSlug</c>, a resolved host scopes the sign-in to that exercise's
    /// organization and is the preferred landing exercise of a non-org-admin enrolled in it (identity-auth-roles/27).
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A session, an org choice, a validation failure (400), or the uniform refusal (401).</returns>
    public async Task<OrgStaffLoginResult> LoginAsync(
        StaffLoginRequest request,
        string? remoteIp,
        Guid? hostExerciseId = null,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);
        var attemptStart = _signInTiming.Start();

        var handle = request.Email?.Trim();
        if (string.IsNullOrEmpty(handle) || handle.Length > Person.MaxEmailLength)
        {
            return OrgStaffLoginResult.Invalid($"email is required (1-{Person.MaxEmailLength} characters).");
        }

        if (string.IsNullOrEmpty(request.Password) || request.Password.Length > MaxPasswordLength)
        {
            return OrgStaffLoginResult.Invalid($"password is required (1-{MaxPasswordLength} characters).");
        }

        var slug = NormalizeSlug(request.OrgSlug);
        if (slug is { Length: > Organization.MaxSlugLength })
        {
            return OrgStaffLoginResult.Invalid($"orgSlug must be at most {Organization.MaxSlugLength} characters.");
        }

        var now = DateTimeOffset.UtcNow;
        var email = PulsePasswordIdentityProvider.NormalizeEmail(handle);

        // #602 M-2 / M-5: whatever path the attempt takes, it ends having performed exactly SlowVerificationsPerAttempt
        // PBKDF2 verifications (the provider's real ones, padded with dummies here).
        var slowVerificationsTarget = _passwordVerifier.SlowVerifications + SlowVerificationsPerAttempt;
        OrgStaffLoginResult result;
        if (slug is not null)
        {
            // An explicit slug always wins over the host.
            result = await LoginWithSlugAsync(handle, email, request.Password, slug, now, cancellationToken);
        }
        else if (await FindHostOrganizationAsync(hostExerciseId, cancellationToken) is { } hostOrganizationId)
        {
            // identity-auth-roles/27: the host implies the organization (the slug path, keyed on its id), and the host
            // exercise is the preferred landing. This read runs inside the padding and the floor below like every other.
            result = await LoginInOrganizationAsync(
                handle, email, request.Password, hostOrganizationId, preferredExerciseId: hostExerciseId, now, cancellationToken);
        }
        else
        {
            result = await LoginWithoutSlugAsync(handle, email, request.Password, remoteIp, now, cancellationToken);
        }

        _passwordVerifier.PadTo(slowVerificationsTarget, request.Password);

        // #602 W1: then the wall-clock floor, on EVERY validated outcome (success included), so the non-KDF differences
        // (failure UPDATEs, audit writes, session issue) hide under it.
        await _signInTiming.WaitForFloorAsync(attemptStart, _signInTiming.OrgSignInFloor, cancellationToken);
        return result;
    }

    /// <summary>
    /// The hash of a caller IP stored on (and compared against) a <see cref="LoginChoice"/>: SHA-256 of <c>ip:</c> plus
    /// the forwarded-headers-resolved remote address (<c>unknown</c> when absent). Never the raw address.
    /// </summary>
    /// <param name="remoteIp">The caller's IP.</param>
    /// <returns>The hex hash.</returns>
    public static string HashChoiceIp(string? remoteIp) =>
        SessionTokens.Hash("ip:" + (string.IsNullOrEmpty(remoteIp) ? "unknown" : remoteIp));

    /// <summary>
    /// Redeems an org choice: mints the session for the chosen candidate organization, consuming the WHOLE choice in
    /// one statement guarded by <c>ConsumedAt IS NULL</c>. Changes no credential.
    /// </summary>
    /// <param name="request">The choice token and the chosen slug.</param>
    /// <param name="remoteIp">
    /// The caller's IP (forwarded-headers resolved, as at creation). The choice redeems only from the IP hash it was created
    /// from (#602 L-3); a mismatch is the uniform refusal and leaves the choice unconsumed.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A session, a validation failure (400), or the uniform refusal (401).</returns>
    public async Task<OrgStaffLoginResult> ChooseAsync(
        StaffLoginChooseRequest request,
        string? remoteIp,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(request);

        var token = request.ChoiceToken?.Trim();
        if (string.IsNullOrEmpty(token) || token.Length > MaxChoiceTokenLength)
        {
            return OrgStaffLoginResult.Invalid($"choiceToken is required (1-{MaxChoiceTokenLength} characters).");
        }

        var slug = NormalizeSlug(request.OrgSlug);
        if (slug is null || slug.Length > Organization.MaxSlugLength)
        {
            return OrgStaffLoginResult.Invalid($"orgSlug is required (1-{Organization.MaxSlugLength} characters).");
        }

        var now = DateTimeOffset.UtcNow;
        var tokenHash = SessionTokens.Hash(token);

        // LoginChoice is an unscoped resolution root, looked up by its token hash.
        var choice = await _dbContext.LoginChoices
            .AsNoTracking()
            .FirstOrDefaultAsync(c => c.TokenHash == tokenHash, cancellationToken);

        // #602 L-3: a choice presented from another IP than the one it was created from is the SAME uniform refusal as an
        // unknown token (no oracle), and is left unconsumed.
        // #602 review S4: the server-only refusal reason goes to the log; the HTTP response stays the uniform empty 401.
        var refusal = choice is null ? "unknown"
            : choice.ConsumedAt is not null ? "spent"
            : choice.ExpiresAt <= now ? "expired"
            : !CryptographicOperations.FixedTimeEquals(
                Encoding.UTF8.GetBytes(choice.CreatedFromIpHash),
                Encoding.UTF8.GetBytes(HashChoiceIp(remoteIp))) ? "ip-mismatch"
            : null;
        if (refusal is not null || choice is null)
        {
            LogChoiceRefused(refusal ?? "unknown");
            return OrgStaffLoginResult.Rejected();
        }

        var organization = await FindOrganizationAsync(slug, cancellationToken);

        // Only a CANDIDATE organization of this choice is accepted; any other slug (foreign, unknown) is the uniform
        // refusal and leaves the choice unconsumed.
        var candidate = organization is null
            ? null
            : await _dbContext.LoginChoiceCandidates
                .AsNoTracking()
                .FirstOrDefaultAsync(c => c.ChoiceId == choice.Id && c.OrganizationId == organization.Id, cancellationToken);

        if (organization is null || candidate is null)
        {
            LogChoiceRefused("non-candidate-org");
            return OrgStaffLoginResult.Rejected();
        }

        // #660 S-3: the opportunistic purge runs only once the request presents a live, own-IP choice for a candidate
        // org — never on the refusal paths above, so their timing does not depend on the purge backlog.
        await PurgeSpentChoicesAsync(now, cancellationToken);

        // Consume the whole choice atomically: one statement, guarded so a token can never mint twice (or for a
        // second organization). Consumed before minting — a later refusal leaves it spent (fail closed).
        var consumed = await _dbContext.LoginChoices
            .Where(c => c.Id == choice.Id && c.ConsumedAt == null && c.ExpiresAt > now)
            .ExecuteUpdateAsync(set => set.SetProperty(c => c.ConsumedAt, now), cancellationToken);

        if (consumed != 1)
        {
            LogChoiceRefused("spent");
            return OrgStaffLoginResult.Rejected();
        }

        var person = await _dbContext.People
            .InOrganization(organization.Id)
            .FirstOrDefaultAsync(p => p.Id == candidate.PersonId, cancellationToken);

        // A credential change after the choice was verified (§3.3) — or a lockout / disable since — refuses it.
        var choiceCreatedAt = choice.ExpiresAt - ChoiceLifetime;
        if (person is null
            || StaffSignInLockout.IsBlocked(person, now)
            || (person.PasswordChangedAt is { } changedAt && changedAt > choiceCreatedAt))
        {
            AddAudit(organization.Id, SignInAuditKind, RefusedOutcome, person?.Id, "{\"reason\":\"choice-stale\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        var staffUser = await _dbContext.StaffUsers
            .InOrganization(organization.Id)
            .FirstOrDefaultAsync(u => u.Id == person.Id, cancellationToken);

        if (staffUser is null)
        {
            AddAudit(organization.Id, SignInAuditKind, RefusedOutcome, person.Id, "{\"reason\":\"no-grant\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        AddAudit(organization.Id, ChoiceAuditKind, SuccessOutcome, person.Id, "{}", now);
        // #884: the choice identified the person by email two minutes ago at most. It is not compared here (the person may
        // have been re-read with a new one); instead an email change deletes the person's candidates under the person-row
        // lock, and the mint re-checks this candidate under that same lock (choiceId).
        return await MintAsync(person, staffUser, organization.Id, person.PasswordHash, verifiedEmail: null, now, cancellationToken, choiceId: choice.Id,
            signInMethod: choice.SignInMethod);
    }

    /// <summary>
    /// Stages (does NOT save) the removal of every <see cref="LoginChoiceCandidate"/> of <paramref name="personId"/> —
    /// the credential-change rule (ADMIN-IDENTITY-MODEL §3.3): a choice verified against the old password (or, #884, the
    /// old email) can no longer mint a session. Call it in the SAME unit of work as the credential change, under the
    /// person-row lock. Candidates of an already CONSUMED choice are removed too (#884): the choose flow consumes the
    /// choice before it mints, and its mint re-checks the candidate under the person lock, so a change committed between
    /// the consume and the mint still refuses it. A spent candidate can never be redeemed again, so nothing is lost.
    /// The helper takes no lock itself: the CALLER must already hold the person's row lock
    /// (<see cref="PersonSessionLock"/>), which is what serializes it against a choice being written or redeemed.
    /// </summary>
    /// <param name="dbContext">The unit of work the credential change is saved through.</param>
    /// <param name="personId">The person whose credential changed.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many candidate rows were staged for removal.</returns>
    public static async Task<int> StageCredentialChangeInvalidationAsync(
        PulseDbContext dbContext,
        Guid personId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        var stale = await dbContext.LoginChoiceCandidates
            .Where(candidate => candidate.PersonId == personId)
            .ToListAsync(cancellationToken);

        dbContext.LoginChoiceCandidates.RemoveRange(stale);
        return stale.Count;
    }

    private static string? NormalizeSlug(string? raw)
    {
        var trimmed = raw?.Trim();
        return string.IsNullOrEmpty(trimmed) ? null : trimmed.ToLowerInvariant();
    }

    private static string HashForLog(string value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(value.ToLowerInvariant())))[..12];

    private async Task<OrgStaffLoginResult> LoginWithSlugAsync(
        string handle,
        string? email,
        string password,
        string slug,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        var organization = await FindOrganizationAsync(slug, cancellationToken);
        if (organization is null)
        {
            LogUnresolved(handle);
            return OrgStaffLoginResult.Rejected();
        }

        return await LoginInOrganizationAsync(handle, email, password, organization.Id, preferredExerciseId: null, now, cancellationToken);
    }

    /// <summary>
    /// The sign-in to ONE known organization — by its slug, or implied by the request host (identity-auth-roles/27).
    /// <paramref name="preferredExerciseId"/> is the host exercise: a non-org-admin enrolled in it lands there.
    /// </summary>
    private async Task<OrgStaffLoginResult> LoginInOrganizationAsync(
        string handle,
        string? email,
        string password,
        Guid organizationId,
        Guid? preferredExerciseId,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        // Exactly one candidate with a slug: the person with this email in this organization (when there is one).
        var candidate = email is null
            ? null
            : await SqlDeadlock.RetryReadOnceAsync(_dbContext, () => _dbContext.People
                .InOrganization(organizationId)
                .FirstOrDefaultAsync(p => p.Email == email, cancellationToken));

        if (candidate is not null && StaffSignInLockout.IsBlocked(candidate, now))
        {
            // Locked out (or disabled): never verified for real (no failure counted, no unlock); the attempt's padding
            // still spends the fixed PBKDF2 work (#602 M-5).
            AddAudit(organizationId, SignInAuditKind, RefusedOutcome, candidate.Id, "{\"reason\":\"locked\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        var staffUser = await VerifyAsync(handle, password, organizationId, cancellationToken);
        var verified = staffUser is not null
            && staffUser.OrganizationId == organizationId
            && (candidate is null || staffUser.Id == candidate.Id);

        if (!verified)
        {
            if (candidate is not null)
            {
                await StaffSignInLockout.RecordFailureAsync(_dbContext, candidate, now, cancellationToken);
            }

            AddAudit(organizationId, SignInAuditKind, RefusedOutcome, candidate?.Id, "{\"reason\":\"credentials\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        // The allowlist fallback (no Person matched the email): the verified staff facet names the person.
        var person = candidate ?? await _dbContext.People
            .InOrganization(organizationId)
            .FirstOrDefaultAsync(p => p.Id == staffUser!.Id, cancellationToken);

        if (person is null || StaffSignInLockout.IsBlocked(person, now))
        {
            AddAudit(organizationId, SignInAuditKind, RefusedOutcome, person?.Id, "{\"reason\":\"locked\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        // The hash the Pulse password verified against (the provider read the same tracked row), or none when the
        // allowlist verified a person no candidate matched.
        return await MintAsync(
            person, staffUser!, organizationId, candidate?.PasswordHash, candidate?.Email, now, cancellationToken,
            preferredExerciseId: preferredExerciseId);
    }

    private async Task<OrgStaffLoginResult> LoginWithoutSlugAsync(
        string handle,
        string? email,
        string password,
        string? remoteIp,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        List<Person> candidates = [];
        if (email is not null)
        {
            // org-scope-exempt(ResolutionRoot): email-first sign-in IS the resolution of which organizations this human
            // belongs to, before any tenant is known. Nothing is disclosed from it: a candidate's organization is
            // revealed only after the password verified for that candidate (below), and the read is capped.
            candidates = await SqlDeadlock.RetryReadOnceAsync(_dbContext, () => _dbContext.People
                .Where(p => p.Email == email)
                .OrderBy(p => p.CreatedAt)
                .ThenBy(p => p.Id)
                .Take(MaxCandidates)
                .ToListAsync(cancellationToken));
        }

        if (candidates.Count == 0)
        {
            return await LoginByAllowlistAsync(handle, password, now, cancellationToken);
        }

        var tried = new List<Person>();
        var verified = new List<(Person Person, StaffUser StaffUser)>();
        foreach (var candidate in candidates)
        {
            if (StaffSignInLockout.IsBlocked(candidate, now))
            {
                continue; // locked out / disabled: never verified for real (the attempt's padding spends its PBKDF2)
            }

            tried.Add(candidate);
            var staffUser = await VerifyAsync(handle, password, candidate.OrganizationId, cancellationToken);
            if (staffUser is not null && staffUser.Id == candidate.Id && staffUser.OrganizationId == candidate.OrganizationId)
            {
                verified.Add((candidate, staffUser));
            }
        }

        if (verified.Count == 0)
        {
            // The attempt failed AS A WHOLE: every tried candidate gets one failure (and each org its own refusal).
            foreach (var person in candidates)
            {
                var wasTried = tried.Contains(person);
                if (wasTried)
                {
                    await StaffSignInLockout.RecordFailureAsync(_dbContext, person, now, cancellationToken);
                }

                AddAudit(
                    person.OrganizationId,
                    SignInAuditKind,
                    RefusedOutcome,
                    person.Id,
                    wasTried ? "{\"reason\":\"credentials\"}" : "{\"reason\":\"locked\"}",
                    now);
            }

            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        if (verified.Count == 1)
        {
            var (person, staffUser) = verified[0];
            return await MintAsync(person, staffUser, person.OrganizationId, person.PasswordHash, person.Email, now, cancellationToken);
        }

        // More than one organization verified: offer the choice. The other (non-verified) candidates' counters are
        // left alone; the verified ones proved the password (their counters are reset below, under the lock).
        return await OfferChoiceAsync(verified, remoteIp, now, cancellationToken);
    }

    private async Task<OrgStaffLoginResult> OfferChoiceAsync(
        IReadOnlyList<(Person Person, StaffUser StaffUser)> verified,
        string? remoteIp,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        IReadOnlyCollection<StaffWorkAccount>? workAccounts = null,
        string? signInMethod = null)
    {
        await PurgeSpentChoicesAsync(now, cancellationToken);

        var rawToken = SessionTokens.Generate();
        var choice = new LoginChoice
        {
            Id = Guid.NewGuid(),
            TokenHash = SessionTokens.Hash(rawToken),
            ExpiresAt = now + ChoiceLifetime,
            CreatedFromIpHash = HashChoiceIp(remoteIp),
            SignInMethod = signInMethod,
        };
        // #884 review W-1: the candidates are written under each verified person's row lock, conditioned on what this
        // sign-in verified (password hash AND email, not disabled), exactly as a mint is. A credential change (an email
        // change keeps the password, so no timestamp would catch it) either committed before this lock — the lock then
        // matches nothing and the sign-in is the uniform refusal — or waits for this commit, and its candidate removal
        // then deletes what this writes. So no candidate verified against a replaced email or password survives it.
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            foreach (var personId in PersonSessionLock.InLockOrder(verified.Select(v => v.Person.Id).ToArray()))
            {
                var verifiedPerson = verified.First(v => v.Person.Id == personId).Person;
                if (!await PersonSessionLock.TryLockForMintAsync(
                        _dbContext,
                        verifiedPerson.Id,
                        verifiedPerson.OrganizationId,
                        verifiedPerson.PasswordHash,
                        verifiedPerson.Email,
                        requireOrgAdmin: false,
                        cancellationToken)
                    || (workAccounts?.SingleOrDefault(row => row.PersonId == personId) is { } account
                        && await HasOtherWorkAccountAsync(account, cancellationToken)))
                {
                    // Nothing staged on the strength of the replaced person lands: the success counters are reset only
                    // after every lock matched (below), so a refused sign-in resets no one's lockout.
                    await transaction.RollbackAsync(cancellationToken);
                    _dbContext.ChangeTracker.Clear();
                    LogChoiceRefused("changed");
                    return OrgStaffLoginResult.Rejected();
                }
            }

            foreach (var (person, _) in verified)
            {
                await StaffSignInLockout.RecordSuccessAsync(_dbContext, person, cancellationToken);
            }

            foreach (var account in workAccounts ?? [])
            {
                await StageWorkAccountAsync(account, cancellationToken);
            }

            _dbContext.LoginChoices.Add(choice);
            foreach (var (person, _) in verified)
            {
                _dbContext.LoginChoiceCandidates.Add(new LoginChoiceCandidate
                {
                    ChoiceId = choice.Id,
                    PersonId = person.Id,
                    OrganizationId = person.OrganizationId,
                });
            }

            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }

        var organizationIds = verified.Select(v => v.Person.OrganizationId).ToList();
        // org-scope-exempt(ResolutionRoot): by-id lookup of ONLY the organizations whose password just verified for
        // this human (never an enumeration of the customer roster) — the resolution the org choice discloses.
        var organizations = await _dbContext.Organizations
            .AsNoTracking()
            .Where(o => organizationIds.Contains(o.Id))
            .OrderBy(o => o.Name)
            .Select(o => new StaffLoginChoiceOrgDto { Slug = o.Slug, OrgName = o.Name })
            .ToListAsync(cancellationToken);

        return OrgStaffLoginResult.ChoiceRequired(new StaffLoginChoiceDto { Choose = organizations, ChoiceToken = rawToken });
    }

    /// <summary>
    /// No person carries the email (every A1 backfilled staffer has none until invited): the §1.3 break-glass chain —
    /// the Dynamis allowlist, keyed on the staff facet's external subject, which carries the organization.
    /// </summary>
    private async Task<OrgStaffLoginResult> LoginByAllowlistAsync(
        string handle,
        string password,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        // No Pulse password is verified on this path; the caller's padding spends the attempt's fixed PBKDF2 work.
        var staffUser = await VerifyAsync(handle, password, organizationId: null, cancellationToken);
        if (staffUser is null)
        {
            LogUnresolved(handle);
            return OrgStaffLoginResult.Rejected();
        }

        var person = await _dbContext.People
            .InOrganization(staffUser.OrganizationId)
            .FirstOrDefaultAsync(p => p.Id == staffUser.Id, cancellationToken);

        if (person is null || StaffSignInLockout.IsBlocked(person, now))
        {
            AddAudit(staffUser.OrganizationId, SignInAuditKind, RefusedOutcome, person?.Id, "{\"reason\":\"locked\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        // The allowlist verified no Pulse password (it refuses anyone who has one), so the mint requires there still is none.
        return await MintAsync(person, staffUser, staffUser.OrganizationId, verifiedPasswordHash: null, verifiedEmail: null, now, cancellationToken);
    }

    /// <summary>
    /// Mints the session for a verified person: ORG scope for an org admin, otherwise the person's staff enrollment in
    /// <paramref name="preferredExerciseId"/> (the host exercise, identity-auth-roles/27) when they hold one, else their
    /// most recently used staff enrollment in <paramref name="organizationId"/>; neither is the uniform refusal.
    /// </summary>
    /// <remarks>
    /// <b>Serialized against every session sweep (#839).</b> The mint runs in ONE transaction that first takes the
    /// person-row lock (<see cref="PersonSessionLock.TryLockForMintAsync"/>) conditioned on what the sign-in verified —
    /// the same password hash, the same email when the sign-in identified the person by it (#884), not disabled, and the
    /// org-admin grant for an org-scope session; for a consumed org choice, that its candidate still exists (an email
    /// change deletes it) — and only then reads the
    /// landing enrollment and inserts the session. A demote, disable, credential change or enrollment change locks the
    /// same row before its sweep, so either it committed first (and the lock or the grant read refuses this mint) or this
    /// session is committed before its sweep runs (and is revoked by it). A changed person is the uniform refusal.
    /// </remarks>
    private async Task<OrgStaffLoginResult> MintAsync(
        Person person,
        StaffUser staffUser,
        Guid organizationId,
        string? verifiedPasswordHash,
        string? verifiedEmail,
        DateTimeOffset now,
        CancellationToken cancellationToken,
        Guid? choiceId = null,
        Guid? preferredExerciseId = null,
        StaffWorkAccount? workAccount = null,
        string? signInMethod = null)
    {
        var orgScope = Person.IsOrgAdmin(person.OrgRole);

        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        if (!await PersonSessionLock.TryLockForMintAsync(
                _dbContext, person.Id, organizationId, verifiedPasswordHash, verifiedEmail, requireOrgAdmin: orgScope, cancellationToken)
            || (choiceId is { } choice && !await _dbContext.LoginChoiceCandidates.AnyAsync(
                c => c.ChoiceId == choice && c.PersonId == person.Id && c.OrganizationId == organizationId, cancellationToken))
            || (workAccount is not null && await HasOtherWorkAccountAsync(workAccount, cancellationToken)))
        {
            // The person changed after the sign-in read it (a new password, a disable, a lost org-admin grant). S-003:
            // nothing the sign-in staged on the strength of the replaced state may land (an org choice's success audit,
            // anything tracked) — only the refusal audit.
            await transaction.RollbackAsync(cancellationToken);
            _dbContext.ChangeTracker.Clear();
            AddAudit(organizationId, SignInAuditKind, RefusedOutcome, person.Id, "{\"reason\":\"changed\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            return OrgStaffLoginResult.Rejected();
        }

        if (orgScope)
        {
            if (workAccount is not null)
            {
                await StageWorkAccountAsync(workAccount, cancellationToken);
            }

            await StaffSignInLockout.RecordSuccessAsync(_dbContext, person, cancellationToken);
            staffUser.LastLoginAt = now;
            AddAudit(organizationId, SignInAuditKind, SuccessOutcome, person.Id,
                signInMethod == Session.WorkAccountSignInMethod ? "{\"scope\":\"org\",\"method\":\"sso\"}" : "{\"scope\":\"org\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);

            var orgSession = await _sessionIssuer.IssueAsync(
                StaffSessionRequest(staffUser.Id, exerciseId: null, Person.OrgAdminRole, signInMethod, now),
                cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            await _sessionIssuer.CutDeferredConnectionsAsync(orgSession, cancellationToken);
            return OrgStaffLoginResult.Authenticated(orgSession, isLead: false);
        }

        // Read UNDER the person lock, so an enrollment removed or changed by a change that locked first is already gone.
        // The host exercise's enrollment, when the person holds one, is preferred over the most recently used.
        var enrollment = await MostRecentlyUsedStaffEnrollmentAsync(person.Id, organizationId, preferredExerciseId, cancellationToken);
        if (enrollment is null)
        {
            // The password was right but there is nothing to sign in to — not a credential failure, so no counter. Somebody
            // whom an identity provider vouched for is told so, and an administrator sees them waiting.
            var isWorkAccount = signInMethod == Session.WorkAccountSignInMethod;
            if (workAccount is not null)
            {
                await StageWorkAccountAsync(workAccount, cancellationToken);
            }

            AddAudit(organizationId, SignInAuditKind, RefusedOutcome, person.Id, isWorkAccount ? WaitingPayload : "{\"reason\":\"no-grant\"}", now);
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
            return isWorkAccount ? OrgStaffLoginResult.Waiting() : OrgStaffLoginResult.Rejected();
        }

        if (workAccount is not null)
        {
            await StageWorkAccountAsync(workAccount, cancellationToken);
        }

        await StaffSignInLockout.RecordSuccessAsync(_dbContext, person, cancellationToken);
        staffUser.LastLoginAt = now;

        // An exercise-scoped sign-in stays the exercise's XC-004 login event (§7.5), as on the exercise-bound path.
        _dbContext.TelemetryEvents.Add(StaffLoginService.BuildLoginTelemetry(
            enrollment.ExerciseId,
            role: enrollment.Role,
            actingHumanId: staffUser.Id.ToString(),
            outcome: signInMethod == Session.WorkAccountSignInMethod ? WorkAccountTelemetryPayload : SuccessTelemetryPayload,
            now: now,
            scenarioTime: enrollment.CurrentScenarioTime ?? now,
            timeZone: enrollment.TimeZone,
            targetStaffUserId: staffUser.Id));
        await _dbContext.SaveChangesAsync(cancellationToken);

        var issued = await _sessionIssuer.IssueAsync(
            StaffSessionRequest(staffUser.Id, enrollment.ExerciseId, enrollment.Role, signInMethod, now),
            cancellationToken);
        await transaction.CommitAsync(cancellationToken);

        // M4: the issuer's one-world backstop revocations are committed only now, and the person lock is released.
        await _sessionIssuer.CutDeferredConnectionsAsync(issued, cancellationToken);
        return OrgStaffLoginResult.Authenticated(issued, enrollment.IsLead);
    }

    private static SessionIssueRequest StaffSessionRequest(
        Guid staffUserId, Guid? exerciseId, string role, string? signInMethod, DateTimeOffset now) => new()
    {
        ExerciseId = exerciseId,
        Kind = StaffSessionKind,
        Role = role,
        PrincipalId = staffUserId.ToString(),
        ActingHumanId = staffUserId.ToString(),
        IsReadOnly = false,
        AccountId = null,
        StaffUserId = staffUserId,
        PersonaId = null,
        PersonId = staffUserId,
        SignInMethod = signInMethod,
        EndsAt = signInMethod == Session.WorkAccountSignInMethod ? now + MaxWorkAccountSessionLength : null,
    };

    /// <summary>
    /// The person's staff enrollment in <paramref name="preferredExerciseId"/> when they hold one (the host exercise,
    /// identity-auth-roles/27); otherwise the enrollment in the organization most recently signed in to (its latest staff
    /// session), then the newest enrollment. Only staff-role enrollments — never one with an account.
    /// </summary>
    private async Task<LandingEnrollment?> MostRecentlyUsedStaffEnrollmentAsync(
        Guid personId,
        Guid organizationId,
        Guid? preferredExerciseId,
        CancellationToken cancellationToken)
    {
        var enrollments = await (
            // org-scope-exempt(TenantChecked): own-only (PersonId is the person whose password just verified) and every
            // row must inner-join an Exercise of that person's own organization (InOrganization), so no other
            // customer's exercise can be landed on. Cross-exercise by design — no exercise scope exists yet.
            from enrollment in _dbContext.Enrollments.IgnoreQueryFilters().Active().AsNoTracking().Where(EnrollmentRoles.IsStaffEnrollment)
            where enrollment.PersonId == personId
            join exercise in _dbContext.Exercises.AsNoTracking().InOrganization(organizationId) on enrollment.ExerciseId equals exercise.Id
            select new LandingEnrollment(
                enrollment.ExerciseId,
                enrollment.Role,
                enrollment.IsLead,
                enrollment.CreatedAt,
                exercise.CurrentScenarioTime,
                exercise.TimeZone)).ToListAsync(cancellationToken);

        if (enrollments.Count == 0)
        {
            return null;
        }

        // The preferred (host) exercise is one of these rows only when it is an exercise of THIS organization and the
        // person holds an active staff enrollment in it; anything else falls through to the most recently used.
        if (preferredExerciseId is { } preferred && enrollments.FirstOrDefault(e => e.ExerciseId == preferred) is { } hostEnrollment)
        {
            return hostEnrollment;
        }

        // Session is unscoped; this is the person's own staff session history.
        var lastUsed = await _dbContext.Sessions
            .AsNoTracking()
            .Where(s => s.StaffUserId == personId && s.Kind == StaffSessionKind && s.ExerciseId != null)
            .GroupBy(s => s.ExerciseId)
            .Select(g => new { ExerciseId = g.Key!.Value, LastIssuedAt = g.Max(s => s.IssuedAt) })
            .ToDictionaryAsync(x => x.ExerciseId, x => x.LastIssuedAt, cancellationToken);

        return enrollments
            .OrderByDescending(e => lastUsed.TryGetValue(e.ExerciseId, out var at) ? at : DateTimeOffset.MinValue)
            .ThenByDescending(e => e.CreatedAt)
            .ThenBy(e => e.ExerciseId)
            .First();
    }

    /// <summary>Verifies through the chained provider; returns the staff facet of the verified subject, or <c>null</c>.</summary>
    private async Task<StaffUser?> VerifyAsync(string handle, string password, Guid? organizationId, CancellationToken cancellationToken)
    {
        var authentication = await _identityProvider.AuthenticateAsync(
            new StaffCredentials { Username = handle, Secret = password, OrganizationId = organizationId },
            cancellationToken);

        if (authentication.Outcome != StaffAuthenticationOutcome.Authenticated || authentication.Identity is null)
        {
            return null;
        }

        // org-scope-exempt(ResolutionRoot): IdP subject → staff human, the same resolve-by-subject read the
        // exercise-bound login performs. Every caller then compares the row's OrganizationId to the organization the
        // sign-in is for before anything is minted.
        return await _dbContext.StaffUsers
            .FirstOrDefaultAsync(u => u.ExternalSubject == authentication.Identity.ExternalSubject, cancellationToken);
    }

    /// <summary>
    /// The organization of the exercise the request host resolved to (identity-auth-roles/27), or <c>null</c> when no
    /// host resolved (or the exercise is gone). Performs no read for an unresolved host.
    /// </summary>
    private async Task<Guid?> FindHostOrganizationAsync(Guid? hostExerciseId, CancellationToken cancellationToken)
    {
        if (hostExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        // org-scope-exempt(ResolutionRoot): the host-resolved exercise (the middleware's Host header → exercise resolution)
        // to its organization, before any tenant is known — the host stands in for the slug. One row by its id; the
        // organization id is never disclosed, and every later read is bounded by it.
        return await _dbContext.Exercises
            .AsNoTracking()
            .Where(e => e.Id == exerciseId)
            .Select(e => (Guid?)e.OrganizationId)
            .FirstOrDefaultAsync(cancellationToken);
    }

    private async Task<OrgRef?> FindOrganizationAsync(string slug, CancellationToken cancellationToken) =>
        // org-scope-exempt(ResolutionRoot): this read IS the resolution — the URL slug to its tenant, exactly as a host
        // header resolves to an exercise — performed before any tenant is known. One row by its unique slug.
        await _dbContext.Organizations
            .AsNoTracking()
            .Where(o => o.Slug == slug)
            .Select(o => new OrgRef(o.Id))
            .FirstOrDefaultAsync(cancellationToken);

    private void AddAudit(Guid organizationId, string kind, string outcome, Guid? subjectPersonId, string payload, DateTimeOffset now) =>
        _dbContext.OrgAuditEvents.Add(new OrgAuditEvent
        {
            Id = Guid.NewGuid(),
            OrganizationId = organizationId,
            Kind = kind,
            Outcome = outcome,
            ActorPersonId = outcome == SuccessOutcome ? subjectPersonId : null,
            SubjectPersonId = subjectPersonId,
            ExerciseId = null,
            Payload = payload,
            OccurredAt = now,
        });

    /// <summary>
    /// Opportunistically deletes up to <see cref="ChoicePurgeBatchSize"/> EXPIRED <see cref="LoginChoice"/>s — consumed or
    /// not; a consumed choice expires at most <see cref="ChoiceLifetime"/> after issue — and their candidates (#602 L-3).
    /// Best-effort: a failure here is logged and never fails the sign-in. Not observable — a purged choice is refused
    /// exactly as the expired one already was.
    /// </summary>
    private async Task PurgeSpentChoicesAsync(DateTimeOffset now, CancellationToken cancellationToken)
    {
        try
        {
            // LoginChoice / LoginChoiceCandidate are unscoped resolution roots (no tenant on the choice itself); this
            // deletes only rows no request can redeem any more.
            var spent = await _dbContext.LoginChoices
                .AsNoTracking()
                .Where(c => c.ExpiresAt <= now)
                .OrderBy(c => c.ExpiresAt)
                .Select(c => c.Id)
                .Take(ChoicePurgeBatchSize)
                .ToListAsync(cancellationToken);

            if (spent.Count == 0)
            {
                return;
            }

            // Candidates first: the candidate → choice foreign key is Restrict.
            await _dbContext.LoginChoiceCandidates
                .Where(c => spent.Contains(c.ChoiceId))
                .ExecuteDeleteAsync(cancellationToken);
            await _dbContext.LoginChoices
                .Where(c => spent.Contains(c.Id))
                .ExecuteDeleteAsync(cancellationToken);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogChoicePurgeFailed(ex);
        }
    }

    private void LogUnresolved(string handle)
    {
        if (_logger.IsEnabled(LogLevel.Information))
        {
            var handleHash = HashForLog(handle);
            LogUnresolvedSignIn(handleHash);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Staff sign-in refused with no resolvable organization (handle hash {HandleHash}).")]
    private partial void LogUnresolvedSignIn(string handleHash);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "Staff org choice refused ({Reason}).")]
    private partial void LogChoiceRefused(string reason);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "Opportunistic purge of spent staff org choices failed; it is retried on the next choice.")]
    private partial void LogChoicePurgeFailed(Exception exception);

    private sealed record OrgRef(Guid Id);

    private sealed record LandingEnrollment(
        Guid ExerciseId,
        string Role,
        bool IsLead,
        DateTimeOffset CreatedAt,
        DateTimeOffset? CurrentScenarioTime,
        string TimeZone);
}

/// <summary>The outcome kind of an <see cref="OrgStaffLoginService"/> call.</summary>
public enum OrgStaffLoginOutcome
{
    /// <summary>A session was minted — 200 with the login response.</summary>
    Authenticated,

    /// <summary>The password verified for more than one organization — 200 with the org choice.</summary>
    ChoiceRequired,

    /// <summary>The body failed validation — 400.</summary>
    Invalid,

    /// <summary>The uniform refusal — 401, no body.</summary>
    Rejected,

    /// <summary>Their work account is known, but they hold no role yet — 403 that says so.</summary>
    Waiting,
}

/// <summary>The result of an org sign-in or org choice.</summary>
public sealed class OrgStaffLoginResult
{
    private OrgStaffLoginResult(OrgStaffLoginOutcome outcome) => Outcome = outcome;

    /// <summary>Which outcome occurred.</summary>
    public OrgStaffLoginOutcome Outcome { get; }

    /// <summary>The issued session (Authenticated only).</summary>
    public SessionIssueResult? Issued { get; private init; }

    /// <summary>Whether the landing enrollment is the lead controller, read live (Authenticated only).</summary>
    public bool IsLead { get; private init; }

    /// <summary>The org choice (ChoiceRequired only).</summary>
    public StaffLoginChoiceDto? Choice { get; private init; }

    /// <summary>The validation message (Invalid only).</summary>
    public string? ValidationError { get; private init; }

    /// <summary>A minted session.</summary>
    /// <param name="issued">The issuer result.</param>
    /// <param name="isLead">The live lead flag of the landing enrollment.</param>
    /// <returns>An authenticated result.</returns>
    public static OrgStaffLoginResult Authenticated(SessionIssueResult issued, bool isLead)
    {
        ArgumentNullException.ThrowIfNull(issued);
        return new OrgStaffLoginResult(OrgStaffLoginOutcome.Authenticated) { Issued = issued, IsLead = isLead };
    }

    /// <summary>An org choice to make.</summary>
    /// <param name="choice">The choice response.</param>
    /// <returns>A choice-required result.</returns>
    public static OrgStaffLoginResult ChoiceRequired(StaffLoginChoiceDto choice)
    {
        ArgumentNullException.ThrowIfNull(choice);
        return new OrgStaffLoginResult(OrgStaffLoginOutcome.ChoiceRequired) { Choice = choice };
    }

    /// <summary>A validation failure.</summary>
    /// <param name="validationError">The reason.</param>
    /// <returns>An invalid result.</returns>
    public static OrgStaffLoginResult Invalid(string validationError) =>
        new(OrgStaffLoginOutcome.Invalid) { ValidationError = validationError };

    /// <summary>The uniform refusal.</summary>
    /// <returns>A rejected result.</returns>
    public static OrgStaffLoginResult Rejected() => new(OrgStaffLoginOutcome.Rejected);

    /// <summary>Somebody with a work account who holds no role yet.</summary>
    /// <returns>A waiting result.</returns>
    public static OrgStaffLoginResult Waiting() => new(OrgStaffLoginOutcome.Waiting);
}
