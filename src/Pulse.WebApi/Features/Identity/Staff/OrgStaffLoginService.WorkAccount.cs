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
            .OrderBy(person => person.CreatedAt)
            .ThenBy(person => person.Id)
            .Take(MaxCandidates)
            .ToListAsync(cancellationToken);
        var ids = found.Select(person => person.Id).ToList();
        var accounts = await _dbContext.StaffWorkAccounts
            .AsNoTracking()
            .Where(account => ids.Contains(account.PersonId))
            .ToDictionaryAsync(account => account.PersonId, cancellationToken);

        var allowed = new List<(Person Person, StaffUser StaffUser)>();
        var newAccounts = new Dictionary<Guid, StaffWorkAccount>();
        foreach (var person in found)
        {
            var current = accounts.GetValueOrDefault(person.Id) is { } account && account.Email == person.Email ? account : null;
            var isTheirs = current?.Issuer == identity.Issuer && current.Subject == identity.Subject;
            var staffUser = await _dbContext.StaffUsers
                .InOrganization(person.OrganizationId)
                .FirstOrDefaultAsync(user => user.Id == person.Id, cancellationToken);

            var refusal = staffUser is null ? "no-grant"
                : StaffSignInLockout.IsBlocked(person, now) ? "locked"
                : current is not null && !isTheirs ? "other-work-account"
                : null;
            if (refusal is not null)
            {
                AddAudit(person.OrganizationId, SignInAuditKind, RefusedOutcome, person.Id,
                    $"{{\"reason\":\"{refusal}\",\"method\":\"sso\"}}", now);
                continue;
            }

            allowed.Add((person, staffUser!));
            if (current is null)
            {
                newAccounts[person.Id] = new StaffWorkAccount
                {
                    PersonId = person.Id,
                    Issuer = identity.Issuer,
                    Subject = identity.Subject,
                    Email = person.Email!,
                    LinkedAt = now,
                };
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
            case []:
                LogWorkAccountRefused(identity.Issuer, found.Count);
                return OrgStaffLoginResult.Rejected();
            case [var (person, staffUser)]:
                return await MintAsync(
                    person, staffUser, person.OrganizationId, person.PasswordHash, person.Email, now, cancellationToken,
                    preferredExerciseId: hostExerciseId,
                    newWorkAccount: newAccounts.GetValueOrDefault(person.Id),
                    signInMethod: Session.WorkAccountSignInMethod);
            default:
                return await OfferChoiceAsync(
                    allowed, remoteIp, now, cancellationToken,
                    [.. newAccounts.Values.Where(account => allowed.Any(entry => entry.Person.Id == account.PersonId))],
                    Session.WorkAccountSignInMethod);
        }
    }

    private async Task<Guid?> FindAddressOrganizationAsync(string? orgSlug, Guid? hostExerciseId, CancellationToken cancellationToken) =>
        NormalizeSlug(orgSlug) is { Length: <= Organization.MaxSlugLength } slug
            ? (await FindOrganizationAsync(slug, cancellationToken))?.Id
            : await FindHostOrganizationAsync(hostExerciseId, cancellationToken);

    /// <summary>Stages new connections. Call it under the person-row lock, which makes a second one at the same moment wait.</summary>
    private async Task StageWorkAccountsAsync(IReadOnlyCollection<StaffWorkAccount> accounts, CancellationToken cancellationToken)
    {
        foreach (var account in accounts)
        {
            // Whatever is there was made under another address, or by the same person a moment ago.
            await _dbContext.StaffWorkAccounts
                .Where(row => row.PersonId == account.PersonId)
                .ExecuteDeleteAsync(cancellationToken);
            _dbContext.StaffWorkAccounts.Add(account);
        }
    }

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Information,
        Message = "Work account sign-in refused. Issuer {Issuer}, {Found} people found, none may sign in.")]
    private partial void LogWorkAccountRefused(string issuer, int found);
}
