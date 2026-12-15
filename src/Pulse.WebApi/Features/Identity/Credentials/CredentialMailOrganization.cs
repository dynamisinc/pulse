namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>
/// #895: reads the organization name a credential email shows. The one read for the in-org senders (the org admin's
/// invite and reset); the ops routes already hold the name.
/// </summary>
internal static class CredentialMailOrganization
{
    /// <summary>The name of <paramref name="organizationId"/>, or <c>null</c> when the row is gone.</summary>
    /// <param name="dbContext">The database context.</param>
    /// <param name="organizationId">The SERVER-resolved organization the link is issued in (the caller's tenant).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The organization name, or <c>null</c>.</returns>
    public static Task<string?> ReadNameAsync(PulseDbContext dbContext, Guid organizationId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        // org-scope-exempt(TenantRoot): a by-id lookup of the caller's OWN organization (the tenant the server resolved
        // from their session, which the link is issued in) for its name, shown in the credential email. Never an enumeration.
        return dbContext.Organizations
            .AsNoTracking()
            .Where(o => o.Id == organizationId)
            .Select(o => (string?)o.Name)
            .FirstOrDefaultAsync(cancellationToken);
    }
}
