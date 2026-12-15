namespace Pulse.WebApi.Features.Identity.Staff;

using System.Text.Json.Serialization;

/// <summary>
/// The <c>GET /api/staff/org-scope</c> response (identity-auth-roles/27): the caller's LIVE org-admin flag, read from
/// their person row on every request (never from the session). The frozen session shape is deliberately unchanged;
/// the staff console reads this to offer "Back to organization" from inside an exercise. Staff-world only (XC-002).
/// </summary>
public sealed class StaffOrgScopeDto
{
    /// <summary>Whether the caller holds the org-admin grant in their own organization and is not disabled.</summary>
    [JsonPropertyName("isOrgAdmin")]
    public required bool IsOrgAdmin { get; init; }
}

/// <summary>The <c>POST /api/staff/org-scope</c> 403 body: a machine-readable error code (<c>not-org-admin</c>).</summary>
public sealed class StaffOrgScopeErrorDto
{
    /// <summary>The error code.</summary>
    [JsonPropertyName("error")]
    public required string Error { get; init; }
}
