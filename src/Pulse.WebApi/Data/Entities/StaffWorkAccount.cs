namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The work account a staff member signs in with, so that the identity provider's permanent id decides who they are and not
/// an email address, which can pass to somebody else.
/// </summary>
/// <remarks>
/// <b>Deliberately unscoped, like <see cref="LoginChoice"/>:</b> it is read by issuer and subject before any organization is
/// known. One work account may belong to a person in several organizations.
/// </remarks>
public sealed class StaffWorkAccount
{
    /// <summary>The schema bound of <see cref="Issuer"/> and of <see cref="Subject"/>.</summary>
    public const int MaxIdLength = 255;

    /// <summary>The staff member. The key, so each has at most one.</summary>
    public Guid PersonId { get; set; }

    /// <summary>The identity provider, and in Microsoft Entra the customer's tenant.</summary>
    public required string Issuer { get; set; }

    /// <summary>The person's permanent id there.</summary>
    public required string Subject { get; set; }

    /// <summary>The person's (normalized) email in Pulse when they were connected. The connection counts only while it is still theirs.</summary>
    public required string Email { get; set; }

    /// <summary>When they were connected (UTC).</summary>
    public DateTimeOffset LinkedAt { get; set; }
}
