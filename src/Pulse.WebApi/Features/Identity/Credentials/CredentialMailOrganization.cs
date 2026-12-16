namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;

/// <summary>
/// #895: reads the organization name a credential email shows. The one read for the in-org senders (the org admin's
/// invite and reset); the ops routes already hold the name.
/// </summary>
internal static class CredentialMailOrganization
{
    /// <summary>
    /// The name of <paramref name="organizationId"/>, or <c>null</c> when the row is gone or the read fails: the name is
    /// cosmetic, so a failed lookup must never stop the email (the template then names no organization).
    /// </summary>
    /// <param name="dbContext">The database context.</param>
    /// <param name="organizationId">The SERVER-resolved organization the link is issued in (the caller's tenant).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The organization name, or <c>null</c>.</returns>
    public static async Task<string?> ReadNameAsync(PulseDbContext dbContext, Guid organizationId, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(dbContext);

        try
        {
            // org-scope-exempt(TenantRoot): a by-id lookup of the caller's OWN organization (the tenant the server resolved
            // from their session, which the link is issued in) for its name, shown in the credential email. Never an enumeration.
            return await dbContext.Organizations
                .AsNoTracking()
                .Where(o => o.Id == organizationId)
                .Select(o => (string?)o.Name)
                .FirstOrDefaultAsync(cancellationToken);
        }
#pragma warning disable CA1031 // Cosmetic read: any failure other than cancellation degrades to "no organization name".
        catch (Exception exception) when (exception is not OperationCanceledException)
#pragma warning restore CA1031
        {
            return null;
        }
    }
}
