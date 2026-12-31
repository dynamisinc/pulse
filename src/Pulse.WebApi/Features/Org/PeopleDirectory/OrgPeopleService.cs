namespace Pulse.WebApi.Features.Org.PeopleDirectory;

using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.Enrollments;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Sso;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// The org directory (identity-auth-roles/19, ADMIN-IDENTITY-MODEL §1.1 / §7): lists the people of the caller's OWN
/// organization, and lets an org admin grant or revoke the org-admin grant (<see cref="Person.OrgRole"/>) and disable or
/// enable a person. Behind <c>/api/org/people</c>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation (always-Critical).</b> The tenant is the caller's SERVER-resolved organization
/// (<see cref="StaffCaller.OrganizationId"/>), never a request value. Every <c>People</c> / <c>Exercises</c> /
/// <c>StaffUsers</c> read is bounded with <c>InOrganization(tenant)</c>, so another customer's person id is the same bare
/// <c>404</c> as an id that does not exist. One-off participants (<c>Enrollment.PersonId</c> null) have no
/// <see cref="Person"/> row and so can never appear.
/// </para>
/// <para>
/// <b>The last-org-admin safeguard.</b> Revoking the grant from, or disabling, the last ENABLED org admin
/// (<c>OrgRole = orgAdmin AND DisabledAt IS NULL</c>) is refused with <c>409 last-org-admin</c>. The count is taken in
/// the SAME transaction as the write, by an <c>UPDATE … SET OrgRole = OrgRole</c> over exactly those rows: the update
/// locks every enabled admin row of the organization until commit (a write lock, which read-committed snapshot does not
/// bypass), and its row count IS the count. Two admins demoting or disabling each other concurrently therefore
/// serialize on those row locks, and the second recounts after the first commits — never leaving zero.
/// </para>
/// <para>
/// <b>Grant-revoke rule (§1.1).</b> Revoking the grant revokes the person's org-scope sessions; disabling revokes ALL of
/// their sessions (any exercise and org scope) — both in the same transaction, access and refresh — and the matching
/// live hub connections are cut after the commit. Granting the grant, and enabling, ALSO revoke any still-live session in
/// that same scope (W-001), so a session that somehow outlived the earlier revoke can never come back to life. The
/// target's person row is locked before every sweep, serializing it against a concurrent sign-in (#839,
/// <see cref="PersonSessionLock"/>).
/// </para>
/// <para>
/// <b>Promotion voids credential links.</b> Granting the org-admin grant voids every outstanding credential token
/// (invite and reset) of the person in the same transaction (#665 review W5).
/// </para>
/// <para>
/// <b>The caller's own authority is re-checked under the lock (#840).</b> The caller is authorized before the write
/// transaction opens; inside it, their own row is re-read with a locking no-op update that matches only an enabled org
/// admin of the organization. An admin demoted or disabled while their own PATCH is in flight is refused with 403.
/// </para>
/// <para>
/// <b>Details (#884).</b> An org admin may correct a person's display name (written to the person and the staff facet;
/// nothing revoked) or email. The email is the sign-in name, so an email change is a credential change under the same
/// locks: every invite / reset link is voided, every session revoked (hub connections cut after commit), and any
/// org-sign-in choice the old address verified deleted; the password is kept (D-884-1). A peer org admin's email is
/// refused (<c>409 target-is-org-admin</c>, W5); an address held by another person is <c>409 email-in-use</c>.
/// </para>
/// <para>
/// <b>Audit.</b> Each change writes one <see cref="OrgAuditEvent"/> (no XC-004 <c>TelemetryEvent</c>: the change touches
/// no exercise) in the same unit of work, through <see cref="StaffChangeRecorder"/>'s org-level overload. A no-op (grant
/// to an existing admin, enable of an enabled person, …) writes nothing.
/// </para>
/// </remarks>
public sealed partial class OrgPeopleService
{
    /// <summary>The default directory page size.</summary>
    public const int DefaultPageSize = 25;

    /// <summary>The largest page size a caller may ask for.</summary>
    public const int MaxPageSize = 100;

    /// <summary>The longest search term accepted.</summary>
    public const int MaxSearchLength = 200;

    /// <summary>409: the change would leave the organization with no enabled org admin.</summary>
    public const string LastOrgAdminError = "last-org-admin";

    /// <summary>409: an org admin may not disable themselves.</summary>
    public const string CannotDisableSelfError = "cannot-disable-self";

    /// <summary>400: the PATCH body must carry exactly one of <c>isOrgAdmin</c> / <c>disabled</c> / <c>displayName</c> / <c>email</c>.</summary>
    public const string InvalidRequestError = "invalid-request";

    /// <summary>
    /// The 409 error code for an org-admin grant to a person who has no Pulse password and no work account yet (#848): the grant would void
    /// their unused invite and a peer admin cannot be re-invited, so the grant waits until they have a way to sign in.
    /// </summary>
    public const string PersonHasNoPasswordError = "person-has-no-password";

    /// <summary>409: the change lost a deadlock twice to a concurrent change; nothing changed, retry.</summary>
    public const string ConcurrentChangeError = "concurrent-change";

    /// <summary>400: <c>page</c> / <c>pageSize</c> out of range.</summary>
    public const string InvalidPagingError = "invalid-paging";

    /// <summary>400: the search term is longer than <see cref="MaxSearchLength"/>.</summary>
    public const string SearchTooLongError = "search-too-long";

    /// <summary>Org-audit kind: <c>OrgRole = orgAdmin</c> granted.</summary>
    public const string OrgRoleGrantedKind = "org.person.org-role-granted";

    /// <summary>Org-audit kind: <c>OrgRole</c> revoked.</summary>
    public const string OrgRoleRevokedKind = "org.person.org-role-revoked";

    /// <summary>Org-audit kind: person disabled.</summary>
    public const string DisabledKind = "org.person.disabled";

    /// <summary>Org-audit kind: person enabled.</summary>
    public const string EnabledKind = "org.person.enabled";

    /// <summary>Org-audit kind: display name changed (#884).</summary>
    public const string DisplayNameChangedKind = "org.person.display-name-changed";

    /// <summary>Org-audit kind: email (the sign-in name) changed (#884).</summary>
    public const string EmailChangedKind = "org.person.email-changed";

    /// <summary>400: a missing, blank or over-long display name (the invite's rule and code).</summary>
    public const string InvalidDisplayNameError = OrgInviteService.InvalidDisplayNameError;

    /// <summary>400: a missing or malformed email; an email cannot be cleared (the invite's rule and code).</summary>
    public const string InvalidEmailError = OrgInviteService.InvalidEmailError;

    /// <summary>409: the email is already held by another person of the organization (#884, the invite's code).</summary>
    public const string EmailInUseError = OrgInviteService.EmailInUseError;

    /// <summary>
    /// 409: the change is refused on a PEER org admin (W5: another admin's sign-in name, like their password, is theirs to
    /// change). The same code the admin reset and the invite use.
    /// </summary>
    public const string TargetIsOrgAdminError = AdminPasswordResetService.TargetIsOrgAdminError;

    private const int UniqueIndexViolation = 2601;
    private const int UniqueConstraintViolation = 2627;

    private readonly PulseDbContext _dbContext;
    private readonly StaffCallerContext _staffCaller;
    private readonly ISessionConnectionRevoker _connectionRevoker;
    private readonly TimeProvider _timeProvider;
    private readonly ILogger<OrgPeopleService> _logger;
    private readonly SsoFlow? _sso;

    // #858 review: set the moment a change commits. A deadlock surfacing AFTER that (a post-commit read or record) must
    // never re-run the committed change, so the retry only ever replays work that was rolled back.
    private bool _changeCommitted;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request-scoped persistence context (one unit of work).</param>
    /// <param name="staffCaller">The resolved staff caller (identity, role and tenant from the caller's own session).</param>
    /// <param name="connectionRevoker">Cuts the live hub connections of the sessions a change revokes.</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="logger">Logs a post-commit connection cut that failed.</param>
    /// <param name="sso">Says whether people can sign in with a work account.</param>
    public OrgPeopleService(
        PulseDbContext dbContext,
        StaffCallerContext staffCaller,
        ISessionConnectionRevoker connectionRevoker,
        TimeProvider timeProvider,
        ILogger<OrgPeopleService>? logger = null,
        SsoFlow? sso = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(staffCaller);
        ArgumentNullException.ThrowIfNull(connectionRevoker);
        ArgumentNullException.ThrowIfNull(timeProvider);

        _dbContext = dbContext;
        _staffCaller = staffCaller;
        _connectionRevoker = connectionRevoker;
        _timeProvider = timeProvider;
        _logger = logger ?? NullLogger<OrgPeopleService>.Instance;
        _sso = sso;
    }

    /// <summary>Lists one page of the caller's organization's people, optionally filtered by name or email.</summary>
    /// <param name="search">A case-insensitive substring of the display name or email, or <c>null</c>.</param>
    /// <param name="page">The 1-based page (default 1).</param>
    /// <param name="pageSize">The page size (default <see cref="DefaultPageSize"/>, at most <see cref="MaxPageSize"/>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OrgPeopleResult> ListAsync(string? search, int? page, int? pageSize, CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await AuthorizeAsync(cancellationToken);
        if (refusal is not null)
        {
            return refusal;
        }

        var pageNumber = page ?? 1;
        var size = pageSize ?? DefaultPageSize;
        if (pageNumber < 1 || size < 1 || size > MaxPageSize || (long)(pageNumber - 1) * size > int.MaxValue)
        {
            return OrgPeopleResult.Invalid(InvalidPagingError);
        }

        var term = search?.Trim();
        if (term is { Length: > MaxSearchLength })
        {
            return OrgPeopleResult.Invalid(SearchTooLongError);
        }

        var tenant = caller!.OrganizationId;
        // #885: a deleted person has left the directory.
        var people = _dbContext.People.AsNoTracking().InOrganization(tenant).Where(p => p.DeletedAt == null);
        if (!string.IsNullOrEmpty(term))
        {
            people = people.Where(p => p.DisplayName.Contains(term) || (p.Email != null && p.Email.Contains(term)));
        }

        var total = await people.CountAsync(cancellationToken);
        var waitingIds = await ReadWaitingIdsAsync(tenant, cancellationToken);
        var rows = await people
            // Whoever waits for access first: somebody has to act on them.
            .OrderByDescending(p => waitingIds.Contains(p.Id))
            .ThenBy(p => p.DisplayName)
            .ThenBy(p => p.Id)
            .Skip((pageNumber - 1) * size)
            .Take(size)
            .Select(PersonRow.Projection)
            .ToListAsync(cancellationToken);

        var items = await ToDtosAsync(tenant, rows, cancellationToken);
        return OrgPeopleResult.Ok(new OrgPeoplePageDto { Items = items, Page = pageNumber, PageSize = size, Total = total });
    }

    /// <summary>The people who have signed in with a work account and hold no role yet (<see cref="OrgPersonDto.WaitingForAccess"/>).</summary>
    private async Task<List<Guid>> ReadWaitingIdsAsync(Guid tenant, CancellationToken cancellationToken)
    {
        var connected = await _dbContext.People
            .AsNoTracking()
            .InOrganization(tenant)
            .Where(p => p.DisabledAt == null && p.DeletedAt == null && p.OrgRole != Person.OrgAdminRole
                && _dbContext.StaffWorkAccounts.Any(account => account.PersonId == p.Id && account.Email == p.Email))
            .Select(p => p.Id)
            .ToListAsync(cancellationToken);
        if (connected.Count == 0)
        {
            return [];
        }

        // org-scope-exempt(TenantChecked): only the people just read .InOrganization(tenant), and only their ids come back.
        var withRole = await _dbContext.Enrollments.IgnoreQueryFilters().Active().AsNoTracking()
            .Where(EnrollmentRoles.IsStaffEnrollment)
            .Where(enrollment => enrollment.PersonId != null && connected.Contains(enrollment.PersonId.Value))
            .Select(enrollment => enrollment.PersonId!.Value)
            .Distinct()
            .ToListAsync(cancellationToken);
        return [.. connected.Except(withRole)];
    }

    /// <summary>Reads one person of the caller's organization.</summary>
    /// <param name="personId">The person (route value).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status (a foreign or missing id is the bare 404).</returns>
    public async Task<OrgPeopleResult> GetAsync(Guid personId, CancellationToken cancellationToken = default)
    {
        var (caller, refusal) = await AuthorizeAsync(cancellationToken);
        if (refusal is not null)
        {
            return refusal;
        }

        var dto = await ReadPersonAsync(caller!.OrganizationId, personId, cancellationToken);
        return dto is null ? OrgPeopleResult.NotFound() : OrgPeopleResult.Ok(dto);
    }

    /// <summary>
    /// Applies ONE change to a person of the caller's organization: grant/revoke the org-admin grant, or disable/enable.
    /// </summary>
    /// <param name="personId">The person (route value).</param>
    /// <param name="request">The body (may be <c>null</c>).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome the endpoint maps to a status.</returns>
    public async Task<OrgPeopleResult> UpdateAsync(Guid personId, UpdateOrgPersonRequest? request, CancellationToken cancellationToken = default)
    {
        // Sonnet L6: the change locks several person rows, so two concurrent changes can deadlock. SQL Server rolls the
        // victim back whole (nothing changed); it is retried ONCE from the top, then answered with a clean 409.
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                return await UpdateOnceAsync(personId, request, cancellationToken);
            }
            catch (Exception exception) when (SqlDeadlock.IsDeadlock(exception) && !_changeCommitted)
            {
                _dbContext.ChangeTracker.Clear();
                if (attempt >= 2)
                {
                    return OrgPeopleResult.Conflict(ConcurrentChangeError);
                }
            }
        }
    }

    private async Task<OrgPeopleResult> UpdateOnceAsync(Guid personId, UpdateOrgPersonRequest? request, CancellationToken cancellationToken)
    {
        var (caller, refusal) = await AuthorizeAsync(cancellationToken);
        if (refusal is not null)
        {
            return refusal;
        }

        // Exactly one change per request, so each request is one audited action.
        if (request is null || request.ChangeCount != 1)
        {
            return OrgPeopleResult.Invalid(InvalidRequestError);
        }

        // #884: the name and the email are validated exactly as the invite validates them, before any lock.
        string? newDisplayName = null;
        string? newEmail = null;
        if (request.DisplayName is { } rawName)
        {
            newDisplayName = OrgInviteService.NormalizeDisplayName(rawName);
            if (newDisplayName is null)
            {
                return OrgPeopleResult.Invalid(InvalidDisplayNameError);
            }
        }

        if (request.Email is { } rawEmail)
        {
            // An empty string is a clear, and the email is the sign-in name: refused like a malformed one.
            newEmail = OrgInviteService.NormalizeEmail(rawEmail);
            if (newEmail is null || newEmail.Length > Person.MaxEmailLength)
            {
                return OrgPeopleResult.Invalid(InvalidEmailError);
            }
        }

        var tenant = caller!.OrganizationId;
        var reducesAdmins = request.IsOrgAdmin == false || request.Disabled == true;
        var now = _timeProvider.GetUtcNow();
        var actor = new StaffChangeActor(caller.StaffUserId, caller.Role, caller.SessionId);

        List<Guid> revokedSessionIds = [];
        await using (var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken))
        {
            // The last-org-admin lock + count (see the type remarks). Taken BEFORE the target is read, so the target's
            // own state below is read after any concurrent admin change has committed.
            var enabledAdmins = reducesAdmins
                ? await _dbContext.People
                    .InOrganization(tenant)
                    .Where(p => p.OrgRole == Person.OrgAdminRole && p.DisabledAt == null)
                    .ExecuteUpdateAsync(setters => setters.SetProperty(p => p.OrgRole, p => p.OrgRole), cancellationToken)
                : 0;

            // Then the caller and the target, one statement each, in the global lock order (PersonSessionLock.InLockOrder)
            // — sessions only after:
            // - #840: the caller was authorized before this transaction opened. Their row is re-read here as a locking
            //   no-op only while still an ENABLED org admin of this organization: a demotion or disable of the caller that
            //   committed meanwhile matches nothing and is refused with 403; one not committed yet waits behind this.
            // - #839: the target's row, BEFORE its sessions are swept (and before it is read), serializing this change
            //   against a concurrent sign-in mint for the same person.
            foreach (var lockedId in PersonSessionLock.InLockOrder(caller.StaffUserId, personId))
            {
                if (lockedId == caller.StaffUserId)
                {
                    if (!await PersonSessionLock.LockIfAuthorizedAsync(_dbContext, lockedId, tenant, requireOrgAdmin: true, cancellationToken))
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Forbidden();
                    }
                }
                else
                {
                    await PersonSessionLock.LockAsync(_dbContext, lockedId, tenant, cancellationToken);
                }
            }

            // The bare-404 pattern: another customer's person is indistinguishable from a missing one.
            // #885: a deleted person is the same bare 404 (read under the target lock, so a delete that committed
            // meanwhile is seen).
            var person = await _dbContext.People
                .InOrganization(tenant)
                .FirstOrDefaultAsync(p => p.Id == personId && p.DeletedAt == null, cancellationToken);
            if (person is null)
            {
                await transaction.RollbackAsync(cancellationToken);
                return OrgPeopleResult.NotFound();
            }

            var isEnabledAdmin = Person.IsOrgAdmin(person.OrgRole) && person.DisabledAt is null;
            string? auditKind = null;
            string? payload = null;

            if (request.IsOrgAdmin is { } grant)
            {
                if (grant && !Person.IsOrgAdmin(person.OrgRole))
                {
                    // #848: the grant voids every outstanding link (W5, below), and a peer admin can never be re-invited,
                    // so granting org admin to someone who has not set a Pulse password yet would strand them with a dead
                    // invite. Refused until they have set one: invite first, then make them an admin. Someone who signs in
                    // with a work account has a way in that the grant does not touch.
                    if (string.IsNullOrEmpty(person.PasswordHash) && !await SignsInWithWorkAccountAsync(person, cancellationToken))
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(PersonHasNoPasswordError);
                    }

                    person.OrgRole = Person.OrgAdminRole;
                    await EnsureStaffFacetAsync(person, now, cancellationToken);

                    // #665 adversarial review W5: a reset or invite link issued while the person was NOT an admin must
                    // never be redeemable once they are one (it would hand a non-admin-era link holder an admin
                    // credential). Every outstanding token of both purposes is voided in this transaction.
                    var voided = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                        _dbContext, CredentialSubject.ForPerson(person.Id), tenant, now, cancellationToken);

                    // W-001: an org-scope session that outlived an earlier revoke of the grant must not come back to life
                    // with it. Any still-live org-scope session of the person is revoked; they sign in again.
                    revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                        _dbContext, person.Id, PersonSessionScope.OrgScopeOnly, now, cancellationToken);
                    auditKind = OrgRoleGrantedKind;
                    payload = Payload(caller.Role, revokedSessionIds.Count, tokensVoided: voided);
                }
                else if (!grant && Person.IsOrgAdmin(person.OrgRole))
                {
                    if (isEnabledAdmin && enabledAdmins <= 1)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(LastOrgAdminError);
                    }

                    person.OrgRole = null;
                    revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                        _dbContext, person.Id, PersonSessionScope.OrgScopeOnly, now, cancellationToken);
                    auditKind = OrgRoleRevokedKind;
                    payload = Payload(caller.Role, revokedSessionIds.Count);
                }
            }
            else if (newDisplayName is not null)
            {
                if (!string.Equals(person.DisplayName, newDisplayName, StringComparison.Ordinal))
                {
                    // The AAR exports and the staff directories read the staff facet's name, so it moves with the person's.
                    // A name is not a credential: nothing is revoked or voided.
                    person.DisplayName = newDisplayName;
                    var facet = await _dbContext.StaffUsers
                        .InOrganization(tenant)
                        .FirstOrDefaultAsync(u => u.Id == person.Id, cancellationToken);
                    if (facet is not null)
                    {
                        facet.DisplayName = newDisplayName;
                    }

                    auditKind = DisplayNameChangedKind;
                    payload = Payload(caller.Role, revoked: 0);
                }
            }
            else if (newEmail is not null)
            {
                if (!string.Equals(person.Email, newEmail, StringComparison.Ordinal))
                {
                    // W5: another org admin's sign-in name is theirs to change (as their password is: the admin reset
                    // refuses a peer). Read under the target's lock, so a grant that committed meanwhile is seen.
                    if (Person.IsOrgAdmin(person.OrgRole) && person.Id != caller.StaffUserId)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(TargetIsOrgAdminError);
                    }

                    // The fast, friendly answer; the unique index below is the arbiter of a concurrent claim.
                    if (await _dbContext.People
                            .InOrganization(tenant)
                            .AnyAsync(p => p.Email == newEmail && p.Id != person.Id, cancellationToken))
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(EmailInUseError);
                    }

                    // D-884-1: no verify-new-address step. The email is the sign-in name, so the change is a credential
                    // change: every invite / reset link (addressed to, and redeemable as, the old address) is voided,
                    // every session of any scope is revoked, and an org-sign-in choice the old address verified is
                    // deleted (the mint re-checks it under this same lock). The password is kept: the person signs in with
                    // the new address and the same password.
                    person.Email = newEmail;
                    var voided = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                        _dbContext, CredentialSubject.ForPerson(person.Id), tenant, now, cancellationToken);
                    revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                        _dbContext, person.Id, PersonSessionScope.All, now, cancellationToken);
                    await OrgStaffLoginService.StageCredentialChangeInvalidationAsync(_dbContext, person.Id, cancellationToken);

                    // The connection belongs to the old address, and must not come back if that address does.
                    await _dbContext.StaffWorkAccounts.Where(row => row.PersonId == person.Id).ExecuteDeleteAsync(cancellationToken);
                    auditKind = EmailChangedKind;
                    payload = Payload(caller.Role, revokedSessionIds.Count, tokensVoided: voided);
                }
            }
            else if (request.Disabled is true)
            {
                if (person.DisabledAt is null)
                {
                    // The last-admin rule answers first (it is the stronger reason); otherwise an admin may still never
                    // disable themselves — that would sign them out of the console they are using, with no way back in.
                    if (isEnabledAdmin && enabledAdmins <= 1)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(LastOrgAdminError);
                    }

                    if (person.Id == caller.StaffUserId)
                    {
                        await transaction.RollbackAsync(cancellationToken);
                        return OrgPeopleResult.Conflict(CannotDisableSelfError);
                    }

                    person.DisabledAt = now;
                    revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                        _dbContext, person.Id, PersonSessionScope.All, now, cancellationToken);

                    // #668 review W-001: a disable is often the answer to a compromised account or a leaked link. Void
                    // every outstanding reset / invite link now, so a later Enable never revives one issued before it.
                    var voided = await CredentialTokenService.StageCredentialChangeInvalidationAsync(
                        _dbContext, CredentialSubject.ForPerson(person.Id), tenant, now, cancellationToken);
                    auditKind = DisabledKind;
                    payload = Payload(caller.Role, revokedSessionIds.Count, tokensVoided: voided);
                }
            }
            else if (request.Disabled is false && person.DisabledAt is not null)
            {
                person.DisabledAt = null;

                // They connect their work account anew, which is also how an administrator moves them to a different one.
                // An organization choice that the old one opened goes with it.
                await _dbContext.StaffWorkAccounts.Where(row => row.PersonId == person.Id).ExecuteDeleteAsync(cancellationToken);
                await OrgStaffLoginService.StageCredentialChangeInvalidationAsync(_dbContext, person.Id, cancellationToken);

                // W-001: a session that outlived the disable must not come back to life with the enable. Every still-live
                // session of the person is revoked; they sign in again.
                revokedSessionIds = await PersonSessionRevoker.StageRevokeAsync(
                    _dbContext, person.Id, PersonSessionScope.All, now, cancellationToken);
                auditKind = EnabledKind;
                payload = Payload(caller.Role, revokedSessionIds.Count);
            }

            if (auditKind is null)
            {
                // A no-op: nothing changed, so nothing is written or audited.
                await transaction.RollbackAsync(cancellationToken);
            }
            else
            {
                StaffChangeRecorder.Stage(_dbContext, tenant, actor, person.Id, auditKind, payload!, now);
                try
                {
                    await _dbContext.SaveChangesAsync(cancellationToken);
                }
                catch (DbUpdateException exception) when (newEmail is not null && IsUniqueViolation(exception))
                {
                    // A concurrent change or invite claimed the address after the pre-check: the (OrganizationId, Email)
                    // unique index refuses this one, and nothing of it is written (the transaction rolls back).
                    await transaction.RollbackAsync(cancellationToken);
                    _dbContext.ChangeTracker.Clear();
                    return OrgPeopleResult.Conflict(EmailInUseError);
                }

                await transaction.CommitAsync(cancellationToken);
                _changeCommitted = true;
            }
        }

        await CutRevokedConnectionsAfterCommitAsync(revokedSessionIds);

        var dto = await ReadPersonAsync(tenant, personId, cancellationToken);
        return dto is null ? OrgPeopleResult.NotFound() : OrgPeopleResult.Ok(dto);
    }

    /// <summary>
    /// The person has signed in with a work account at their present address, and work accounts are on.
    /// </summary>
    private async Task<bool> SignsInWithWorkAccountAsync(Person person, CancellationToken cancellationToken) =>
        _sso is { Methods.Count: > 0 }
        && await _dbContext.StaffWorkAccounts.AnyAsync(
            account => account.PersonId == person.Id && account.Email == person.Email, cancellationToken);

    private static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is Microsoft.Data.SqlClient.SqlException { Number: UniqueIndexViolation or UniqueConstraintViolation };

    /// <summary>
    /// The audit payload: the acting role and how many sessions and links the change revoked. Never a secret, and never a
    /// name or an address (an email change records neither the old nor the new one).
    /// </summary>
    private static string Payload(string actorRole, int revoked, int tokensVoided = 0) => string.Create(
        CultureInfo.InvariantCulture,
        $"{{\"actorRole\":{JsonSerializer.Serialize(actorRole)},\"sessionsRevoked\":{revoked},\"tokensVoided\":{tokensVoided}}}");

    /// <summary>
    /// Org-scope sign-in mints a session only for a person with a staff facet, so granting the org-admin grant creates the
    /// facet when missing (shared key, as <c>EnrollmentService.GrantAsync</c> does), in the same unit of work.
    /// </summary>
    private async Task EnsureStaffFacetAsync(Person person, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var hasFacet = await _dbContext.StaffUsers
            .InOrganization(person.OrganizationId)
            .AnyAsync(u => u.Id == person.Id, cancellationToken);
        if (!hasFacet)
        {
            _dbContext.StaffUsers.Add(new StaffUser
            {
                Id = person.Id,
                OrganizationId = person.OrganizationId,
                ExternalSubject = $"pulse|{person.Id:N}",
                DisplayName = person.DisplayName,
                CreatedAt = now,
            });
        }
    }

    private async Task<(StaffCaller? Caller, OrgPeopleResult? Refusal)> AuthorizeAsync(CancellationToken cancellationToken)
    {
        var caller = await _staffCaller.ResolveAsync(cancellationToken);
        if (caller is null)
        {
            return (null, OrgPeopleResult.Unauthenticated());
        }

        // Org admins only, on their org-scope session (the endpoint filter admits the role; the scope is checked here).
        if (!ExerciseAdminRoles.IsOrgAdmin(caller.Role) || !caller.IsOrgScope)
        {
            return (null, OrgPeopleResult.Forbidden());
        }

        return (caller, null);
    }

    private async Task<OrgPersonDto?> ReadPersonAsync(Guid tenant, Guid personId, CancellationToken cancellationToken)
    {
        var row = await _dbContext.People
            .AsNoTracking()
            .InOrganization(tenant)
            .Where(p => p.Id == personId && p.DeletedAt == null)
            .Select(PersonRow.Projection)
            .FirstOrDefaultAsync(cancellationToken);

        return row is null ? null : (await ToDtosAsync(tenant, [row], cancellationToken))[0];
    }

    private async Task<List<OrgPersonDto>> ToDtosAsync(Guid tenant, List<PersonRow> rows, CancellationToken cancellationToken)
    {
        var ids = rows.Select(row => row.Id).ToList();
        var enrollments = ids.Count == 0
            ? []
            : await (
                // org-scope-exempt(TenantChecked): every row must inner-join an Exercise of the caller's OWN server-resolved
                // organization (InOrganization below), and the person ids were themselves read .InOrganization(tenant).
                // The person ids were just read .InOrganization(tenant); the exercise join is bounded the same way, so an
                // enrollment straddling a tenant boundary is never listed. Enrollment is exercise-scoped and this read
                // spans the organization's exercises by design, so the exercise filter is bypassed explicitly.
                from enrollment in _dbContext.Enrollments.IgnoreQueryFilters().Active().AsNoTracking()
                join exercise in _dbContext.Exercises.AsNoTracking().InOrganization(tenant)
                    on enrollment.ExerciseId equals exercise.Id
                where enrollment.PersonId != null && ids.Contains(enrollment.PersonId.Value)
                orderby exercise.Name, exercise.Id
                select new EnrollmentRow(enrollment.PersonId!.Value, exercise.Id, exercise.Name, enrollment.Role, enrollment.IsLead))
                .ToListAsync(cancellationToken);

        var invited = ids.Count == 0
            ? []
            : (await InvitedPeople.In(_dbContext, tenant).Where(id => ids.Contains(id)).ToListAsync(cancellationToken)).ToHashSet();
        var byPerson = enrollments.ToLookup(row => row.PersonId);
        var workAccounts = await _dbContext.StaffWorkAccounts
            .AsNoTracking()
            .Where(account => ids.Contains(account.PersonId))
            .ToDictionaryAsync(account => account.PersonId, account => account.Email, cancellationToken);
        var now = _timeProvider.GetUtcNow();

        // Guids are stringified in memory (SQL Server renders uniqueidentifier UPPERCASE inside a translated ToString()).
        return rows.Select(row => new OrgPersonDto
        {
            Id = row.Id.ToString(),
            DisplayName = row.DisplayName,
            Email = row.Email,
            OrgRole = Person.IsOrgAdmin(row.OrgRole) ? Person.OrgAdminRole : null,
            Disabled = row.DisabledAt is not null,
            DisabledAt = row.DisabledAt?.ToString("O", CultureInfo.InvariantCulture),
            LockedOutUntil = row.LockedOutUntil is { } until && until > now
                ? until.ToString("O", CultureInfo.InvariantCulture)
                : null,
            HasPassword = row.HasPassword,
            WaitingForAccess = row.DisabledAt is null && !Person.IsOrgAdmin(row.OrgRole)
                && row.Email is not null && workAccounts.GetValueOrDefault(row.Id) == row.Email
                && !byPerson[row.Id].Any(e => EnrollmentRoles.IsStaffRole(e.Role)),
            Invited = invited.Contains(row.Id),
            Enrollments = byPerson[row.Id]
                .Select(e => new OrgPersonEnrollmentDto
                {
                    ExerciseId = e.ExerciseId.ToString(),
                    ExerciseName = e.ExerciseName,
                    Role = e.Role,
                    IsLead = e.IsLead,
                })
                .ToList(),
        }).ToList();
    }

    /// <summary>
    /// Cuts the live hub connections of the sessions the committed change revoked: each connection is taken out of the
    /// registry, removed from its exercise's staff and participant groups, then aborted.
    /// </summary>
    /// <remarks>
    /// Deliberately takes no request token and runs on <see cref="CancellationToken.None"/>. The revocation has already
    /// committed, so this cut must finish even if the caller drops the request: the revoker takes a connection out of the
    /// registry before it removes it from the groups, and a cancellation between those two steps would leave a
    /// connection no longer tracked (so never cut again) yet still in the staff group, receiving every broadcast.
    /// </remarks>
    /// <param name="revoked">The session ids the committed change revoked.</param>
    private async Task CutRevokedConnectionsAfterCommitAsync(List<Guid> revoked)
    {
        if (revoked.Count == 0)
        {
            return;
        }

        try
        {
            // CancellationToken.None: a committed revocation is never half-applied to the hub (see the remarks).
            await _connectionRevoker.RevokeAsync(revoked, CancellationToken.None);
        }
        catch (Exception exception)
        {
            // The sessions are already revoked in the database, but broadcasts go straight to the hub group, not through
            // a session check: a connection that survives this failure stays in the staff group and keeps receiving
            // them until it disconnects. Only its HTTP API calls are refused (the session is revoked); a reconnect is
            // refused at OnConnectedAsync.
            LogConnectionCutFailed(revoked.Count, exception);
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "{Count} revoked session(s) could not have their live connections cut; the org-directory change has committed.")]
    private partial void LogConnectionCutFailed(int count, Exception exception);

    /// <summary>
    /// The materialized person projection. No credential column is ever selected: whether a password is set is computed
    /// in SQL (a non-null, non-empty <c>PasswordHash</c>; an empty string is no password, #862 W-001), so the hash itself
    /// never leaves the database.
    /// </summary>
    private sealed record PersonRow(
        Guid Id,
        string DisplayName,
        string? Email,
        string? OrgRole,
        DateTimeOffset? DisabledAt,
        DateTimeOffset? LockedOutUntil,
        bool HasPassword)
    {
        public static System.Linq.Expressions.Expression<Func<Person, PersonRow>> Projection { get; } =
            p => new PersonRow(
                p.Id, p.DisplayName, p.Email, p.OrgRole, p.DisabledAt, p.LockedOutUntil, p.PasswordHash != null && p.PasswordHash != "");
    }

    private sealed record EnrollmentRow(Guid PersonId, Guid ExerciseId, string ExerciseName, string Role, bool IsLead);
}

/// <summary>The outcome kind of an <see cref="OrgPeopleService"/> call.</summary>
public enum OrgPeopleOutcome
{
    /// <summary>200 with a page or a person.</summary>
    Ok,

    /// <summary>400 with an error code.</summary>
    Invalid,

    /// <summary>No live staff session or no resolved tenant — 401.</summary>
    Unauthenticated,

    /// <summary>Not an org admin on an org-scope session — 403.</summary>
    Forbidden,

    /// <summary>Missing or foreign-org person — the bare 404.</summary>
    NotFound,

    /// <summary>409 with an error code (<c>last-org-admin</c>, <c>cannot-disable-self</c>, <c>person-has-no-password</c>).</summary>
    Conflict,
}

/// <summary>The result of an <see cref="OrgPeopleService"/> call.</summary>
public sealed class OrgPeopleResult
{
    private OrgPeopleResult(OrgPeopleOutcome outcome, OrgPeoplePageDto? page, OrgPersonDto? person, string? error)
    {
        Outcome = outcome;
        Page = page;
        Person = person;
        Error = error;
    }

    /// <summary>Which outcome occurred.</summary>
    public OrgPeopleOutcome Outcome { get; }

    /// <summary>The directory page (list).</summary>
    public OrgPeoplePageDto? Page { get; }

    /// <summary>The person (get / update).</summary>
    public OrgPersonDto? Person { get; }

    /// <summary>The error code (400 / 409).</summary>
    public string? Error { get; }

    /// <summary>A page.</summary>
    /// <param name="page">The page.</param>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Ok(OrgPeoplePageDto page) => new(OrgPeopleOutcome.Ok, page, null, null);

    /// <summary>A person.</summary>
    /// <param name="person">The person.</param>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Ok(OrgPersonDto person) => new(OrgPeopleOutcome.Ok, null, person, null);

    /// <summary>A 400.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Invalid(string error) => new(OrgPeopleOutcome.Invalid, null, null, error);

    /// <summary>A 401.</summary>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Unauthenticated() => new(OrgPeopleOutcome.Unauthenticated, null, null, null);

    /// <summary>A 403.</summary>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Forbidden() => new(OrgPeopleOutcome.Forbidden, null, null, null);

    /// <summary>The bare 404.</summary>
    /// <returns>The result.</returns>
    public static OrgPeopleResult NotFound() => new(OrgPeopleOutcome.NotFound, null, null, null);

    /// <summary>A 409.</summary>
    /// <param name="error">The error code.</param>
    /// <returns>The result.</returns>
    public static OrgPeopleResult Conflict(string error) => new(OrgPeopleOutcome.Conflict, null, null, error);
}
