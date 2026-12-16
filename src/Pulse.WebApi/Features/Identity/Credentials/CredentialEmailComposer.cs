namespace Pulse.WebApi.Features.Identity.Credentials;

using System.Globalization;
using System.Text;
using System.Text.Encodings.Web;
using Pulse.WebApi.Features.Identity.LinkEmail;

/// <summary>
/// #895: composes Pulse's credential emails (staff invite, first-admin invite, admin reset, password reset) into the
/// shared <see cref="LinkEmailMessage"/> the ACS transport sends. Deliberately minimal, like
/// <see cref="LinkEmailComposer"/>, because the link in it is a bearer credential: a greeting, one line saying who sent it
/// and why, one instruction, the link (or the labelled links of a forgot-password email), when it expires, and the
/// support address.
/// </summary>
/// <remarks>
/// <para>
/// <b>Names the organization only (#376).</b> The one name an email can show is <see cref="CredentialMail.OrganizationName"/>
/// (and, for a multi-link mail, each link's label: an organization name or a sign-in name). There is no exercise-name
/// input at all, so an internal exercise name cannot reach a recipient through this composer.
/// </para>
/// <para>
/// <b>Content security (NFR-004).</b> Every value is reduced to one clean line (<see cref="LinkEmailComposer.ToSingleLine"/>)
/// and, in the HTML part, encoded with <see cref="HtmlEncoder.Default"/> (text and attributes). No image, style sheet,
/// script, form or remote content: nothing a mail client would fetch. The subject carries only the organization name,
/// which is staff- or operator-set and server-side, cleaned and bounded.
/// </para>
/// <para>
/// <b>Wording by world.</b> The invite and admin-reset templates are staff-only and say "Pulse". The
/// <see cref="CredentialMailTemplate.PasswordReset"/> template names no product; with
/// <see cref="CredentialMail.ParticipantWorld"/> it also drops the support footer (its address names Pulse), so a
/// participant-world reset keeps the fiction.
/// </para>
/// </remarks>
public static class CredentialEmailComposer
{
    /// <summary>The longest organization name kept (the <c>Organizations.Name</c> column bound).</summary>
    public const int MaxOrganizationNameLength = 200;

    /// <summary>The longest label kept beside a link of a multi-link mail.</summary>
    public const int MaxLinkLabelLength = 200;

    /// <summary>The do-not-share line of a single-link mail.</summary>
    public const string DoNotShare = "It is for you alone: do not share or forward it.";

    /// <summary>The template a mail renders with: its own, or the one its <see cref="CredentialMail.Purpose"/> implies.</summary>
    /// <param name="mail">The mail.</param>
    /// <returns>The template.</returns>
    public static CredentialMailTemplate TemplateOf(CredentialMail mail)
    {
        ArgumentNullException.ThrowIfNull(mail);
        return mail.Template ?? (string.Equals(mail.Purpose, Data.Entities.CredentialTokenPurposes.Invite, StringComparison.Ordinal)
            ? CredentialMailTemplate.StaffInvite
            : CredentialMailTemplate.PasswordReset);
    }

    /// <summary>Builds the message for <paramref name="mail"/>.</summary>
    /// <param name="mail">The credential mail (its recipient already checked as deliverable by the caller).</param>
    /// <param name="supportAddress">The support address (<c>Email:SupportAddress</c>), or <c>null</c> to omit the line.</param>
    /// <returns>The composed message.</returns>
    public static LinkEmailMessage Compose(CredentialMail mail, string? supportAddress)
    {
        ArgumentNullException.ThrowIfNull(mail);
        ArgumentException.ThrowIfNullOrEmpty(mail.RecipientAddress);
        ArgumentException.ThrowIfNullOrEmpty(mail.Link);

        var organization = Bounded(LinkEmailComposer.ToSingleLine(mail.OrganizationName ?? string.Empty), MaxOrganizationNameLength);
        var links = LinksOf(mail);
        if (links.Count == 0)
        {
            throw new ArgumentException("The mail has no usable link.", nameof(mail));
        }

        // The support footer is staff-world: its address names Pulse, so a participant-world mail never carries it.
        var support = mail.ParticipantWorld || string.IsNullOrWhiteSpace(supportAddress) ? null : supportAddress.Trim();
        var text = Texts(TemplateOf(mail), organization, links.Count > 1);

        return new LinkEmailMessage
        {
            RecipientAddress = mail.RecipientAddress,
            Subject = text.Subject,
            HtmlBody = Html(text, links, support),
            PlainTextBody = PlainText(text, links, support),
        };
    }

    /// <summary>A lifetime as words: whole days, else whole hours above 60 minutes, else minutes.</summary>
    /// <param name="lifetime">The lifetime.</param>
    /// <returns>E.g. <c>7 days</c> or <c>60 minutes</c>.</returns>
    public static string Describe(TimeSpan lifetime)
    {
        static string Unit(double value, string singular) =>
            value.ToString("0", CultureInfo.InvariantCulture) + " " + singular + (value == 1 ? string.Empty : "s");

        if (lifetime.TotalDays >= 1 && lifetime.TotalDays == Math.Floor(lifetime.TotalDays))
        {
            return Unit(lifetime.TotalDays, "day");
        }

        if (lifetime.TotalMinutes > 60 && lifetime.TotalHours == Math.Floor(lifetime.TotalHours))
        {
            return Unit(lifetime.TotalHours, "hour");
        }

        return Unit(Math.Ceiling(lifetime.TotalMinutes), "minute");
    }

    /// <summary>
    /// The links to render: the labelled list when there is one, else the single link with no label. Only absolute
    /// <c>http(s)</c> URLs survive (every link is server-built, so this is defence in depth: no other scheme can reach an
    /// <c>href</c>). Empty when nothing usable is left: the mailer then sends nothing.
    /// </summary>
    /// <param name="mail">The mail.</param>
    /// <returns>The usable links, in order.</returns>
    public static IReadOnlyList<(string Label, string Url)> LinksOf(CredentialMail mail)
    {
        ArgumentNullException.ThrowIfNull(mail);
        var candidates = mail.Links is { Count: > 0 } labelled
            ? labelled.Select(l => (Label: l.Label ?? string.Empty, Url: l.Link ?? string.Empty))
            : [(Label: string.Empty, Url: mail.Link ?? string.Empty)];

        return candidates
            .Select(l => (Label: Bounded(LinkEmailComposer.ToSingleLine(l.Label), MaxLinkLabelLength), Url: LinkEmailComposer.ToSingleLine(l.Url)))
            .Where(l => IsWebUrl(l.Url))
            .ToList();
    }

    private static bool IsWebUrl(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && (uri.Scheme == Uri.UriSchemeHttps || uri.Scheme == Uri.UriSchemeHttp);

    private static TemplateText Texts(CredentialMailTemplate template, string organization, bool several)
    {
        var hasOrg = organization.Length > 0;
        var invite = Describe(CredentialTokenService.InviteLifetime);
        var reset = Describe(CredentialTokenService.ResetLifetime);
        const string Ignore = "If you were not expecting this, you can ignore this email.";

        return template switch
        {
            CredentialMailTemplate.StaffInvite => new TemplateText(
                hasOrg ? $"You're invited to {organization} on Pulse" : "You're invited to Pulse",
                hasOrg
                    ? $"{organization} has invited you to Pulse, the exercise media platform."
                    : "You have been invited to Pulse, the exercise media platform.",
                $"Open this link to set your password and sign in. {DoNotShare}",
                $"The link works once and expires in {invite}. {Ignore}"),

            CredentialMailTemplate.FirstAdminInvite => new TemplateText(
                hasOrg ? $"Set up {organization} on Pulse" : "Set up your organization on Pulse",
                hasOrg
                    ? $"A Pulse organization has been created for {organization}, and you are its first administrator."
                    : "A Pulse organization has been created, and you are its first administrator.",
                $"Open this link to set your password and sign in. {DoNotShare}",
                $"The link works once and expires in {invite}. {Ignore}"),

            CredentialMailTemplate.AdminReset => new TemplateText(
                hasOrg ? $"Reset your Pulse password for {organization}" : "Reset your Pulse password",
                hasOrg
                    ? $"An administrator of {organization} has sent you a link to set a new Pulse password."
                    : "An administrator has sent you a link to set a new Pulse password.",
                $"Open this link to choose a new password. {DoNotShare}",
                $"The link works once and expires in {reset}. If you were not expecting this, contact your organization's administrator."),

            _ => new TemplateText(
                "Reset your password",
                hasOrg && !several
                    ? $"We received a request to reset your password for {organization}."
                    : "We received a request to reset your password.",
                several
                    ? "This email address has more than one account. Open the link for the account you want to reset. Each link is for you alone: do not share or forward it."
                    : $"Open this link to choose a new password. {DoNotShare}",
                (several ? "Each link works once" : "The link works once")
                    + $" and expires in {reset}. If you did not ask for this, you can ignore this email: your password has not changed."),
        };
    }

    private static string Html(TemplateText text, IReadOnlyList<(string Label, string Url)> links, string? support)
    {
        var encoder = HtmlEncoder.Default;
        var body = new StringBuilder();
        body.Append("<!DOCTYPE html>\n<html lang=\"en\">\n<head><meta charset=\"utf-8\"><title>")
            .Append(encoder.Encode(text.Subject))
            .Append("</title></head>\n<body>\n<p>Hello,</p>\n")
            .Append("<p>").Append(encoder.Encode(text.Lead)).Append("</p>\n")
            .Append("<p>").Append(encoder.Encode(text.Action)).Append("</p>\n");

        foreach (var (label, url) in links)
        {
            var encodedUrl = encoder.Encode(url);
            body.Append("<p>");
            if (label.Length > 0)
            {
                body.Append("<strong>").Append(encoder.Encode(label)).Append("</strong><br>");
            }

            body.Append("<a href=\"").Append(encodedUrl).Append("\">").Append(encodedUrl).Append("</a></p>\n");
        }

        body.Append("<p>").Append(encoder.Encode(text.Expiry)).Append("</p>\n");
        if (support is not null)
        {
            var encodedSupport = encoder.Encode(support);
            body.Append("<p>Questions? Contact <a href=\"mailto:").Append(encodedSupport).Append("\">")
                .Append(encodedSupport).Append("</a>.</p>\n");
        }

        body.Append("</body>\n</html>");
        return body.ToString();
    }

    private static string PlainText(TemplateText text, IReadOnlyList<(string Label, string Url)> links, string? support)
    {
        var lines = new List<string> { "Hello,", string.Empty, text.Lead, string.Empty, text.Action, string.Empty };
        foreach (var (label, url) in links)
        {
            if (label.Length > 0)
            {
                lines.Add(label + ":");
            }

            lines.Add(url);
            lines.Add(string.Empty);
        }

        lines.Add(text.Expiry);
        if (support is not null)
        {
            lines.Add(string.Empty);
            lines.Add($"Questions? Contact {support}.");
        }

        return string.Join("\n", lines);
    }

    /// <summary><paramref name="value"/> cut to at most <paramref name="max"/> characters, never splitting a surrogate pair.</summary>
    private static string Bounded(string value, int max)
    {
        if (value.Length <= max)
        {
            return value;
        }

        var length = char.IsHighSurrogate(value[max - 1]) ? max - 1 : max;
        return value[..length].TrimEnd();
    }

    // A record STRUCT, not a record class: a record class gets a public compiler-generated <Clone>$ returning a type with a
    // Subject, which the #376 email-template inventory (ParticipantFacingNameLeakTests) would count as a second template.
    private readonly record struct TemplateText(string Subject, string Lead, string Action, string Expiry);
}
