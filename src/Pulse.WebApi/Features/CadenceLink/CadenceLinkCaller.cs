namespace Pulse.WebApi.Features.CadenceLink;

using Microsoft.AspNetCore.Http;
using Pulse.WebApi.Features.Identity.Staff;

/// <summary>
/// The person a request made with a Cadence key acts as. Only <see cref="CadenceLinkMiddleware"/> writes it, and only on
/// the integration routes, so a key can never reach the rest of the staff API.
/// </summary>
internal static class CadenceLinkCaller
{
    private static readonly object ItemKey = new();

    /// <summary>Records the person the key acts as.</summary>
    /// <param name="context">The request.</param>
    /// <param name="linkId">The key's row.</param>
    /// <param name="staffUserId">The controller who made the key.</param>
    public static void SetCadenceLinkCaller(this HttpContext context, Guid linkId, Guid staffUserId) =>
        context.Items[ItemKey] = new CurrentStaffSession { SessionId = linkId, StaffUserId = staffUserId };

    /// <summary>The person the key acts as, or <c>null</c> when the request was not made with a valid key.</summary>
    /// <param name="context">The request.</param>
    /// <returns>The caller, or <c>null</c>.</returns>
    public static CurrentStaffSession? GetCadenceLinkCaller(this HttpContext context) =>
        context.Items.TryGetValue(ItemKey, out var caller) ? caller as CurrentStaffSession : null;
}
