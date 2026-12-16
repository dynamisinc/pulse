namespace Pulse.WebApi.Features.Identity.Credentials;

using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.Identity.LinkEmail;

/// <summary>
/// #895: the <see cref="IPulseMailer"/> of a host with usable <c>Email:*</c> settings. It renders the credential email
/// with <see cref="CredentialEmailComposer"/> and hands it to the participant link mailer's ACS transport
/// (<see cref="AcsParticipantLinkMailer"/>), so staff and participant mail share ONE keyless <c>EmailClient</c>, ONE set
/// of client options (no automatic retry, bounded send, no content logging) and ONE outcome classification.
/// </summary>
/// <remarks>
/// <para>
/// <b>Configured by the same rule.</b> <see cref="PulseMailerRegistration.AddPulseMailer"/> registers this only when
/// <see cref="LinkEmailSettings.TryRead"/> succeeds (an absolute <c>https</c> <c>Email:Endpoint</c> and a deliverable
/// <c>Email:SenderAddress</c>), the rule the participant mailer uses; otherwise <see cref="NullPulseMailer"/>.
/// </para>
/// <para>
/// <b>Logs (NFR-009).</b> Never the recipient, the link, the token, the subject or the body: a line carries the
/// template and the outcome only. The transport logs its own failure as an operation and a status.
/// </para>
/// </remarks>
public sealed partial class AcsPulseMailer : IPulseMailer
{
    private readonly IParticipantLinkMailer _transport;
    private readonly string? _supportAddress;
    private readonly ILogger<AcsPulseMailer> _logger;

    /// <summary>Creates the mailer. Performs no I/O.</summary>
    /// <param name="transport">The configured ACS transport (the participant link mailer).</param>
    /// <param name="supportAddress">The support address for the email footer, or <c>null</c> to omit it.</param>
    /// <param name="logger">The logger (template + outcome only).</param>
    public AcsPulseMailer(IParticipantLinkMailer transport, string? supportAddress, ILogger<AcsPulseMailer> logger)
    {
        ArgumentNullException.ThrowIfNull(transport);
        ArgumentNullException.ThrowIfNull(logger);
        if (!transport.IsConfigured)
        {
            throw new ArgumentException("The ACS staff mailer needs a configured transport.", nameof(transport));
        }

        _transport = transport;
        _supportAddress = LinkEmailAddresses.IsDeliverable(supportAddress?.Trim()) ? supportAddress!.Trim() : null;
        _logger = logger;
    }

    /// <inheritdoc />
    public bool IsConfigured => true;

    /// <summary>The support address the footer shows, or <c>null</c> when <c>Email:SupportAddress</c> is unset or unusable.</summary>
    public string? SupportAddress => _supportAddress;

    /// <inheritdoc />
    public async Task<LinkMailSendOutcome> SendCredentialLinkAsync(CredentialMail mail, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(mail);
        var template = CredentialEmailComposer.TemplateOf(mail);

        // The same address rule as the participant mailer: a single bare mailbox, so nothing can fold into a header.
        var recipient = mail.RecipientAddress?.Trim();
        if (!LinkEmailAddresses.IsDeliverable(recipient))
        {
            LogNotSent(template, "undeliverable");
            return LinkMailSendOutcome.Failed;
        }

        if (CredentialEmailComposer.LinksOf(mail).Count == 0)
        {
            LogNotSent(template, "no-link");
            return LinkMailSendOutcome.Failed;
        }

        var message = CredentialEmailComposer.Compose(
            new CredentialMail
            {
                Purpose = mail.Purpose,
                Template = template,
                OrganizationName = mail.OrganizationName,
                ParticipantWorld = mail.ParticipantWorld,
                RecipientAddress = recipient!,
                Link = mail.Link,
                Links = mail.Links,
            },
            _supportAddress);

        var outcome = await _transport.SendAsync(message, cancellationToken).ConfigureAwait(false);
        if (outcome != LinkMailSendOutcome.Sent)
        {
            LogNotSent(template, outcome.ToString());
        }

        return outcome;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Credential email not sent (template {Template}, outcome {Outcome}).")]
    private partial void LogNotSent(CredentialMailTemplate template, string outcome);
}
