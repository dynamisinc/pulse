namespace Pulse.WebApi.Features.Identity.Staff;

using System.Linq;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Sso;

/// <summary>Signing in with a work account, which ends in the same session as an email and password.</summary>
public sealed partial class OrgStaffLoginService
{
    /// <summary>
    /// A session from a work account ends this long after sign-in, however often it is renewed, so that somebody who leaves
    /// the customer is out within a day.
    /// </summary>
    public static readonly TimeSpan MaxWorkAccountSessionLength = TimeSpan.FromHours(12);

    private const string WaitingPayload = "{\"reason\":\"no-grant\",\"method\":\"sso\"}";

    private const string NewcomerPayload = "{\"reason\":\"no-grant\",\"method\":\"sso\",\"added\":true}";

    private const string WorkAccountTelemetryPayload = "{\"outcome\":\"success\",\"method\":\"sso\"}";

    /// <summary>
    /// Signs in the staff member a trusted identity provider vouched for. What they may do is what they hold here. Somebody who
    /// holds nothing yet gets no session: they are listed among their organization's people, waiting for an administrator.
    /// </summary>
    /// <remarks>
    /// The address finds a person only the first time. From then on the provider's permanent id does, and nobody else gets in
    /// under that address, because addresses are given to new people. A connection counts only while the person still has the
    /// address it was made with.
    /// </remarks>
    /// <param name="identity">Who the provider says they are.</param>
    /// <param name="orgSlug">The organization of the address they opened, or <c>null</c>.</param>
    /// <param name="remoteIp">The caller's IP, for an organization choice.</param>
    /// <param name="hostExerciseId">The exercise of the site they opened, preferred when they are staff there.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>A session, an organization choice, or a refusal.</returns>
    public async Task<OrgStaffLoginResult> LoginWithWorkAccountAsync(
        SsoIdentity identity,
        string? orgSlug,
        string? remoteIp,
        Guid? hostExerciseId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(identity);

        var now = DateTimeOffset.UtcNow;
        var email = PulsePasswordIdentityProvider.NormalizeEmail(identity.Email);

        // org-scope-exempt(ResolutionRoot): finding which organizations this person belongs to, as the email-first sign-in
        // does. The identity provider has already proved who they are, and the read is capped.
        var found = await _dbContext.People
            .Where(person => person.Email != null && (person.Email == email
                || _dbContext.StaffWorkAccounts.Any(account => account.PersonId == person.Id
                    && account.Issuer == identity.Issuer && account.Subject == identity.Subject && account.Email == person.Email)))
            // Whoever they are connected to first, so that the cap can never hide it.
            .OrderByDescending(person => _dbContext.StaffWorkAccounts.Any(account => account.PersonId == person.Id
                && account.Issuer == identity.Issuer && account.Subject == identity.Subject && account.Email == person.Email))
            .ThenBy(person => person.CreatedAt)
            .ThenBy(person => person.Id)
            .Take(MaxCandidates)
            .ToListAsync(cancellationToken);
        var ids = found.Select(person => person.Id).ToList();
        var accounts = await _dbContext.StaffWorkAccounts
            .AsNoTracking()
            .Where(account => ids.Contains(account.PersonId))
            .ToDictionaryAsync(account => account.PersonId, cancellationToken);

        var allowed = new List<(Person Person, StaffUser StaffUser)>();
        var workAccounts = new List<StaffWorkAccount>();
        var waiting = new List<Person>();
        StaffWorkAccount? CurrentOf(Person person) =>
            accounts.GetValueOrDefault(person.Id) is { } account && account.Email == person.Email ? account : null;
        bool IsTheirs(Person person) => CurrentOf(person) is { } account && IsSame(account, identity.Issuer, identity.Subject);

        // Where they are already connected to somebody, the address does not make them anybody else as well.
        var connectedIn = found.Where(IsTheirs).Select(person => person.OrganizationId).ToHashSet();
        foreach (var person in found.Where(person => IsTheirs(person) || !connectedIn.Contains(person.OrganizationId)))
        {
            var staffUser = await _dbContext.StaffUsers
                .InOrganization(person.OrganizationId)
                .FirstOrDefaultAsync(user => user.Id == person.Id, cancellationToken);

            var refusal = StaffSignInLockout.IsBlocked(person, now) ? "locked"
                : CurrentOf(person) is not null && !IsTheirs(person) ? "other-work-account"
                : null;
            if (refusal is not null)
            {
                AddAudit(person.OrganizationId, SignInAuditKind, RefusedOutcome, person.Id,
                    $"{{\"reason\":\"{refusal}\",\"method\":\"sso\"}}", now);
                continue;
            }

            workAccounts.Add(AccountOf(person, identity, now));
            if (staffUser is null)
            {
                waiting.Add(person);
            }
            else
            {
                allowed.Add((person, staffUser));
            }
        }

        await _dbContext.SaveChangesAsync(cancellationToken);

        // The organization of the address wins, where the person belongs to it. An address they do not belong to is no reason
        // to refuse somebody who has proved who they are.
        if (await FindAddressOrganizationAsync(orgSlug, hostExerciseId, cancellationToken) is { } organizationId
            && allowed.Any(entry => entry.Person.OrganizationId == organizationId))
        {
            allowed.RemoveAll(entry => entry.Person.OrganizationId != organizationId);
        }

        switch (allowed)
        {
            case [] when waiting.Count > 0:
                return await ConnectWaitingAsync(waiting, workAccounts, now, cancellationToken);
            case [] when found.Count == 0 && await AddWaitingAsync(identity, email, orgSlug, hostExerciseId, now, cancellationToken):
                return OrgStaffLoginResult.Waiting();
            case []:
                LogWorkAccountRefused(identity.Issuer, found.Count);
                return OrgStaffLoginResult.Rejected();
            case [var (person, staffUser)]:
                return await MintAsync(
                    person, staffUser, person.OrganizationId, person.PasswordHash, person.Email, now, cancellationToken,
                    preferredExerciseId: hostExerciseId,
                    workAccount: workAccounts.Single(account => account.PersonId == person.Id),
                    signInMethod: Session.WorkAccountSignInMethod);
            default:
                return await OfferChoiceAsync(
                    allowed, remoteIp, now, cancellationToken,
                    [.. workAccounts.Where(account => allowed.Any(entry => entry.Person.Id == account.PersonId))],
                    Session.WorkAccountSignInMethod);
        }
    }

    private static StaffWorkAccount AccountOf(Person person, SsoIdentity identity, DateTimeOffset now) => new()
    {
        PersonId = person.Id,
        Issuer = identity.Issuer,
        Subject = identity.Subject,
        Email = person.Email!,
        LinkedAt = now,
    };

    /// <summary>Connects people who are in the directory but hold no role, so that an administrator sees that they came.</summary>
    private async Task<OrgStaffLoginResult> ConnectWaitingAsync(
        List<Person> waiting, List<StaffWorkAccount> workAccounts, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var isWaiting = false;
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);
        foreach (var personId in PersonSessionLock.InLockOrder([.. waiting.Select(person => person.Id)]))
        {
            var person = waiting.Single(row => row.Id == personId);
            var workAccount = workAccounts.Single(row => row.PersonId == personId);
            if (await PersonSessionLock.TryLockForMintAsync(
                    _dbContext, person.Id, person.OrganizationId, person.PasswordHash, person.Email, requireOrgAdmin: false, cancellationToken)
                && !await HasOtherWorkAccountAsync(workAccount, cancellationToken))
            {
                await StageWorkAccountAsync(workAccount, cancellationToken);
                AddAudit(person.OrganizationId, SignInAuditKind, RefusedOutcome, person.Id, WaitingPayload, now);
                isWaiting = true;
            }
        }

        await _dbContext.SaveChangesAsync(cancellationToken);
        await transaction.CommitAsync(cancellationToken);
        return isWaiting ? OrgStaffLoginResult.Waiting() : OrgStaffLoginResult.Rejected();
    }

    /// <summary>
    /// Lists somebody new among the people of their own organization, without any role. That is one with an administrator in
    /// the same email domain, which the settings list for this customer only. Where there are several, the address must say
    /// which.
    /// </summary>
    /// <returns>Whether they are waiting now.</returns>
    private async Task<bool> AddWaitingAsync(
        SsoIdentity identity, string email, string? orgSlug, Guid? hostExerciseId, DateTimeOffset now, CancellationToken cancellationToken)
    {
        if (email.Length > Person.MaxEmailLength)
        {
            return false;
        }

        var domain = email[email.LastIndexOf('@')..];

        // org-scope-exempt(ResolutionRoot): finding the organization of somebody who is in none yet. Only ids are read, and
        // nothing about them is told to the caller.
        var organizations = await _dbContext.People
            .AsNoTracking()
            .Where(person => person.OrgRole == Person.OrgAdminRole && person.DisabledAt == null && person.DeletedAt == null
                && person.Email != null && person.Email.EndsWith(domain))
            .Select(person => person.OrganizationId)
            .Distinct()
            .ToListAsync(cancellationToken);
        if (await FindAddressOrganizationAsync(orgSlug, hostExerciseId, cancellationToken) is { } address)
        {
            organizations.RemoveAll(id => id != address);
        }

        if (organizations is not [var organizationId])
        {
            return false;
        }

        // An administrator deleted them. They come back by invitation, not by themselves.
        var wasDeleted = await _dbContext.People
            .InOrganization(organizationId)
            .AnyAsync(person => person.DeletedAt != null && _dbContext.StaffWorkAccounts.Any(account => account.PersonId == person.Id
                && account.Issuer == identity.Issuer && account.Subject == identity.Subject), cancellationToken);
        if (wasDeleted)
        {
            return false;
        }

        var name = identity.DisplayName.Trim();
        var newcomer = new Person
        {
            Id = Guid.NewGuid(),
            OrganizationId = organizationId,
            Email = email,
            DisplayName = Person.BoundDisplayName(name.Length > 0 ? name : email),
            CreatedAt = now,
        };
        _dbContext.People.Add(newcomer);
        _dbContext.StaffWorkAccounts.Add(AccountOf(newcomer, identity, now));
        AddAudit(organizationId, SignInAuditKind, RefusedOutcome, newcomer.Id, NewcomerPayload, now);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException exception) when (exception.InnerException is SqlException { Number: 2601 or 2627 })
        {
            // Another tab, or an invitation, was first. They are listed either way.
            _dbContext.ChangeTracker.Clear();
        }

        return true;
    }

    private async Task<Guid?> FindAddressOrganizationAsync(string? orgSlug, Guid? hostExerciseId, CancellationToken cancellationToken) =>
        NormalizeSlug(orgSlug) is { Length: <= Organization.MaxSlugLength } slug
            ? (await FindOrganizationAsync(slug, cancellationToken))?.Id
            : await FindHostOrganizationAsync(hostExerciseId, cancellationToken);

    private static bool IsSame(StaffWorkAccount account, string issuer, string subject) =>
        account.Issuer == issuer && account.Subject == subject;

    /// <summary>
    /// Whether the person was connected to a different work account in the meantime. Call it under the person-row lock, so that
    /// of two accounts that arrive at the same moment only the first is connected.
    /// </summary>
    private async Task<bool> HasOtherWorkAccountAsync(StaffWorkAccount account, CancellationToken cancellationToken) =>
        await _dbContext.StaffWorkAccounts.AsNoTracking()
            .SingleOrDefaultAsync(row => row.PersonId == account.PersonId && row.Email == account.Email, cancellationToken) is { } current
        && !IsSame(current, account.Issuer, account.Subject);

    /// <summary>Connects the work account, unless it is already. Call it under the same lock, after the check above.</summary>
    private async Task StageWorkAccountAsync(StaffWorkAccount account, CancellationToken cancellationToken)
    {
        var current = await _dbContext.StaffWorkAccounts.AsNoTracking()
            .SingleOrDefaultAsync(row => row.PersonId == account.PersonId, cancellationToken);
        if (current is not null && current.Email == account.Email)
        {
            return;
        }

        // What is there was made under another address.
        await _dbContext.StaffWorkAccounts
            .Where(row => row.PersonId == account.PersonId)
            .ExecuteDeleteAsync(cancellationToken);
        _dbContext.StaffWorkAccounts.Add(account);
    }

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Information,
        Message = "Work account sign-in refused. Issuer {Issuer}, {Found} people found, none may sign in.")]
    private partial void LogWorkAccountRefused(string issuer, int found);
}
