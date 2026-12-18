namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Collections.Generic;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Azure.Core;
using Azure.Core.Pipeline;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Tests.Features.Identity.LinkEmail;

/// <summary>
/// #895: <see cref="AcsPulseMailer"/> through the participant mailer's ACS transport against a fake HTTP endpoint (no
/// network), and <see cref="PulseMailerRegistration"/>'s configured / not-configured switch. Proves the staff email goes
/// out keyless through the SAME transport, carries the template's subject, the organization name, the link and the
/// support address, maps the provider's answer to an outcome, and never logs the recipient, the link or the token.
/// </summary>
public sealed class AcsPulseMailerTests
{
    private const string Recipient = "avery.admin@lantern.example";
    private const string Token = "AbCdEfGhIjKlMnOpQrSt_-";
    private const string Link = "https://pulse-uat.cobrasoftware.com/staff/invite#token=" + Token;
    private const string Support = "pulse-support@cobrasoftware.com";

    [Fact]
    public async Task A202_IsSent_OnceThroughTheAcsTransport_WithTheTemplateOrganizationLinkAndSupport()
    {
        var handler = new FakeAcsEmailHandler(HttpStatusCode.Accepted);
        var logs = new LinkEmailCapturingLoggerProvider();
        var mailer = new AcsPulseMailer(Transport(handler, logs), Support, Logger<AcsPulseMailer>(logs));

        var outcome = await mailer.SendCredentialLinkAsync(Mail(), CancellationToken.None);

        outcome.Should().Be(LinkMailSendOutcome.Sent);
        mailer.IsConfigured.Should().BeTrue();
        var request = handler.Requests.Should().ContainSingle("one attempt, no automatic resend").Subject;
        request.Authorization.Should().Be("Bearer fixed-token", "keyless: the managed identity's bearer token");
        request.HasHmacSignature.Should().BeFalse();

        using var body = JsonDocument.Parse(request.Body);
        var root = body.RootElement;
        root.GetProperty("senderAddress").GetString().Should().Be(LinkEmailTestWorld.Sender);
        root.GetProperty("recipients").GetProperty("to")[0].GetProperty("address").GetString().Should().Be(Recipient);
        var content = root.GetProperty("content");
        content.GetProperty("subject").GetString().Should().Be("Set up Lantern County OEM on Pulse");
        content.GetProperty("plainText").GetString().Should().Contain(Link).And.Contain(Support);
        content.GetProperty("html").GetString().Should().Contain(Link).And.Contain(Support);
        logs.All.Should().NotContain("Credential email not sent", "a successful send logs no failure line");
        AssertNoSecret(logs.All);
    }

    [Theory]
    [InlineData(HttpStatusCode.TooManyRequests, LinkMailSendOutcome.RateLimited)]
    [InlineData(HttpStatusCode.BadRequest, LinkMailSendOutcome.Failed)]
    [InlineData(HttpStatusCode.ServiceUnavailable, LinkMailSendOutcome.TimedOut)]
    public async Task AProviderRefusal_IsTheTransportsOutcome_LoggedWithTemplateAndOutcomeOnly(
        HttpStatusCode status, LinkMailSendOutcome expected)
    {
        var logs = new LinkEmailCapturingLoggerProvider();
        var mailer = new AcsPulseMailer(Transport(new FakeAcsEmailHandler(status), logs), Support, Logger<AcsPulseMailer>(logs));

        var outcome = await mailer.SendCredentialLinkAsync(Mail(), CancellationToken.None);

        outcome.Should().Be(expected);
        logs.All.Should().Contain("FirstAdminInvite").And.Contain(expected.ToString());
        AssertNoSecret(logs.All);
    }

    [Theory]
    [InlineData("not an address")]
    [InlineData("Avery <avery.admin@lantern.example>")]
    [InlineData("avery.admin@lantern.example\r\nBcc: x@y.example")]
    public async Task AnUndeliverableRecipient_SendsNothing_AndFails(string recipient)
    {
        var handler = new FakeAcsEmailHandler(HttpStatusCode.Accepted);
        var logs = new LinkEmailCapturingLoggerProvider();
        var mailer = new AcsPulseMailer(Transport(handler, logs), Support, Logger<AcsPulseMailer>(logs));

        var outcome = await mailer.SendCredentialLinkAsync(
            new CredentialMail { Purpose = CredentialTokenPurposes.Invite, RecipientAddress = recipient, Link = Link },
            CancellationToken.None);

        outcome.Should().Be(LinkMailSendOutcome.Failed);
        handler.Requests.Should().BeEmpty();
        logs.All.Should().NotContain(Link).And.NotContain(Token);
    }

    [Fact]
    public async Task AMailWithNoUsableLink_SendsNothing_AndFails()
    {
        var handler = new FakeAcsEmailHandler(HttpStatusCode.Accepted);
        var mailer = new AcsPulseMailer(
            Transport(handler, new LinkEmailCapturingLoggerProvider()), Support, NullLogger<AcsPulseMailer>.Instance);

        var outcome = await mailer.SendCredentialLinkAsync(
            new CredentialMail
            {
                Purpose = CredentialTokenPurposes.Reset,
                RecipientAddress = Recipient,
                Link = Link,
                Links = [new CredentialMailLink("Org", "javascript:x")],
            },
            CancellationToken.None);

        outcome.Should().Be(LinkMailSendOutcome.Failed);
        handler.Requests.Should().BeEmpty();
    }

    [Fact]
    public async Task AnUnusableSupportAddress_IsOmitted_NotSent()
    {
        var handler = new FakeAcsEmailHandler(HttpStatusCode.Accepted);
        var mailer = new AcsPulseMailer(
            Transport(handler, new LinkEmailCapturingLoggerProvider()), "Support <x@y.example>", NullLogger<AcsPulseMailer>.Instance);

        await mailer.SendCredentialLinkAsync(Mail(), CancellationToken.None);

        mailer.SupportAddress.Should().BeNull();
        handler.Requests.Should().ContainSingle().Which.Body.Should().NotContain("mailto:").And.NotContain("x@y.example");
    }

    [Fact]
    public void AnUnconfiguredTransport_IsRefused()
    {
        var act = () => new AcsPulseMailer(new NullParticipantLinkMailer(), Support, NullLogger<AcsPulseMailer>.Instance);

        act.Should().Throw<ArgumentException>();
    }

    [Theory]
    [InlineData(null, null)]
    [InlineData("", LinkEmailTestWorld.Sender)]
    [InlineData(LinkEmailTestWorld.AcsEndpoint, null)]
    [InlineData(LinkEmailTestWorld.AcsEndpoint, "")]
    [InlineData("http://not-https.example", LinkEmailTestWorld.Sender)]
    public void WithoutUsableEmailSettings_TheRegisteredMailerIsTheNoOp(string? endpoint, string? sender)
    {
        using var provider = Provider(endpoint, sender, sharedTransport: null);

        var mailer = provider.GetRequiredService<IPulseMailer>();

        mailer.Should().BeOfType<NullPulseMailer>();
        mailer.IsConfigured.Should().BeFalse();
    }

    [Fact]
    public void WithUsableEmailSettings_TheRegisteredMailerIsAcs_WithTheSupportAddress()
    {
        using var provider = Provider(LinkEmailTestWorld.AcsEndpoint, LinkEmailTestWorld.Sender, sharedTransport: null);

        var mailer = provider.GetRequiredService<IPulseMailer>();

        mailer.Should().BeOfType<AcsPulseMailer>().Which.SupportAddress.Should().Be(Support);
        mailer.IsConfigured.Should().BeTrue();
    }

    [Fact]
    public async Task WithUsableEmailSettings_TheStaffMailerSharesTheHostsParticipantTransport()
    {
        var shared = new RecordingTransport();
        using var provider = Provider(LinkEmailTestWorld.AcsEndpoint, LinkEmailTestWorld.Sender, shared);

        var outcome = await provider.GetRequiredService<IPulseMailer>().SendCredentialLinkAsync(Mail(), CancellationToken.None);

        outcome.Should().Be(LinkMailSendOutcome.Sent);
        shared.Sent.Should().ContainSingle().Which.RecipientAddress.Should().Be(Recipient);
    }

    [Fact]
    public void EverySlice_RegistersTheSameMailer_SoOrderDoesNotMatter()
    {
        var services = new ServiceCollection();
        services.AddPulseMailer();
        services.AddPulseMailer();

        services.Should().ContainSingle(d => d.ServiceType == typeof(IPulseMailer));
    }

    private static ServiceProvider Provider(string? endpoint, string? sender, IParticipantLinkMailer? sharedTransport)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [LinkEmailSettings.EndpointKey] = endpoint,
            [LinkEmailSettings.SenderAddressKey] = sender,
            [PulseMailerRegistration.SupportAddressKey] = Support,
        }).Build();

        var services = new ServiceCollection();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddLogging();
        services.AddSingleton<IHostEnvironment>(new TestEnvironment());
        services.AddSingleton(new LinkEmailClientSettings(new FixedTokenCredential()));
        if (sharedTransport is not null)
        {
            services.AddSingleton(sharedTransport);
        }

        services.AddPulseMailer();
        return services.BuildServiceProvider();
    }

    private static AcsParticipantLinkMailer Transport(FakeAcsEmailHandler handler, LinkEmailCapturingLoggerProvider logs)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [LinkEmailSettings.EndpointKey] = LinkEmailTestWorld.AcsEndpoint,
            [LinkEmailSettings.SenderAddressKey] = LinkEmailTestWorld.Sender,
        }).Build();
        var options = AcsParticipantLinkMailer.CreateClientOptions();
        options.Transport = new HttpClientTransport(new HttpClient(handler));
        return new AcsParticipantLinkMailer(
            LinkEmailSettings.TryRead(configuration, out _)!,
            new LinkEmailClientSettings(new FixedTokenCredential(), options),
            Logger<AcsParticipantLinkMailer>(logs));
    }

    private static ILogger<T> Logger<T>(LinkEmailCapturingLoggerProvider logs) =>
        LoggerFactory.Create(builder => builder.AddProvider(logs)).CreateLogger<T>();

    private static CredentialMail Mail() => new()
    {
        Purpose = CredentialTokenPurposes.Invite,
        Template = CredentialMailTemplate.FirstAdminInvite,
        OrganizationName = "Lantern County OEM",
        RecipientAddress = Recipient,
        Link = Link,
    };

    private static void AssertNoSecret(string logs) =>
        logs.Should().NotContain(Recipient).And.NotContain(Link).And.NotContain(Token).And.NotContain("fixed-token");

    private sealed class FixedTokenCredential : TokenCredential
    {
        public override AccessToken GetToken(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            new("fixed-token", DateTimeOffset.UtcNow.AddHours(1));

        public override ValueTask<AccessToken> GetTokenAsync(TokenRequestContext requestContext, CancellationToken cancellationToken) =>
            ValueTask.FromResult(GetToken(requestContext, cancellationToken));
    }

    private sealed class RecordingTransport : IParticipantLinkMailer
    {
        public List<LinkEmailMessage> Sent { get; } = [];

        public bool IsConfigured => true;

        public Task<LinkMailSendOutcome> SendAsync(LinkEmailMessage message, CancellationToken cancellationToken)
        {
            Sent.Add(message);
            return Task.FromResult(LinkMailSendOutcome.Sent);
        }
    }

    private sealed class TestEnvironment : IHostEnvironment
    {
        public string EnvironmentName { get; set; } = "Testing";

        public string ApplicationName { get; set; } = "Pulse.WebApi.Tests";

        public string ContentRootPath { get; set; } = AppContext.BaseDirectory;

        public Microsoft.Extensions.FileProviders.IFileProvider ContentRootFileProvider { get; set; } =
            new Microsoft.Extensions.FileProviders.NullFileProvider();
    }
}
