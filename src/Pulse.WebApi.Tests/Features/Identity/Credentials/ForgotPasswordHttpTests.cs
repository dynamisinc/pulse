namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// identity-auth-roles/21 (#576, Tier-2; decisions 6 and 9) — the two forgot-password routes through the REAL
/// <c>Program</c> pipeline against real SQL: <c>POST /api/auth/password/forgot</c> (staff) and
/// <c>POST /api/auth/participant/password/forgot</c> (exercise host). Covers AC "Forgot" (same 202 shape for a known and an
/// unknown email, one email with one link per org, per-email limit), AC "Participant forgot" (exercise host, Password
/// method, an email on the roster; otherwise nothing), decision 6 (no mailer, no token), tokens stored as hashes only and
/// never logged, and isolation (an email on another exercise's roster is invisible on this host).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ForgotPasswordHttpTests
{
    private static readonly Uri ForgotUri = new(CredentialEndpoints.ForgotRoute, UriKind.Relative);
    private static readonly Uri ParticipantForgotUri = new(CredentialEndpoints.ParticipantForgotRoute, UriKind.Relative);

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _staff;
    private readonly ParticipantCredentialTestWorld _participants;

    public ForgotPasswordHttpTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _staff = new CredentialTestWorld(fixture);
        _participants = new ParticipantCredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task StaffForgot_AKnownAndAnUnknownEmail_GetTheIdenticalAnswer_AndOnlyTheKnownOneIsMailed()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (_, known) = await _staff.SeedPersonAsync(org);
        var unknown = $"nobody.{Guid.NewGuid():N}@example.com";
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = factory.CreateClient();

        using var knownResponse = await client.PostAsJsonAsync(ForgotUri, new { email = known });
        using var unknownResponse = await client.PostAsJsonAsync(ForgotUri, new { email = unknown });

        foreach (var response in new[] { knownResponse, unknownResponse })
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            (await response.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        }

        knownResponse.Content.Headers.ContentType.Should().Be(unknownResponse.Content.Headers.ContentType, "no header tells them apart");
        mailer.SentTo(known).Should().ContainSingle("the known address gets one email");
        mailer.SentTo(unknown).Should().BeEmpty("nothing is sent for an address with no staff person");
    }

    [RequiresDockerFact]
    public async Task StaffForgot_Slugless_SendsOneEmail_WithOneLinkPerOrganization_SelfDelivered_Audited_AndRedeemable()
    {
        var (orgA, _) = await _staff.SeedOrganizationAsync();
        var (orgB, _) = await _staff.SeedOrganizationAsync();
        var (personA, email) = await _staff.SeedPersonAsync(orgA);
        var personB = await SeedPersonWithEmailAsync(orgB, email);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = factory.CreateClient();

        using var response = await client.PostAsJsonAsync(ForgotUri, new { email = email.ToUpperInvariant() });

        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        var mail = mailer.SentTo(email).Should().ContainSingle("ONE email, however many organizations").Which;
        mail.Purpose.Should().Be(CredentialTokenPurposes.Reset);
        mail.Links.Should().HaveCount(2, "one link per organization");
        mail.Link.Should().Be(mail.Links![0].Link);
        mail.Links.Select(l => l.Label).Should().BeEquivalentTo([$"Credential Org {orgA:N}", $"Credential Org {orgB:N}"]);
        mail.Links.Should().OnlyContain(l => l.Link.StartsWith($"{CredentialTestWorld.FrontendBaseUrl}/staff/reset#token=", StringComparison.Ordinal));

        await using (var read = _staff.ReadContext())
        {
            var tokens = await read.CredentialTokens.AsNoTracking()
                .Where(t => t.PersonId == personA || t.PersonId == personB).ToListAsync();
            tokens.Should().HaveCount(2);
            tokens.Should().OnlyContain(t => t.Purpose == CredentialTokenPurposes.Reset && t.IssuedByPersonId == null,
                "a forgot-password token is SELF-delivered (the null-issuer rule)");
            tokens.Select(t => t.TokenHash).Should().BeEquivalentTo(
                mail.Links.Select(l => SessionTokens.Hash(ParticipantCredentialTestWorld.TokenOf(l.Link))), "only the SHA-256 is stored");

            var audits = await read.OrgAuditEvents.IgnoreQueryFilters().AsNoTracking()
                .Where(a => a.Kind == StaffForgotPasswordService.ForgotRequestedKind && (a.SubjectPersonId == personA || a.SubjectPersonId == personB))
                .ToListAsync();
            audits.Select(a => a.OrganizationId).Should().BeEquivalentTo([orgA, orgB], "one audit record per matched organization");
            audits.Should().OnlyContain(a => !a.Payload.Contains("token", StringComparison.Ordinal) && !a.Payload.Contains('@'));
        }

        foreach (var link in mail.Links)
        {
            factory.Logs.Messages.Should().NotContain(m => m.Contains(ParticipantCredentialTestWorld.TokenOf(link.Link), StringComparison.Ordinal));
        }

        factory.Logs.Messages.Should().NotContain(m => m.Contains(email, StringComparison.OrdinalIgnoreCase), "the email is never logged");

        // Lifecycle: the link sets the password (the existing staff reset path, a null issuer).
        using var reset = await ParticipantCredentialTestWorld.ResetAsync(
            client, ParticipantCredentialTestWorld.TokenOf(mail.Links[0].Link), CredentialTestWorld.NewPassword);
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [RequiresDockerFact]
    public async Task StaffForgot_WithASlug_OnlyThatOrganization_AndAnUnknownSlugSendsNothing()
    {
        var (orgA, slugA) = await _staff.SeedOrganizationAsync();
        var (orgB, _) = await _staff.SeedOrganizationAsync();
        var (personA, email) = await _staff.SeedPersonAsync(orgA);
        var personB = await SeedPersonWithEmailAsync(orgB, email);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = factory.CreateClient();

        using (var unknownSlug = await client.PostAsJsonAsync(ForgotUri, new { email, orgSlug = $"no-such-{Guid.NewGuid():N}"[..30] }))
        {
            unknownSlug.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        mailer.SentTo(email).Should().BeEmpty("an unknown slug matches nobody");

        using (var withSlug = await client.PostAsJsonAsync(ForgotUri, new { email, orgSlug = slugA.ToUpperInvariant() }))
        {
            withSlug.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        mailer.SentTo(email).Should().ContainSingle().Which.Links.Should().ContainSingle("only the slug's organization");
        await using var read = _staff.ReadContext();
        (await read.CredentialTokens.AsNoTracking().CountAsync(t => t.PersonId == personA)).Should().Be(1);
        (await read.CredentialTokens.AsNoTracking().CountAsync(t => t.PersonId == personB)).Should().Be(0, "the other organization is untouched");
    }

    [RequiresDockerFact]
    public async Task StaffForgot_WithoutAMailer_IssuesNoToken_SoAnAdminCopiedLinkStaysAlive()
    {
        // Decision 6: issuing a token would void the admin's copied link, and anyone could trigger that.
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (admin, _) = await _staff.SeedPersonAsync(org, orgRole: Person.OrgAdminRole);
        var (person, email) = await _staff.SeedPersonAsync(org);
        var adminLink = await _staff.IssueAsync(CredentialTokenPurposes.Reset, person, org, issuedBy: admin);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!); // the real NullPulseMailer
        using var client = factory.CreateClient();

        using var response = await client.PostAsJsonAsync(ForgotUri, new { email });

        response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        await using var read = _staff.ReadContext();
        var tokens = await read.CredentialTokens.AsNoTracking().Where(t => t.PersonId == person).ToListAsync();
        tokens.Should().ContainSingle("no token was issued").Which.Id.Should().Be(adminLink.Token.Id);
        tokens[0].UsedAt.Should().BeNull("the admin-copied link was not voided");
        factory.Logs.Messages.Should().Contain(m => m.Contains("email is not configured on this host", StringComparison.Ordinal));
        factory.Logs.Messages.Should().NotContain(m => m.Contains(email, StringComparison.OrdinalIgnoreCase));
    }

    [RequiresDockerFact]
    public async Task ParticipantForgot_WithoutAMailer_IssuesNoToken_SoAnAdminCopiedLinkStaysAlive()
    {
        // Decision 6, participant side: a token would void the roster's copied link, and anyone could trigger that.
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (controller, _) = await _staff.SeedPersonAsync(org);
        var (exercise, host) = await _participants.SeedExerciseAsync(org);
        var account = await _participants.SeedAccountAsync(exercise);
        var adminLink = await _participants.IssueAccountResetAsync(account.Id, org, controller);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!); // the real NullPulseMailer
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        using (var response = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = account.Email }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        var tokens = await _participants.ReadTokensAsync(account.Id);
        tokens.Should().ContainSingle("no token was issued").Which.Id.Should().Be(adminLink.Token.Id);
        tokens[0].UsedAt.Should().BeNull("the admin-copied link was not voided");
        factory.Logs.Messages.Should().NotContain(m => m.Contains(account.Email!, StringComparison.OrdinalIgnoreCase));

        using var reset = await ParticipantCredentialTestWorld.ResetAsync(client, adminLink.RawToken, ParticipantCredentialTestWorld.NewPassword);
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent, "the copied link still redeems");
    }

    [RequiresDockerFact]
    public async Task StaffForgot_ThePerEmailLimit_SendsNothingPastThreeRequests_ButStillAnswers202()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (_, email) = await _staff.SeedPersonAsync(org);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = factory.CreateClient();

        for (var i = 0; i < ForgotPasswordEmailLimiter.PermitLimit + 2; i++)
        {
            using var response = await client.PostAsJsonAsync(ForgotUri, new { email });
            response.StatusCode.Should().Be(HttpStatusCode.Accepted, "request {0} is answered like every other", i + 1);
        }

        mailer.SentTo(email).Should().HaveCount(ForgotPasswordEmailLimiter.PermitLimit, "the per-email budget is 3 per 15 minutes");
    }

    [RequiresDockerFact]
    public async Task StaffForgot_ADisabledPerson_OrOneWithNoStaffFacet_IsSentNothing()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (_, disabledEmail) = await _staff.SeedPersonAsync(org, disabled: true);
        var facetless = $"facetless.{Guid.NewGuid():N}@example.com";
        await using (var seed = _staff.ReadContext())
        {
            seed.People.Add(new Person { Id = Guid.NewGuid(), OrganizationId = org, Email = facetless, DisplayName = "No Facet", CreatedAt = DateTimeOffset.UtcNow });
            await seed.SaveChangesAsync();
        }

        var mailer = new RecordingPulseMailer();
        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = factory.CreateClient();

        foreach (var email in new[] { disabledEmail, facetless })
        {
            using var response = await client.PostAsJsonAsync(ForgotUri, new { email });
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        mailer.Sent.Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task ParticipantForgot_OnTheExerciseHost_AKnownAndAnUnknownEmail_GetTheIdenticalAnswer_AndTheKnownOneGetsAnAccountLink()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _participants.SeedExerciseAsync(org);
        var account = await _participants.SeedAccountAsync(exercise);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        using var known = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = account.Email });
        using var unknown = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = $"nobody.{Guid.NewGuid():N}@example.org" });

        foreach (var response in new[] { known, unknown })
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            (await response.Content.ReadAsByteArrayAsync()).Should().BeEmpty();
        }

        var mail = mailer.Sent.Should().ContainSingle().Which;
        mail.RecipientAddress.Should().BeEquivalentTo(account.Email);
        mail.Links.Should().ContainSingle().Which.Label.Should().Be(account.Username, "labelled with the sign-in name");
        mail.Link.Should().StartWith($"{CredentialTestWorld.FrontendBaseUrl}/reset#token=", "the participant reset page, token in the fragment");

        var token = (await _participants.ReadTokensAsync(account.Id)).Should().ContainSingle().Which;
        token.IssuedByPersonId.Should().BeNull("self-delivered to the account's own email");
        token.OrganizationId.Should().Be(org);
        token.TokenHash.Should().Be(SessionTokens.Hash(ParticipantCredentialTestWorld.TokenOf(mail.Link)));

        var events = await _participants.ReadEventsAsync(exercise);
        var requested = events.Should().ContainSingle(e => e.EventType == ParticipantForgotPasswordService.ResetRequestedEventType).Which;
        requested.Channel.Should().Be("system");
        requested.Actor.Kind.Should().Be("system");
        requested.Target!.EntityId.Should().Be(account.Id.ToString());
        requested.ScenarioTime.Should().Be(new DateTimeOffset(2026, 6, 1, 9, 0, 0, TimeSpan.FromHours(-5)), "the exercise's scenario time");
        requested.Payload.Should().NotContain("@").And.NotContain("token");
        factory.Logs.Messages.Should().NotContain(m => m.Contains(ParticipantCredentialTestWorld.TokenOf(mail.Link), StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task ParticipantForgot_SendsNothing_WhenThePasswordMethodIsOff_TheHostIsUnresolved_OrTheEmailIsOnAnotherExercisesRoster()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (otherOrg, _) = await _staff.SeedOrganizationAsync();
        var (noPassword, noPasswordHost) = await _participants.SeedExerciseAsync(org, ExerciseSignInMethods.PersonalLink | ExerciseSignInMethods.DayWord);
        var (exerciseA, hostA) = await _participants.SeedExerciseAsync(org);
        var (exerciseB, _) = await _participants.SeedExerciseAsync(org);
        var (exerciseC, _) = await _participants.SeedExerciseAsync(otherOrg);
        var onNoPassword = await _participants.SeedAccountAsync(noPassword);
        var onB = await _participants.SeedAccountAsync(exerciseB);
        var onC = await _participants.SeedAccountAsync(exerciseC);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);

        using (var client = ParticipantCredentialTestWorld.HostClient(factory, noPasswordHost))
        using (var response = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = onNoPassword.Email }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted, "an exercise that does not allow passwords");
        }

        using (var client = ParticipantCredentialTestWorld.HostClient(factory, $"unknown-{Guid.NewGuid():N}.example.com"))
        using (var response = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = onB.Email }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted, "an unresolved host");
        }

        using (var client = ParticipantCredentialTestWorld.HostClient(factory, hostA))
        {
            foreach (var foreign in new[] { onB, onC })
            {
                using var response = await client.PostAsJsonAsync(ParticipantForgotUri, new { email = foreign.Email });
                response.StatusCode.Should().Be(HttpStatusCode.Accepted, "another exercise's / another customer's email on exercise A's host");
            }
        }

        mailer.Sent.Should().BeEmpty("nothing qualified");
        foreach (var account in new[] { onNoPassword, onB, onC })
        {
            (await _participants.ReadTokensAsync(account.Id)).Should().BeEmpty();
        }

        (await _participants.ReadEventsAsync(exerciseA)).Should().NotContain(e => e.EventType == ParticipantForgotPasswordService.ResetRequestedEventType);
    }

    private async Task<Guid> SeedPersonWithEmailAsync(Guid organizationId, string email)
    {
        var id = Guid.NewGuid();
        var staffUser = Pulse.WebApi.Tests.Helpers.StaffTenantSeed.StaffUserFor(id, organizationId);
        var person = staffUser.Person!;
        person.Email = email;
        person.PasswordHash = new PasswordHasher<Person>().HashPassword(person, CredentialTestWorld.OldPassword);
        await using var seed = _staff.ReadContext();
        seed.StaffUsers.Add(staffUser);
        await seed.SaveChangesAsync();
        return id;
    }
}
