namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Identity.LinkEmail;

/// <summary>
/// Sends Pulse's credential emails (ADMIN-IDENTITY-MODEL §3.3: one template per purpose — invite, reset). The seam the
/// credential services call; the design generalizes the easy-login <see cref="IParticipantLinkMailer"/> into this, and
/// it deliberately reuses that seam's <see cref="LinkMailSendOutcome"/> vocabulary so the two converge on ONE
/// provider contract when the ACS path is generalized (§3.3 "Email goes through the existing ACS path").
/// </summary>
/// <remarks>
/// <para>
/// <b>Configured per host (#895).</b> With usable <c>Email:Endpoint</c> and <c>Email:SenderAddress</c> the registered
/// mailer is <see cref="AcsPulseMailer"/> (Azure Communication Services, keyless, sharing the participant link mailer's
/// client); otherwise it is <see cref="NullPulseMailer"/>: <see cref="IsConfigured"/> is <c>false</c> and nothing is
/// sent. Every caller must therefore work without email — with no mailer the admin reset and the invites return their
/// link once in the response (the copy-link flow); with one, CR-001 sends them by email only. See
/// <see cref="PulseMailerRegistration.AddPulseMailer"/>.
/// </para>
/// <para>
/// <b>Never logs a recipient, a link or a token</b> (NFR-009): a <see cref="CredentialMail"/> carries a bearer
/// credential, so its <see cref="CredentialMail.ToString"/> withholds everything.
/// </para>
/// </remarks>
public interface IPulseMailer
{
    /// <summary>Whether this host can send at all.</summary>
    bool IsConfigured { get; }

    /// <summary>Sends one credential email to its one recipient. Never throws for a provider failure.</summary>
    /// <param name="mail">The credential email.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Whether the provider accepted it (<see cref="LinkMailSendOutcome.Failed"/> when not configured).</returns>
    Task<LinkMailSendOutcome> SendCredentialLinkAsync(CredentialMail mail, CancellationToken cancellationToken);
}

/// <summary>
/// One credential email: the purpose (which template), the one recipient and the link. Carries a bearer credential, so
/// <see cref="ToString"/> withholds everything and a message that reaches a log by accident leaks nothing.
/// </summary>
public sealed class CredentialMail
{
    /// <summary>The purpose — <c>invite</c> or <c>reset</c> (<see cref="Data.Entities.CredentialTokenPurposes"/>).</summary>
    public required string Purpose { get; init; }

    /// <summary>
    /// #895: which email template renders this mail, or <c>null</c> to derive it from <see cref="Purpose"/>
    /// (<c>invite</c> → <see cref="CredentialMailTemplate.StaffInvite"/>, <c>reset</c> →
    /// <see cref="CredentialMailTemplate.PasswordReset"/>, the neutral wording that suits both worlds).
    /// </summary>
    public CredentialMailTemplate? Template { get; init; }

    /// <summary>
    /// #895: the name of the organization the link is for, shown in the email; <c>null</c> when the caller has none (the
    /// email then names no organization). Only ever the ORGANIZATION name: never an exercise name (#376).
    /// </summary>
    public string? OrganizationName { get; init; }

    /// <summary>
    /// #895: <c>true</c> for a participant-world mail (a participant's own password reset). The email then carries nothing
    /// from the staff world: no product name and no support footer (whose address names Pulse), so it keeps the fiction.
    /// </summary>
    public bool ParticipantWorld { get; init; }

    /// <summary>The one recipient address.</summary>
    public required string RecipientAddress { get; init; }

    /// <summary>The single-use link (its token is in the URL fragment). With several <see cref="Links"/>, the first one.</summary>
    public required string Link { get; init; }

    /// <summary>
    /// identity-auth-roles/21 (forgot password): every labelled link this ONE email carries, in order, or <c>null</c> for a
    /// single-link email (then <see cref="Link"/> is the only one). A person whose email has a Pulse password in several
    /// organizations gets one email listing one link per organization, each labelled with that organization's name; a
    /// participant whose email is on several accounts of one exercise gets one link per account, labelled with its sign-in
    /// name. A sender renders each label beside its link; when this is set, <see cref="Link"/> equals its first entry.
    /// </summary>
    public IReadOnlyList<CredentialMailLink>? Links { get; init; }

    /// <inheritdoc />
    public override string ToString() => "CredentialMail (contents withheld: it carries a single-use credential link)";
}

/// <summary>
/// One labelled link of a multi-link <see cref="CredentialMail"/>. Carries a bearer credential, so <see cref="ToString"/>
/// withholds both members.
/// </summary>
/// <param name="Label">What the link is for: an organization name (staff) or a sign-in name (participant).</param>
/// <param name="Link">The single-use link (its token is in the URL fragment). Never log it.</param>
public sealed record CredentialMailLink(string Label, string Link)
{
    /// <inheritdoc />
    public override string ToString() => "CredentialMailLink (contents withheld: it carries a single-use credential link)";
}

/// <summary>
/// The default <see cref="IPulseMailer"/> of a host with no email: sends nothing, reports
/// <see cref="LinkMailSendOutcome.Failed"/>, and logs ONE line carrying only the purpose — never the recipient, the
/// link or the token.
/// </summary>
public sealed partial class NullPulseMailer : IPulseMailer
{
    private readonly ILogger<NullPulseMailer> _logger;

    /// <summary>Creates the no-op mailer.</summary>
    /// <param name="logger">The structured log (purpose only).</param>
    public NullPulseMailer(ILogger<NullPulseMailer> logger)
    {
        ArgumentNullException.ThrowIfNull(logger);
        _logger = logger;
    }

    /// <inheritdoc />
    public bool IsConfigured => false;

    /// <inheritdoc />
    public Task<LinkMailSendOutcome> SendCredentialLinkAsync(CredentialMail mail, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(mail);
        LogNotSent(mail.Purpose);
        return Task.FromResult(LinkMailSendOutcome.Failed);
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Credential email not sent: email is not configured on this host (purpose {Purpose}).")]
    private partial void LogNotSent(string purpose);
}
