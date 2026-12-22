namespace Pulse.WebApi.Features.Identity.Sessions;

using System.Data.SqlTypes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The person-row lock that serializes a staff session MINT against every change that SWEEPS a person's sessions
/// (#839). Both sides take an exclusive row lock on the person's <c>People</c> row, in their own transaction, BEFORE
/// they read anything the other side writes: the mint before it reads the person's grants and inserts its session, the
/// change before its sweep reads the person's sessions. Whichever side locks first wins outright, and the other waits:
/// <list type="bullet">
///   <item><description>the change first — the mint's conditional lock then re-reads the COMMITTED person: a changed
///   password, a disable or a lost org-admin grant matches nothing and the mint is refused; a lost enrollment is not
///   found by the grant read that follows the lock;</description></item>
///   <item><description>the mint first — its session is committed before the change gets the lock, so the change's
///   sweep sees it and revokes it.</description></item>
/// </list>
/// So no session can be minted from a person state that a concurrent change is replacing and still escape that change's
/// sweep. <see cref="SessionHolderQueries"/> stays as the defence in depth behind it.
/// </summary>
/// <remarks>
/// <para>
/// <b>Lock order and deadlocks — the real guarantees.</b> Person rows are always locked BEFORE the person's sessions.
/// Where one path locks more than one SPECIFIC person row, it locks them one statement each, in the single global
/// order <see cref="InLockOrder"/> defines (SQL Server's <c>uniqueidentifier</c> order) — never two rows in one
/// statement, whose acquisition order would depend on the query plan:
/// <list type="bullet">
///   <item><description>a MINT (sign-in) or an exercise SWITCH locks exactly ONE person row, then inserts or re-binds
///   its session. Holding one row and waiting on nothing a change holds while waiting for it, it can never be part of a
///   person-row deadlock cycle;</description></item>
///   <item><description>a RETURN TO ORG SCOPE (identity-auth-roles/27, <c>POST /api/staff/org-scope</c>,
///   <c>StaffAssignmentService.ReturnToOrgScopeAsync</c>) locks exactly ONE person row — the caller, through its
///   conditional <see cref="LockIfAuthorizedAsync"/> with the org-admin grant required — then re-binds its own session to
///   org scope. Like a switch, it holds one row only;</description></item>
///   <item><description>an enrollment change locks the caller and the target (in that global order), then the
///   exercise's enrollment rows, then sessions; a credential change locks the issuer and the person (global order),
///   then its token, then sessions;</description></item>
///   <item><description>an org-directory change that reduces the admin count first locks ALL the organization's
///   enabled admin rows in one statement (the last-admin count), and only then the caller and the target (global
///   order). That multi-row statement is the one place the order is the plan's, so it CAN form a cycle with another
///   change path;</description></item>
///   <item><description>an org-admin invite (#862, <c>OrgInviteService</c>: by email and by id) locks the caller (its
///   conditional <see cref="LockIfAuthorizedAsync"/>) and the target in the global order, then its invite tokens (no
///   session sweep). A peer-admin target is refused by a plain read before any lock, and a deadlock is retried once
///   (then <c>409 invite-conflict</c>);</description></item>
///   <item><description>the ops first-admin re-issue (#847, <c>OpsOrganizationService</c>): ONE person row (the named
///   admin, locked by email) → its invite tokens. Like the mint, it holds one person row only.</description></item>
/// </list>
/// Change-versus-change cycles are therefore possible. Every change path recovers: SQL Server rolls the victim back
/// whole, the service retries it ONCE from the top, and a second deadlock is a clean 409 (<c>concurrent-change</c>) —
/// or, for a credential change, the uniform invalid-token — never a 500.
/// </para>
/// <para>
/// <b>Tenant-bounded.</b> Every statement carries <c>InOrganization</c>: a person id from another organization matches
/// nothing. The lock is a no-op <c>SET PasswordHash = PasswordHash</c>; it changes no data.
/// </para>
/// </remarks>
public static class PersonSessionLock
{
    /// <summary>
    /// Sorts person ids into the ONE global lock order (SQL Server's <c>uniqueidentifier</c> comparison, so the order is
    /// the database's own), dropping duplicates. A path that locks several specific person rows locks them in this
    /// order, one statement each.
    /// </summary>
    /// <param name="ids">The person ids (duplicates allowed).</param>
    /// <returns>The distinct ids in lock order.</returns>
    public static IReadOnlyList<Guid> InLockOrder(params Guid[] ids)
    {
        ArgumentNullException.ThrowIfNull(ids);
        return ids.Distinct().OrderBy(id => new SqlGuid(id)).ToList();
    }

    /// <summary>
    /// Locks <paramref name="personId"/>'s row ONLY while it is enabled and, when <paramref name="requireOrgAdmin"/>, an
    /// org admin — the caller-authority re-check of a change path, under the lock. Inside the caller's transaction.
    /// </summary>
    /// <param name="dbContext">The unit of work (with its transaction open).</param>
    /// <param name="personId">The person.</param>
    /// <param name="organizationId">Their (server-resolved) organization.</param>
    /// <param name="requireOrgAdmin">Whether the org-admin grant is required too.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns><c>true</c> when the row matched (and is now locked).</returns>
    public static async Task<bool> LockIfAuthorizedAsync(
        PulseDbContext dbContext,
        Guid personId,
        Guid organizationId,
        bool requireOrgAdmin,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        return await dbContext.People
            .InOrganization(organizationId)
            .Where(p => p.Id == personId && p.DisabledAt == null && (!requireOrgAdmin || p.OrgRole == Person.OrgAdminRole))
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.PasswordHash, p => p.PasswordHash), cancellationToken) == 1;
    }

    /// <summary>
    /// The CHANGE side: takes the exclusive row lock on <paramref name="personId"/>'s row (held to the caller's commit).
    /// Call it inside the change's transaction before the sweep reads the person's sessions.
    /// </summary>
    /// <param name="dbContext">The change's unit of work (with its transaction open).</param>
    /// <param name="personId">The person whose sessions the change sweeps.</param>
    /// <param name="organizationId">The person's (server-resolved) organization.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>How many rows were locked (0 when no such person exists in the organization).</returns>
    public static Task<int> LockAsync(
        PulseDbContext dbContext,
        Guid personId,
        Guid organizationId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        return dbContext.People
            .InOrganization(organizationId)
            .Where(p => p.Id == personId)
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.PasswordHash, p => p.PasswordHash), cancellationToken);
    }

    /// <summary>
    /// The MINT side: locks <paramref name="personId"/>'s row ONLY while it still holds what the sign-in verified — the
    /// same password hash (a null hash for a sign-in that verified no Pulse password), the same email when the sign-in
    /// identified the person by email (#884: an email change keeps the password, so the hash alone would let a sign-in
    /// that verified the OLD address mint after the change's sweep), not disabled, and, for an org-scope session, the
    /// org-admin grant. Call it inside the mint's transaction before the grant read and the session insert.
    /// </summary>
    /// <param name="dbContext">The sign-in's unit of work (with its transaction open).</param>
    /// <param name="personId">The person signing in.</param>
    /// <param name="organizationId">The organization the sign-in is for.</param>
    /// <param name="verifiedPasswordHash">The hash the password was verified against; <c>null</c> when none was.</param>
    /// <param name="verifiedEmail">
    /// The (normalized) email the sign-in identified the person by, or <c>null</c> when it identified them some other way
    /// (an IdP subject, the staff allowlist, a consumed org choice): then the email is not compared.
    /// </param>
    /// <param name="requireOrgAdmin">Whether the session is org scope (needs the org-admin grant).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>
    /// <c>true</c> to mint (the row is locked, or there is no person row with this id in ANY organization — a legacy
    /// staff facet with nothing a change could sweep); <c>false</c> when the person changed since the sign-in read it, or
    /// the id names a person of another organization (the uniform refusal).
    /// </returns>
    public static async Task<bool> TryLockForMintAsync(
        PulseDbContext dbContext,
        Guid personId,
        Guid organizationId,
        string? verifiedPasswordHash,
        string? verifiedEmail,
        bool requireOrgAdmin,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        var noVerifiedHash = verifiedPasswordHash is null;
        var noVerifiedEmail = verifiedEmail is null;
        var locked = await dbContext.People
            .InOrganization(organizationId)
            .Where(p => p.Id == personId
                && p.DisabledAt == null
                && (p.PasswordHash == verifiedPasswordHash || (noVerifiedHash && p.PasswordHash == string.Empty))
                && (noVerifiedEmail || p.Email == verifiedEmail)
                && (!requireOrgAdmin || p.OrgRole == Person.OrgAdminRole))
            .ExecuteUpdateAsync(set => set.SetProperty(p => p.PasswordHash, p => p.PasswordHash), cancellationToken);

        if (locked == 1)
        {
            return true;
        }

        if (requireOrgAdmin)
        {
            // An org-scope session always has a person, so there is no legacy exception to make.
            return false;
        }

        // A person row exists in the organization but no longer matches what was verified: refused.
        if (await dbContext.People.InOrganization(organizationId).AnyAsync(p => p.Id == personId, cancellationToken))
        {
            return false;
        }

        // org-scope-exempt(TenantChecked): an existence probe (no row returned) for this id in ANOTHER organization;
        // the explicit OrganizationId comparison is the point, and a match only ever REFUSES the mint.
        var inAnotherOrganization = await dbContext.People
            .AnyAsync(p => p.Id == personId && p.OrganizationId != organizationId, cancellationToken);

        // Legacy staff (S-001): a staff facet with NO person row anywhere has nothing a change could sweep, so there is
        // nothing to serialize with and the mint proceeds unlocked. A person row in another organization is refused.
        return !inAnotherOrganization;
    }
}
