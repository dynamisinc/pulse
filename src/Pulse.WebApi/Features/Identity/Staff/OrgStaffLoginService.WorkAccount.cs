namespace Pulse.WebApi.Features.Identity.Staff;

using System.Linq;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.Sso;

/// <summary>Signing in with a work account, which ends in the same session as an email and password.</summary>
public sealed partial class OrgStaffLoginService
{
    /// <summary>
    /// A session from a work account ends this long after sign-in, however often it is renewed, so that somebody who leaves
    /// the customer is out within a day.
    /// </summary>
    public static readonly TimeSpan MaxWorkAccountSessionLength = TimeSpan.FromHours(12);

    private const string WorkAccountTelemetryPayload = "{\"outcome\":\"success\",\"method\":\"sso\"}";

    /// <summary>
    /// Signs in the staff member a trusted identity provider vouched for. Nobody is created: they must already be staff
    /// under this address, and what they may do is what they hold here.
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

            var refusal = staffUser is null ? "no-grant"
                : StaffSignInLockout.IsBlocked(person, now) ? "locked"
                : CurrentOf(person) is not null && !IsTheirs(person) ? "other-work-account"
                : null;
            if (refusal is not null)
            {
                AddAudit(person.OrganizationId, SignInAuditKind, RefusedOutcome, person.Id,
                    $"{{\"reason\":\"{refusal}\",\"method\":\"sso\"}}", now);
                continue;
            }

            allowed.Add((person, staffUser!));
            workAccounts.Add(new StaffWorkAccount
            {
                PersonId = person.Id,
                Issuer = identity.Issuer,
                Subject = identity.Subject,
                Email = person.Email!,
                LinkedAt = now,
            });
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
