namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Credentials;

/// <summary>
/// #895: the four credential-email templates. Each names the organization only (never an exercise, #376), carries the
/// link in both parts, the expiry and the support address, and encodes every value; the password-reset template names
/// no product (it may reach a participant), and a forgot-password mail lists one labelled link per account.
/// </summary>
public sealed class CredentialEmailComposerTests
{
    private const string Recipient = "avery.admin@lantern.example";
    private const string Link = "https://pulse-uat.cobrasoftware.com/staff/invite#token=AbCdEfGhIjKlMnOpQrSt_-";
    private const string Support = "pulse-support@cobrasoftware.com";
    private const string Org = "Lantern County OEM";

    [Theory]
    [InlineData(CredentialMailTemplate.StaffInvite, "You're invited to Lantern County OEM on Pulse", "7 days")]
    [InlineData(CredentialMailTemplate.FirstAdminInvite, "Set up Lantern County OEM on Pulse", "7 days")]
    [InlineData(CredentialMailTemplate.AdminReset, "Reset your Pulse password for Lantern County OEM", "60 minutes")]
    [InlineData(CredentialMailTemplate.PasswordReset, "Reset your password", "60 minutes")]
    public void EachTemplate_NamesTheOrganization_CarriesTheLinkExpiryAndSupport_InBothParts(
        CredentialMailTemplate template, string subject, string expiry)
    {
        var message = CredentialEmailComposer.Compose(Mail(template, Org), Support);

        message.RecipientAddress.Should().Be(Recipient);
        message.Subject.Should().Be(subject);
        foreach (var part in new[] { message.PlainTextBody, message.HtmlBody })
        {
            part.Should().Contain(Link).And.Contain(Org).And.Contain(Support).And.Contain(expiry);
        }

        message.HtmlBody.Should().Contain($"href=\"mailto:{Support}\"");
        message.HtmlBody.Should().NotContain("<img").And.NotContain("<script").And.NotContain("<style");
    }

    [Theory]
    [InlineData(CredentialMailTemplate.StaffInvite, "You're invited to Pulse")]
    [InlineData(CredentialMailTemplate.FirstAdminInvite, "Set up your organization on Pulse")]
    [InlineData(CredentialMailTemplate.AdminReset, "Reset your Pulse password")]
    [InlineData(CredentialMailTemplate.PasswordReset, "Reset your password")]
    public void WithNoOrganizationName_TheTemplateReadsWithoutOne(CredentialMailTemplate template, string subject)
    {
        var message = CredentialEmailComposer.Compose(Mail(template, organization: "  \r\n "), Support);

        message.Subject.Should().Be(subject);
        message.PlainTextBody.Should().Contain(Link);
    }

    [Fact]
    public void AParticipantWorldReset_NamesNoProduct_AndDropsTheSupportFooter_SoItKeepsTheFiction()
    {
        var mail = new CredentialMail
        {
            Purpose = CredentialTokenPurposes.Reset,
            Template = CredentialMailTemplate.PasswordReset,
            ParticipantWorld = true,
            RecipientAddress = Recipient,
            Link = "https://coastal-surge.example/reset#token=AbCdEfGhIjKlMnOpQrSt_-",
        };

        var message = CredentialEmailComposer.Compose(mail, Support);

        foreach (var part in new[] { message.Subject, message.PlainTextBody, message.HtmlBody })
        {
            part.Should().NotContainEquivalentOf("pulse").And.NotContain(Support);
        }
    }

    [Fact]
    public void AStaffPasswordReset_KeepsTheSupportFooter()
    {
        var message = CredentialEmailComposer.Compose(Mail(CredentialMailTemplate.PasswordReset, Org), Support);

        message.PlainTextBody.Should().Contain(Support);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("ftp://pulse-uat.cobrasoftware.com/x")]
    [InlineData("/staff/invite#token=relative")]
    public void ALinkThatIsNotAnAbsoluteWebUrl_IsNeverRendered(string link)
    {
        var mail = new CredentialMail { Purpose = CredentialTokenPurposes.Invite, RecipientAddress = Recipient, Link = link };

        CredentialEmailComposer.LinksOf(mail).Should().BeEmpty();
        var act = () => CredentialEmailComposer.Compose(mail, Support);
        act.Should().Throw<ArgumentException>();
    }

    [Fact]
    public void AMultiLinkMailWhoseLinksAreAllUnusable_HasNoLinks_EvenIfLinkIsSet()
    {
        var mail = new CredentialMail
        {
            Purpose = CredentialTokenPurposes.Reset,
            RecipientAddress = Recipient,
            Link = Link,
            Links = [new CredentialMailLink("Org", "\r\n"), new CredentialMailLink("Other", "javascript:x")],
        };

        CredentialEmailComposer.LinksOf(mail).Should().BeEmpty("the labelled list is what the mail would render");
    }

    [Fact]
    public void WithoutASupportAddress_TheLineIsOmitted()
    {
        var message = CredentialEmailComposer.Compose(Mail(CredentialMailTemplate.StaffInvite, Org), supportAddress: " ");

        message.PlainTextBody.Should().NotContain("Questions?");
        message.HtmlBody.Should().NotContain("mailto:");
    }

    [Fact]
    public void TheOrganizationName_IsOneCleanLine_InTheSubject_AndEncodedInTheHtml()
    {
        var message = CredentialEmailComposer.Compose(
            Mail(CredentialMailTemplate.StaffInvite, "<b>Evil</b>\r\nBcc: x@y.example‮"),
            Support);

        message.Subject.Should().NotContain("\r").And.NotContain("\n").And.NotContain("‮");
        message.Subject.Should().Be("You're invited to <b>Evil</b> Bcc: x@y.example on Pulse");
        message.HtmlBody.Should().NotContain("<b>Evil</b>").And.Contain("&lt;b&gt;Evil&lt;/b&gt;");
    }

    [Fact]
    public void ALongOrganizationName_IsBoundedInTheSubject()
    {
        var message = CredentialEmailComposer.Compose(Mail(CredentialMailTemplate.StaffInvite, new string('a', 500)), Support);

        message.Subject.Length.Should().BeLessThanOrEqualTo(CredentialEmailComposer.MaxOrganizationNameLength + 40);
    }

    [Fact]
    public void AMultiLinkForgotPasswordMail_ListsEachLabelledLink_InBothParts()
    {
        const string Second = "https://pulse-uat.cobrasoftware.com/staff/reset#token=SecondTokenSecondToken";
        var mail = new CredentialMail
        {
            Purpose = CredentialTokenPurposes.Reset,
            Template = CredentialMailTemplate.PasswordReset,
            RecipientAddress = Recipient,
            Link = Link,
            Links = [new CredentialMailLink("Lantern County OEM", Link), new CredentialMailLink("Harbor <City>", Second)],
        };

        var message = CredentialEmailComposer.Compose(mail, Support);

        message.PlainTextBody.Should().Contain("Lantern County OEM:\n" + Link).And.Contain("Harbor <City>:\n" + Second);
        message.HtmlBody.Should().Contain("Harbor &lt;City&gt;").And.Contain(Second).And.Contain(Link);
        message.PlainTextBody.Should().Contain("more than one account").And.Contain("Each link works once");
    }

    [Theory]
    [InlineData(CredentialTokenPurposes.Invite, CredentialMailTemplate.StaffInvite)]
    [InlineData(CredentialTokenPurposes.Reset, CredentialMailTemplate.PasswordReset)]
    public void AMailWithNoTemplate_TakesTheOneItsPurposeImplies(string purpose, CredentialMailTemplate expected)
    {
        var mail = new CredentialMail { Purpose = purpose, RecipientAddress = Recipient, Link = Link };

        CredentialEmailComposer.TemplateOf(mail).Should().Be(expected);
    }

    [Theory]
    [InlineData(7 * 24 * 60, "7 days")]
    [InlineData(24 * 60, "1 day")]
    [InlineData(60, "60 minutes")]
    [InlineData(15, "15 minutes")]
    [InlineData(1, "1 minute")]
    [InlineData(3 * 60, "3 hours")]
    public void Describe_WritesALifetimeAsWords(int minutes, string expected) =>
        CredentialEmailComposer.Describe(TimeSpan.FromMinutes(minutes)).Should().Be(expected);

    [Fact]
    public void TheMail_WithholdsItsContents_FromToString()
    {
        var mail = Mail(CredentialMailTemplate.StaffInvite, Org);

        mail.ToString().Should().NotContain(Link).And.NotContain(Recipient).And.NotContain(Org);
        new CredentialMailLink(Org, Link).ToString().Should().NotContain(Link).And.NotContain(Org);
    }

    private static CredentialMail Mail(CredentialMailTemplate template, string? organization) => new()
    {
        Purpose = template is CredentialMailTemplate.StaffInvite or CredentialMailTemplate.FirstAdminInvite
            ? CredentialTokenPurposes.Invite
            : CredentialTokenPurposes.Reset,
        Template = template,
        OrganizationName = organization,
        RecipientAddress = Recipient,
        Link = Link,
    };
}
