namespace Pulse.WebApi.Features.Org.PeopleDirectory;

using System.Globalization;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The org admin's staff invite (identity-auth-roles/20 "Invite", #575b; ADMIN-IDENTITY-MODEL §1.1, §3.3, §7.5):
/// <c>POST /api/org/people/invite {email, displayName}</c>. Creates the directory <see cref="Person"/> (no password, no
/// grant) in the caller's OWN organization — or reuses the one that already holds that email — and issues a 7-day
/// single-use <c>invite</c> <see cref="CredentialToken"/> through <see cref="CredentialTokenService"/>. For a NEW person
/// the link is returned ONCE (the copy-link flow) and also handed to <see cref="IPulseMailer"/>. For a REUSED person, and
/// for the by-id invite, the link is returned only while no mailer is configured; once one is, it is emailed only (the
/// CR-001 rule, #862).
/// The invitee sets their password on <c>/staff/invite</c> (the <c>POST /api/auth/password/reset</c> redemption).
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical).</b> The tenant is the caller's server-resolved organization; no organization id is
/// accepted from the request. The email lookup is <c>InOrganization(tenant)</c>, so the same address in another
/// customer is a different person and is never touched or disclosed.
/// </para>
/// <para>
/// <b>Reuse rules</b> (an existing person with that email): <list type="bullet">
///   <item><description>already has a Pulse password → 409 <see cref="AlreadyActiveError"/> (use the admin reset);</description></item>
///   <item><description>disabled → 409 <see cref="PersonDisabledError"/> (a link they could never redeem);</description></item>
///   <item><description>ANOTHER org admin → 409 <see cref="TargetIsOrgAdminError"/> — a peer admin's credential must never
///   be set from a link a different admin holds (the same rule as the admin reset, and the redemption refuses it
///   too);</description></item>
///   <item><description>otherwise the invite is re-issued: the earlier invite of that person is voided
///   (<see cref="CredentialTokenService.StageIssueAsync"/> voids the same purpose) and the display name is left as it
///   is.</description></item>
/// </list>
/// </para>
/// <para>
/// <b>No grant here.</b> An invite creates no <c>OrgRole</c>, no enrollment and no staff facet: the person lands on
/// "awaiting assignment" until an admin grants them org admin or a planner assigns them (both create the facet).
/// </para>
/// <para>
/// <b>Audit, not XC-004</b> (there is no exercise): one <see cref="OrgAuditEvent"/> <see cref="InviteIssuedKind"/> in
/// the same unit of work as the person, the token and the voiding; its payload says whether the person was created. It
/// never carries the token or the link.
/// </para>
/// </remarks>
public sealed partial class OrgInviteService
{
    /// <summary>The org-audit kind of an issued staff invite.</summary>
    public const string InviteIssuedKind = "org.invite.issued";

    /// <summary>The 400 error code for a missing or malformed email.</summary>
    public const string InvalidEmailError = "invalid-email";

    /// <summary>The 400 error code for a missing or over-long display name.</summary>
    public const string InvalidDisplayNameError = "invalid-display-name";

    /// <summary>The 409 error code for a person who already has a Pulse password (use the admin reset).</summary>
    public const string AlreadyActiveError = "already-active";

    /// <summary>The 409 error code for a disabled person.</summary>
    public const string PersonDisabledError = AdminPasswordResetService.PersonDisabledError;

    /// <summary>The 409 error code for a PEER org admin.</summary>
    public const string TargetIsOrgAdminError = AdminPasswordResetService.TargetIsOrgAdminError;

    /// <summary>The 409 error code when a concurrent invite created the same person first (retry).</summary>
    public const string InviteConflictError = "invite-conflict";

    /// <summary>
    /// The 409 error code when the by-id invite's email is already held by ANOTHER person of the organization (the
    /// <c>(OrganizationId, Email)</c> unique index, #849).
    /// </summary>
    public const string EmailInUseError = "email-in-use";

    /// <summary>The 409 error code when the by-id invite's person already has a DIFFERENT email on file (#849).</summary>
    public const string EmailMismatchError = "email-mismatch";

    /// <summary>The 503 error code when no frontend base URL is configured, so no link can be built.</summary>
    public const string LinkUnavailableError = "invite-link-unavailable";

    /// <summary>The SPA route of the staff invite page; the token follows in the fragment.</summary>
    public const string StaffInvitePath = "/staff/invite";

    private const int UniqueIndexViolation = 2601;
    private const int UniqueConstraintViolation = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly StaffCallerContext _staffCaller;
    private readonly CredentialTokenService _tokens;
    private readonly JoinUrlBuilder _urls;
    private readonly IPulseMailer _mailer;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<OrgInviteService> _logger;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="staffCaller">The resolved staff caller (role and tenant from the caller's own session).</param>
    /// <param name="tokens">The credential-token lifecycle.</param>
    /// <param name="urls">The validated <c>Authentication:FrontendBaseUrl</c>.</param>
    /// <param name="mailer">The credential mailer (a no-op unless email is configured).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a mailer failure after the commit (the purpose only — never the link or recipient).</param>
    public OrgInviteService(
        PulseDbContext dbContext,
        StaffCallerContext staffCaller,
        CredentialTokenService tokens,
        JoinUrlBuilder urls,
        IPulseMailer mailer,
        TimeProvider timeProvider,
        ILogger<OrgInviteService>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(staffCaller);
        ArgumentNullException.ThrowIfNull(tokens);
        ArgumentNullException.ThrowIfNull(urls);
        ArgumentNullException.ThrowIfNull(mailer);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _staffCaller = staffCaller;
        _tokens = tokens;
        _urls = urls;
        _mailer = mailer;
        _timeProvider = timeProvider;
        _logger = logger ?? NullLogger<OrgInviteService>.Instance;
    }

    /// <summary>The staff invite link for <paramref name="rawToken"/>: <c>{FrontendBaseUrl}/staff/invite#token={token}</c>.</summary>
    /// <param name="baseUrl">The validated frontend base (no trailing slash).</param>
    /// <param name="rawToken">The raw token.</param>
    /// <returns>The link.</returns>
    public static string BuildInviteUrl(string baseUrl, string rawToken)
    {
        ArgumentException.ThrowIfNullOrEmpty(baseUrl);
        ArgumentException.ThrowIfNullOrEmpty(rawToken);
        return $"{baseUrl}{StaffInvitePath}#token={Uri.EscapeDataString(rawToken)}";
    }

    /// <summary>
    /// The ONE display-name rule of the staff surfaces (the invite, the org admin's edit #884 and the self-service edit
    /// #886): trimmed, required, at most <see cref="Person.MaxDisplayNameLength"/> characters. <c>null</c> when the value
    /// breaks it (answered <c>400</c> <see cref="InvalidDisplayNameError"/>).
    /// </summary>
    /// <param name="raw">The name as typed.</param>
    /// <returns>The trimmed name, or <c>null</c>.</returns>
    public static string? NormalizeDisplayName(string? raw)
    {
        var name = raw?.Trim();
        return string.IsNullOrEmpty(name) || name.Length > Person.MaxDisplayNameLength ? null : name;
    }

    /// <summary>The normalized form of an invite email (trimmed, lower-case, bounded), or <c>null</c> when malformed.</summary>
    /// <param name="raw">The email as typed.</param>
    /// <returns>The normalized email, or <c>null</c>.</returns>
    public static string? NormalizeEmail(string? raw)
    {
        // The SAME normalization sign-in looks people up by (PulsePasswordIdentityProvider), so the invited address is
        // exactly the one the person later signs in with. Plus a minimal shape check: one '@' with text either side and
        // no whitespace.
        var email = PulsePasswordIdentityProvider.NormalizeEmail(raw);
        if (email is null)
        {
            return null;
        }

        var at = email.IndexOf('@', StringComparison.Ordinal);
        return at > 0
            && at == email.LastIndexOf('@')
            && at < email.Length - 1
            && !email.Any(char.IsWhiteSpace)
            ? email
            : null;
    }

    /// <summary>Invites <paramref name="request"/>'s person on behalf of the calling org admin.</summary>
    /// <remarks>
    /// <para>
    /// <b>Link delivery (#862 W-001 / F1).</b> A brand-new person: the link is returned to the admin (and also emailed when
    /// a mailer is configured), as before. A REUSED person (<c>created = false</c>) follows the CR-001 rule of the by-id
    /// invite: once a mailer is configured the link is emailed to the stored address only and <c>inviteUrl</c> is
    /// <c>null</c>, so the email route cannot be used to bypass it.
    /// </para>
    /// <para>
    /// <b>Locks (#862 S-004 / W-003).</b> The caller (re-checked under a lock, the #840 rule) and the target row are
    /// locked one statement each in the global order <see cref="PersonSessionLock.InLockOrder"/>, as every org-directory
    /// change. A peer-admin target is refused by a plain read before any lock, and a deadlock is retried once, then
    /// answered <c>409 invite-conflict</c>.
    /// </para>
    /// </remarks>
    /// <param name="request">The request body (may be <c>null</c>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OrgInviteResult> InviteAsync(InviteOrgPersonRequest? request, CancellationToken cancellationToken = default)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return OrgInviteResult.Unauthenticated();
        }

        // Org admins only, on their org-scope session (the endpoint filter admits the role; the scope is checked here).
        if (!ExerciseAdminRoles.IsOrgAdmin(caller.Role) || !caller.IsOrgScope)
        {
            return OrgInviteResult.Forbidden();
        }

        var email = NormalizeEmail(request?.Email);
        if (email is null)
        {
            return OrgInviteResult.Invalid(InvalidEmailError);
        }

        var displayName = NormalizeDisplayName(request?.DisplayName);
        if (displayName is null)
        {
            return OrgInviteResult.Invalid(InvalidDisplayNameError);
        }

        if (!_urls.TryGetBase(out var baseUrl))
        {
            return OrgInviteResult.Unavailable();
        }

        var tenant = caller.OrganizationId;

        // W-003: a peer-admin target is refused BEFORE any lock (a plain read), so two admins inviting each other never
        // hold one row each and wait for the other's. The locked re-read below still decides on the committed state.
        if (await IsPeerAdminAsync(tenant, p => p.Email == email, caller.StaffUserId, cancellationToken))
        {
            return OrgInviteResult.Conflict(TargetIsOrgAdminError);
        }

        var now = _timeProvider.GetUtcNow();
        Staged? staged = null;
        var outcome = await WithDeadlockRetryAsync(async () =>
        {
            try
            {
                await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

                // The target is addressed by email, so its id is read first (a plain read; null for a new address). Then the
                // caller (S-004, the #840 conditional re-check) and the target are locked one statement each in the global
                // order (LockCallerAndTargetAsync). The target lock serializes concurrent invites of the same existing person
                // (cold review #8): a second invite waits, and its void then sees (and voids) the first one's committed token.
                // A new address locks only the caller; the unique index arbitrates that race.
                var targetId = await _dbContext.People
                    .AsNoTracking()
                    .InOrganization(tenant)
                    .Where(p => p.Email == email)
                    .Select(p => (Guid?)p.Id)
                    .FirstOrDefaultAsync(cancellationToken);
                if (!await LockCallerAndTargetAsync(tenant, caller.StaffUserId, targetId, cancellationToken))
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return OrgInviteResult.Forbidden();
                }

                // Bounded by the caller's own tenant: the same address in another customer is a different person. Read AFTER
                // the lock, so the password / disabled / admin state checked below is the committed one.
                var person = await _dbContext.People
                    .InOrganization(tenant)
                    .FirstOrDefaultAsync(p => p.Email == email, cancellationToken);

                // The address moved between the id read and the lock (a concurrent invite created that person): the row
                // found is not the one locked, so nothing is staged on it. Retryable, like the unique-index race below.
                if (person is not null && person.Id != targetId)
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return OrgInviteResult.Conflict(InviteConflictError);
                }

                bool created;
                if (person is not null)
                {
                    var refusal = RefuseReuse(person, caller.StaffUserId);
                    if (refusal is not null)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgInviteResult.Conflict(refusal);
                    }

                    created = false;
                }
                else
                {
                    person = new Person
                    {
                        Id = Guid.NewGuid(),
                        OrganizationId = tenant,
                        Email = email,
                        DisplayName = displayName,
                        CreatedAt = now,
                    };
                    _dbContext.People.Add(person);
                    created = true;
                }

                // Issued BY the calling admin (never the null issuer: this link is handed to the admin, a third party).
                var issued = await _tokens.StageIssueAsync(
                    CredentialTokenPurposes.Invite,
                    CredentialSubject.ForPerson(person.Id),
                    tenant,
                    issuedByPersonId: caller.StaffUserId,
                    now,
                    cancellationToken: cancellationToken);

                _dbContext.OrgAuditEvents.Add(IssuedAudit(
                    tenant,
                    caller.StaffUserId,
                    person.Id,
                    now,
                    string.Create(CultureInfo.InvariantCulture, $"{{\"actorRole\":\"{Person.OrgAdminRole}\",\"created\":{(created ? "true" : "false")}}}")));

                await _dbContext.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                staged = new Staged(person.Id, created, issued);
                return null;
            }
            catch (DbUpdateException exception) when (IsUniqueViolation(exception))
            {
                // Two admins inviting the same new address at once: the (OrganizationId, Email) unique index lets exactly
                // one create the person. The loser wrote nothing (rolled back); it can simply retry and will re-issue.
                _dbContext.ChangeTracker.Clear();
                return OrgInviteResult.Conflict(InviteConflictError);
            }
        });

        if (outcome is not null)
        {
            return outcome;
        }

        // A new person keeps the copy-link flow; a reused one is delivered under the CR-001 rule (see the remarks).
        return await DeliverAsync(staged!, tenant, email, baseUrl, emailOnlyWhenConfigured: !staged!.Created, cancellationToken);
    }

    /// <summary>
    /// Invites an EXISTING person of the caller's organization by id (#849): <c>POST /api/org/people/{personId}/invite
    /// {email}</c>. For a person with no email on file (a legacy allowlist staffer backfilled from <c>StaffUser</c>) the
    /// email is set in the SAME transaction as the invite, so the invite targets that person instead of creating a
    /// duplicate. The person keeps their enrollments; they move off the allowlist when they redeem the invite.
    /// </summary>
    /// <remarks>
    /// <para>
    /// Isolation: the person is read <c>InOrganization(tenant)</c> by id, so another customer's person is the same bare
    /// 404 as an id that never existed. The reuse rules (disabled, peer admin, already active) are the email invite's.
    /// A person whose stored email DIFFERS from the requested one is refused (<see cref="EmailMismatchError"/>): this
    /// action never changes an address already on file. An email held by another person of the organization is refused
    /// by the <c>(OrganizationId, Email)</c> unique index (<see cref="EmailInUseError"/>), and nothing is written.
    /// </para>
    /// <para>
    /// <b>Accepted residual risk (#862 F2, Tom's #849 principle).</b> For a person with no stored email the admin chooses
    /// the delivery address, so an org admin can set a legacy person's email to any address they control and receive the
    /// link even with a mailer configured. Org admins already control everyone in their organization; documented in the
    /// planner guide and OPERATE.md.
    /// </para>
    /// <para>
    /// <b>Locks (#862 W-003).</b> Peer-admin refusal by a plain read before any lock; then the caller's locked re-check
    /// (#840) and the target's row, one statement each in the global order <see cref="PersonSessionLock.InLockOrder"/>; a
    /// deadlock is retried once, then <c>409 invite-conflict</c>.
    /// </para>
    /// </remarks>
    /// <param name="personId">The route's person id.</param>
    /// <param name="request">The request body (may be <c>null</c>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OrgInviteResult> InvitePersonAsync(
        Guid personId,
        InviteExistingOrgPersonRequest? request,
        CancellationToken cancellationToken = default)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return OrgInviteResult.Unauthenticated();
        }

        if (!ExerciseAdminRoles.IsOrgAdmin(caller.Role) || !caller.IsOrgScope)
        {
            return OrgInviteResult.Forbidden();
        }

        var email = NormalizeEmail(request?.Email);
        if (email is null)
        {
            return OrgInviteResult.Invalid(InvalidEmailError);
        }

        if (!_urls.TryGetBase(out var baseUrl))
        {
            return OrgInviteResult.Unavailable();
        }

        var tenant = caller.OrganizationId;

        // W-003: refuse a peer admin before any lock (see InviteAsync). A foreign or missing id reads nothing here and is
        // answered by the locked read below with the bare 404.
        if (await IsPeerAdminAsync(tenant, p => p.Id == personId, caller.StaffUserId, cancellationToken))
        {
            return OrgInviteResult.Conflict(TargetIsOrgAdminError);
        }

        var now = _timeProvider.GetUtcNow();
        Staged? staged = null;
        var outcome = await WithDeadlockRetryAsync(async () =>
        {
            try
            {
                await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

                // #862 S-002 (the #840 conditional re-check of the caller) and the target's row (S-001: a second invite
                // waits on it, and its void then sees the first one's committed token), one statement each in the global
                // lock order. A foreign or missing id locks nothing, and the read below answers the bare 404.
                if (!await LockCallerAndTargetAsync(tenant, caller.StaffUserId, personId, cancellationToken))
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return OrgInviteResult.Forbidden();
                }

                // The bare-404 pattern: another customer's person is indistinguishable from a missing one, and so is a
                // deleted one (#885; read under the target lock).
                var person = await _dbContext.People
                    .InOrganization(tenant)
                    .FirstOrDefaultAsync(p => p.Id == personId && p.DeletedAt == null, cancellationToken);
                if (person is null)
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return OrgInviteResult.NotFound();
                }

                var refusal = RefuseReuse(person, caller.StaffUserId)
                    ?? (person.Email is { Length: > 0 } stored && !string.Equals(stored, email, StringComparison.OrdinalIgnoreCase)
                        ? EmailMismatchError
                        : null);
                if (refusal is not null)
                {
                    await transaction.RollbackAsync(cancellationToken);
                    return OrgInviteResult.Conflict(refusal);
                }

                var emailSet = string.IsNullOrEmpty(person.Email);
                if (emailSet)
                {
                    person.Email = email;
                }

                // Issued BY the calling admin, exactly as the email invite.
                var issued = await _tokens.StageIssueAsync(
                    CredentialTokenPurposes.Invite,
                    CredentialSubject.ForPerson(person.Id),
                    tenant,
                    issuedByPersonId: caller.StaffUserId,
                    now,
                    cancellationToken: cancellationToken);

                _dbContext.OrgAuditEvents.Add(IssuedAudit(
                    tenant,
                    caller.StaffUserId,
                    person.Id,
                    now,
                    string.Create(CultureInfo.InvariantCulture, $"{{\"actorRole\":\"{Person.OrgAdminRole}\",\"created\":false,\"emailSet\":{(emailSet ? "true" : "false")}}}")));

                await _dbContext.SaveChangesAsync(cancellationToken);
                await transaction.CommitAsync(cancellationToken);
                staged = new Staged(person.Id, false, issued);
                return null;
            }
            catch (DbUpdateException exception) when (IsUniqueViolation(exception))
            {
                // The address belongs to another person of this organization (the (OrganizationId, Email) unique index).
                // The transaction rolled back: no email was set, no token issued and nothing was audited.
                _dbContext.ChangeTracker.Clear();
                return OrgInviteResult.Conflict(EmailInUseError);
            }
        });

        if (outcome is not null)
        {
            return outcome;
        }

        // #862 (Tom, 2026-11-20), the CR-001 rule of the ops route: while this host has NO mailer the link is returned to
        // the inviting admin for copy-link delivery. That admin could redeem it themselves and take the person's account;
        // that risk is ACCEPTED and documented (planner guide, OPERATE.md). Once a mailer IS configured, the link goes to
        // the address by email only and inviteUrl is null, even when the send fails (the admin re-invites).
        return await DeliverAsync(staged!, tenant, email, baseUrl, emailOnlyWhenConfigured: true, cancellationToken);
    }

    private static string? RefuseReuse(Person person, Guid callerId)
    {
        if (person.DisabledAt is not null)
        {
            return PersonDisabledError;
        }

        // A PEER admin is refused whatever their password state. The caller themselves is not a peer: an admin who
        // re-invites their own row falls through to the password check (#862 S-003): with a Pulse password that is
        // AlreadyActive; an admin who signs in through the allowlist and has none gets an invite to set one for their own
        // account, which grants them nothing new.
        if (Person.IsOrgAdmin(person.OrgRole) && person.Id != callerId)
        {
            return TargetIsOrgAdminError;
        }

        return string.IsNullOrEmpty(person.PasswordHash) ? null : AlreadyActiveError;
    }

    private static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is SqlException { Number: UniqueIndexViolation or UniqueConstraintViolation };

    private static OrgAuditEvent IssuedAudit(Guid tenant, Guid actor, Guid subject, DateTimeOffset now, string payload) => new()
    {
        Id = Guid.NewGuid(),
        OrganizationId = tenant,
        Kind = InviteIssuedKind,
        Outcome = PasswordResetService.SuccessOutcome,
        ActorPersonId = actor,
        SubjectPersonId = subject,
        ExerciseId = null,
        Payload = payload,
        OccurredAt = now,
    };

    /// <summary>Whether the target is ANOTHER org admin, by a plain (unlocked) read (#862 W-003).</summary>
    private Task<bool> IsPeerAdminAsync(
        Guid tenant,
        System.Linq.Expressions.Expression<Func<Person, bool>> target,
        Guid callerId,
        CancellationToken cancellationToken) =>
        _dbContext.People
            .AsNoTracking()
            .InOrganization(tenant)
            .Where(target)
            .AnyAsync(p => p.Id != callerId && p.OrgRole == Person.OrgAdminRole, cancellationToken);

    /// <summary>
    /// Locks the caller and the target, one statement each, in the global lock order
    /// (<see cref="PersonSessionLock.InLockOrder"/>, the #858 documented order). The caller's lock is the #840 conditional
    /// re-check (#862 S-002 / S-004, <see cref="PersonSessionLock.LockIfAuthorizedAsync"/>): the caller was authorized
    /// before the transaction opened, so their row is locked only while they are STILL an enabled org admin. A demotion
    /// or disable that committed meanwhile matches nothing (false: 403); one still in flight waits behind this lock. The
    /// target's lock is the plain <see cref="PersonSessionLock.LockAsync"/> (zero rows for a missing id).
    /// </summary>
    /// <param name="tenant">The caller's organization.</param>
    /// <param name="callerId">The calling admin.</param>
    /// <param name="targetId">The target, or <c>null</c> when there is none yet (a new address).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>false</c> when the caller is no longer an enabled org admin.</returns>
    private async Task<bool> LockCallerAndTargetAsync(Guid tenant, Guid callerId, Guid? targetId, CancellationToken cancellationToken)
    {
        var ids = targetId is { } target ? PersonSessionLock.InLockOrder(callerId, target) : [callerId];
        foreach (var lockedId in ids)
        {
            if (lockedId == callerId)
            {
                if (!await PersonSessionLock.LockIfAuthorizedAsync(_dbContext, lockedId, tenant, requireOrgAdmin: true, cancellationToken))
                {
                    return false;
                }
            }
            else
            {
                await PersonSessionLock.LockAsync(_dbContext, lockedId, tenant, cancellationToken);
            }
        }

        return true;
    }

    /// <summary>
    /// Runs one invite transaction, retrying it ONCE when SQL Server picks it as a deadlock victim (rolled back whole, so
    /// nothing was written), then answering <c>409 invite-conflict</c> — the <c>OrgPeopleService</c> rule (#862 W-003).
    /// </summary>
    /// <param name="attempt">The transaction; <c>null</c> when it committed, otherwise the refusal to answer.</param>
    private async Task<OrgInviteResult?> WithDeadlockRetryAsync(Func<Task<OrgInviteResult?>> attempt)
    {
        for (var tries = 1; ; tries++)
        {
            try
            {
                return await attempt();
            }
            catch (Exception exception) when (SqlDeadlock.IsDeadlock(exception))
            {
                _dbContext.ChangeTracker.Clear();
                if (tries >= 2)
                {
                    return OrgInviteResult.Conflict(InviteConflictError);
                }
            }
        }
    }

    /// <summary>
    /// Builds the link and delivers it. With <paramref name="emailOnlyWhenConfigured"/> and a configured mailer the link is
    /// emailed only and <c>inviteUrl</c> is <c>null</c> (CR-001); otherwise it is returned (and emailed too when a mailer
    /// is configured).
    /// </summary>
    private async Task<OrgInviteResult> DeliverAsync(
        Staged staged,
        Guid tenant,
        string email,
        string baseUrl,
        bool emailOnlyWhenConfigured,
        CancellationToken cancellationToken)
    {
        var inviteUrl = BuildInviteUrl(baseUrl, staged.Issued.RawToken);
        var linkReturned = !(emailOnlyWhenConfigured && _mailer.IsConfigured);
        var emailed = await TrySendAsync(tenant, email, inviteUrl, linkReturned, cancellationToken);
        return OrgInviteResult.Ok(new OrgInviteDto
        {
            PersonId = staged.PersonId.ToString(),
            InviteUrl = linkReturned ? inviteUrl : null,
            Emailed = emailed,
            Created = staged.Created,
        });
    }

    private async Task<bool> TrySendAsync(Guid tenant, string email, string inviteUrl, bool linkReturned, CancellationToken cancellationToken)
    {
        if (!_mailer.IsConfigured)
        {
            return false;
        }

        // The token is already committed, so a misbehaving mailer must never turn this into a 500 (the
        // AdminPasswordResetService rule, Gate-1 S-007): log the purpose only and answer anyway.
        try
        {
            // #895: the email names the inviting organization (never an exercise, #376).
            var organizationName = await CredentialMailOrganization.ReadNameAsync(_dbContext, tenant, cancellationToken);
            var outcome = await _mailer.SendCredentialLinkAsync(
                new CredentialMail
                {
                    Purpose = CredentialTokenPurposes.Invite,
                    Template = CredentialMailTemplate.StaffInvite,
                    OrganizationName = organizationName,
                    RecipientAddress = email,
                    Link = inviteUrl,
                },
                cancellationToken);
            return outcome == LinkMailSendOutcome.Sent;
        }
        catch (Exception exception) when (exception is not OperationCanceledException)
        {
            LogMailerFailed(CredentialTokenPurposes.Invite, exception.GetType().Name, linkReturned);
            return false;
        }
    }

    // The exception TYPE only: a provider message could echo the recipient or the link. Says whether the admin received the
    // link (#862 S-001 / F7): with a mailer configured, a reused or by-id invite returns none.
    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Credential email failed after the invite link was issued (purpose {Purpose}, {ExceptionType}); link returned to the admin: {LinkReturned}.")]
    private partial void LogMailerFailed(string purpose, string exceptionType, bool linkReturned);

    /// <summary>What a committed invite transaction produced.</summary>
    private sealed record Staged(Guid PersonId, bool Created, IssuedCredentialToken Issued);
}
