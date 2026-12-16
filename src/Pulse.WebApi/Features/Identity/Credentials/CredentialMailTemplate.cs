namespace Pulse.WebApi.Features.Identity.Credentials;

/// <summary>
/// #895: the email template a <see cref="CredentialMail"/> is rendered with (<see cref="CredentialEmailComposer"/>).
/// One per purpose a person meets (ADMIN-IDENTITY-MODEL §3.3: "one template per purpose").
/// </summary>
public enum CredentialMailTemplate
{
    /// <summary>An org admin invited a staff member (Invite person, the directory's Invite / Send invite row actions).</summary>
    StaffInvite,

    /// <summary>The Dynamis operator provisioned a new organization and invites its first admin (ops routes, #847).</summary>
    FirstAdminInvite,

    /// <summary>An org admin issued a password-reset link for a staff member (the directory's Reset password action).</summary>
    AdminReset,

    /// <summary>
    /// The person asked to reset their own password (forgot password, #576). Neutral wording with no product name; a
    /// participant-world reset also sets <see cref="CredentialMail.ParticipantWorld"/> so the support footer is dropped.
    /// Also the template of a <c>reset</c> mail that names none.
    /// </summary>
    PasswordReset,
}
