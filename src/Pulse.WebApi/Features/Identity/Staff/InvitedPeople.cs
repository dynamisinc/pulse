namespace Pulse.WebApi.Features.Identity.Staff;

using System.Linq;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// The people of an organization who have been given an account but have no way to sign in yet (#1131): no Pulse password,
/// no connected work account, and no sign-in with an outside provider. Staff pages mark them "Invited", so nobody takes them
/// for ready.
/// </summary>
public static class InvitedPeople
{
    /// <summary>The start of the subject Pulse gives its own staff rows; any other subject belongs to an outside provider.</summary>
    private const string PulseSubjectPrefix = "pulse|";

    /// <summary>The ids of the organization's enabled people who cannot sign in yet.</summary>
    /// <param name="db">The database.</param>
    /// <param name="organizationId">The organization.</param>
    /// <returns>The query of person ids.</returns>
    public static IQueryable<Guid> In(PulseDbContext db, Guid organizationId)
    {
        ArgumentNullException.ThrowIfNull(db);

        var outsideSignIns = db.StaffUsers
            .InOrganization(organizationId)
            .Where(staff => !staff.ExternalSubject.StartsWith(PulseSubjectPrefix))
            .Select(staff => staff.Id);

        return db.People
            .InOrganization(organizationId)
            .Where(person => person.DeletedAt == null
                && person.DisabledAt == null
                && person.Email != null
                && (person.PasswordHash == null || person.PasswordHash == "")
                && !db.StaffWorkAccounts.Any(account => account.PersonId == person.Id && account.Email == person.Email)
                && !outsideSignIns.Contains(person.Id))
            .Select(person => person.Id);
    }
}
