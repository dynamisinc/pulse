namespace Pulse.WebApi.Tests.Features.Identity.Credentials;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Identity.PersonalLinks;
using Xunit;

/// <summary>
/// identity-auth-roles/21 (#576, Tier-2; decisions 7 and 8) — the participant credential flows through the REAL
/// <c>Program</c> pipeline against real SQL: the participant reset (<c>POST /api/auth/password/reset</c> with an
/// account-keyed token), the planner/controller admin reset (<c>POST /api/staff/roster/{id}/password-reset</c>), the
/// temporary password (<c>POST /api/staff/roster/{id}/temporary-password</c>) and its first sign-in
/// (<c>POST /api/auth/login</c> → <c>passwordChangeRequired</c>). Covers AC "Reset" (participant), "Admin reset"
/// (participant half), "Temporary password", the Copilot-5 credential-change rule, no-store, XC-004, and isolation
/// (a foreign-exercise and a foreign-org account id are the same bare 404 as a missing id).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ParticipantCredentialHttpTests
{
    /// <summary>How to call each participant credential route (both take an account id; both are isolation-tested below).</summary>
    internal static readonly IReadOnlyDictionary<string, Func<HttpClient, Guid, Task<HttpResponseMessage>>> AccountIdCallers =
        new Dictionary<string, Func<HttpClient, Guid, Task<HttpResponseMessage>>>
        {
            ["password-reset"] = (client, id) => client.PostAsync(new Uri($"/api/staff/roster/{id}/password-reset", UriKind.Relative), content: null),
            ["temporary-password"] = (client, id) => client.PostAsync(new Uri($"/api/staff/roster/{id}/temporary-password", UriKind.Relative), content: null),
        };

    private readonly MsSqlContainerFixture _fixture;
    private readonly CredentialTestWorld _staff;
    private readonly ParticipantCredentialTestWorld _world;

    public ParticipantCredentialHttpTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _staff = new CredentialTestWorld(fixture);
        _world = new ParticipantCredentialTestWorld(fixture);
    }

    [RequiresDockerFact]
    public async Task AdminReset_ByAController_ReturnsTheLinkOnce_NoStore_HashOnly_IssuedByThem_Mailed_AndRecorded()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise);
        var mailer = new RecordingPulseMailer();

        await using var factory = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host, controller.Token);

        using var response = await AccountIdCallers["password-reset"](client, account.Id);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue("the body carries a single-use credential link");
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["resetUrl"]);
        var resetUrl = body.GetProperty("resetUrl").GetString()!;
        resetUrl.Should().StartWith($"{CredentialTestWorld.FrontendBaseUrl}/reset#token=", "the participant reset page");
        var raw = ParticipantCredentialTestWorld.TokenOf(resetUrl);

        var token = (await _world.ReadTokensAsync(account.Id)).Should().ContainSingle().Which;
        token.TokenHash.Should().Be(SessionTokens.Hash(raw), "only the SHA-256 is stored");
        token.IssuedByPersonId.Should().Be(controller.PersonId, "issued by the staff caller");
        token.OrganizationId.Should().Be(org);
        (token.ExpiresAt - token.CreatedAt).Should().Be(CredentialTokenService.ResetLifetime);

        var participantMail = mailer.SentTo(account.Email!).Should().ContainSingle("decision 7: also emailed once a mailer is configured").Which;
        participantMail.Link.Should().Be(resetUrl);
        participantMail.ParticipantWorld.Should().BeTrue("#895: a participant reset email carries nothing from the staff world");

        var issued = (await _world.ReadEventsAsync(exercise)).Should()
            .ContainSingle(e => e.EventType == ParticipantCredentialTelemetry.ResetIssuedEventType).Which;
        issued.Actor.Role.Should().Be("controller");
        issued.Actor.ActingHumanId.Should().Be(controller.PersonId.ToString());
        issued.Target!.EntityId.Should().Be(account.Id.ToString());
        issued.Payload.Should().Be("{\"emailAttempted\":true}");
        factory.Logs.Messages.Should().NotContain(m => m.Contains(raw, StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task AdminReset_ForAnAccountWithNoEmail_OrWithoutAMailer_IsCopyLinkOnly()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var planner = await SeedStaffAsync(org, exercise, "planner");
        var noEmail = await _world.SeedAccountAsync(exercise, withEmail: false);
        var withEmail = await _world.SeedAccountAsync(exercise);
        var mailer = new RecordingPulseMailer();

        await using (var mailing = ParticipantCredentialTestWorld.MailingFactory(_fixture.ConnectionString!, mailer))
        using (var client = ParticipantCredentialTestWorld.HostClient(mailing, host, planner.Token))
        using (var response = await AccountIdCallers["password-reset"](client, noEmail.Id))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
        }

        await using (var dark = new CredentialProbeFactory(_fixture.ConnectionString!))
        using (var client = ParticipantCredentialTestWorld.HostClient(dark, host, planner.Token))
        using (var response = await AccountIdCallers["password-reset"](client, withEmail.Id))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK, "the copy-link flow works with no mailer");
        }

        mailer.Sent.Should().BeEmpty("no email to send to, and the second host has no mailer");
    }

    [RequiresDockerFact]
    public async Task ParticipantResetLinks_OfAnExerciseWithItsOwnSite_OpenThatSite()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise);
        var mailer = new RecordingPulseMailer();

        await using var factory = new CredentialProbeFactory(
            _fixture.ConnectionString!,
            configureServices: services =>
            {
                services.RemoveAll<IPulseMailer>();
                services.AddSingleton<IPulseMailer>(mailer);
            },
            settings: new Dictionary<string, string?> { [JoinUrlBuilder.ExerciseSitesKey] = $"{exercise}=https://second.example" });

        using (var client = ParticipantCredentialTestWorld.HostClient(factory, host, controller.Token))
        using (var response = await AccountIdCallers["password-reset"](client, account.Id))
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("resetUrl").GetString()
                .Should().StartWith("https://second.example/reset#token=", "#938: staff may be on another site; the link follows the exercise");
        }

        using (var anonymous = ParticipantCredentialTestWorld.HostClient(factory, host))
        using (var response = await anonymous.PostAsJsonAsync(CredentialEndpoints.ParticipantForgotRoute, new { email = account.Email }))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Accepted);
        }

        mailer.SentTo(account.Email!).Should().HaveCount(2)
            .And.OnlyContain(mail => mail.Link.StartsWith("https://second.example/reset#token=", StringComparison.Ordinal));
    }

    [RequiresDockerFact]
    public async Task AdminReset_ConflictsForADisabledAccount_And503sWithoutAFrontendBaseUrl_IssuingNothing()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var disabled = await _world.SeedAccountAsync(exercise, disabled: true);
        var enabled = await _world.SeedAccountAsync(exercise);

        await using (var factory = new CredentialProbeFactory(_fixture.ConnectionString!))
        using (var client = ParticipantCredentialTestWorld.HostClient(factory, host, controller.Token))
        {
            foreach (var (route, call) in AccountIdCallers)
            {
                using var response = await call(client, disabled.Id);
                response.StatusCode.Should().Be(HttpStatusCode.Conflict, route);
                response.Headers.CacheControl?.NoStore.Should().BeTrue();
                (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()
                    .Should().Be(ParticipantCredentialAdminService.AccountDisabledError, route);
            }
        }

        await using (var noBase = new CredentialProbeFactory(_fixture.ConnectionString!, frontendBaseUrl: null))
        using (var client = ParticipantCredentialTestWorld.HostClient(noBase, host, controller.Token))
        using (var response = await AccountIdCallers["password-reset"](client, enabled.Id))
        {
            response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()
                .Should().Be(AdminPasswordResetService.LinkUnavailableError);
        }

        (await _world.ReadTokensAsync(disabled.Id)).Should().BeEmpty();
        (await _world.ReadTokensAsync(enabled.Id)).Should().BeEmpty();
    }

    /// <summary>identity-auth-roles/22: with passwords off neither credential works, and a temporary one would sign the person out.</summary>
    [RequiresDockerFact]
    public async Task BothRoutes_WhilePasswordsAreOff_AreRefused_AndLeaveThePersonSignedIn()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org, ExerciseSignInMethods.All & ~ExerciseSignInMethods.Password);
        var planner = await SeedStaffAsync(org, exercise, "planner");
        var account = await _world.SeedAccountAsync(exercise, withEmail: false);
        var session = await _world.SeedParticipantSessionAsync(exercise, account.Id);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host, planner.Token);
        foreach (var (route, call) in AccountIdCallers)
        {
            using var response = await call(client, account.Id);
            response.StatusCode.Should().Be(HttpStatusCode.Conflict, route);
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()
                .Should().Be(ParticipantCredentialAdminService.PasswordsOffError, route);
        }

        (await _world.ReadTokensAsync(account.Id)).Should().BeEmpty();
        await using var read = _fixture.CreateContext();
        (await read.Sessions.IgnoreQueryFilters().AsNoTracking().SingleAsync(s => s.Id == session)).RevokedAt.Should().BeNull();
    }

    /// <summary>A link issued before passwords went off is refused like any dead link, and is still good once they are back on.</summary>
    [RequiresDockerFact]
    public async Task ParticipantReset_WhilePasswordsAreOff_IsTheUniformError_AndChangesNothing_UntilTheyAreBackOn()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org, ExerciseSignInMethods.DayWord);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise);
        var session = await _world.SeedParticipantSessionAsync(exercise, account.Id);
        var token = await _world.IssueAccountResetAsync(account.Id, org, controller.PersonId);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);
        using (var refused = await ParticipantCredentialTestWorld.ResetAsync(client, token.RawToken, ParticipantCredentialTestWorld.NewPassword))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString().Should().Be(PasswordResetService.InvalidTokenError);
        }

        (await _world.ReadSessionAsync(session)).RevokedAt.Should().BeNull();

        await using (var context = _fixture.CreateContext())
        {
            await context.Exercises.Where(e => e.Id == exercise)
                .ExecuteUpdateAsync(set => set.SetProperty(e => e.SignInMethods, ExerciseSignInMethods.All));
        }

        using var reset = await ParticipantCredentialTestWorld.ResetAsync(client, token.RawToken, ParticipantCredentialTestWorld.NewPassword);
        reset.StatusCode.Should().Be(HttpStatusCode.NoContent);
    }

    [RequiresDockerFact]
    public async Task BothRoutes_ForAForeignExerciseOrForeignOrgAccount_AreTheSameBare404AsAMissingId_AndChangeNothing()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (otherOrg, _) = await _staff.SeedOrganizationAsync();
        var (exerciseA, hostA) = await _world.SeedExerciseAsync(org);
        var (exerciseB, _) = await _world.SeedExerciseAsync(org);
        var (exerciseC, _) = await _world.SeedExerciseAsync(otherOrg);
        var controller = await SeedStaffAsync(org, exerciseA, "controller");
        var own = await _world.SeedAccountAsync(exerciseA, withEmail: false);
        var foreignExercise = await _world.SeedAccountAsync(exerciseB, withEmail: false);
        var foreignOrg = await _world.SeedAccountAsync(exerciseC, withEmail: false);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, hostA, controller.Token);

        foreach (var (route, call) in AccountIdCallers)
        {
            using var missing = await call(client, Guid.NewGuid());
            missing.StatusCode.Should().Be(HttpStatusCode.NotFound, route);
            var missingBody = await missing.Content.ReadAsByteArrayAsync();
            missingBody.Should().BeEmpty("{0}: the BARE 404", route);

            foreach (var (label, foreign) in new[] { ("foreign exercise", foreignExercise), ("foreign org", foreignOrg) })
            {
                using var response = await call(client, foreign.Id);
                response.StatusCode.Should().Be(HttpStatusCode.NotFound, "{0}: a {1} account", route, label);
                (await response.Content.ReadAsByteArrayAsync()).Should().Equal(missingBody, "{0}: indistinguishable from a missing id", route);
                response.Content.Headers.ContentType?.ToString().Should().Be(missing.Content.Headers.ContentType?.ToString());
            }

            // Positive control: the caller's own exercise's account is not a 404, so the 404 above is the scope.
            using var ownResponse = await call(client, own.Id);
            ownResponse.StatusCode.Should().Be(HttpStatusCode.OK, "{0} on the caller's own exercise", route);
        }

        foreach (var foreign in new[] { foreignExercise, foreignOrg })
        {
            (await _world.ReadTokensAsync(foreign.Id)).Should().BeEmpty("nothing was issued for a foreign account");
            var account = await _world.ReadAccountAsync(foreign.Id);
            new ParticipantPasswordHasher().Verify(account.CredentialHash, ParticipantCredentialTestWorld.OldPassword)
                .Should().BeTrue("a foreign account's password is untouched");
            account.TemporaryPasswordExpiresAt.Should().BeNull("no temporary password was set on a foreign account");
        }

        (await _world.ReadEventsAsync(exerciseB)).Should().BeEmpty();
        (await _world.ReadEventsAsync(exerciseC)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task ParticipantReset_SetsThePassword_RevokesEverySession_VoidsOlderTokens_AndRecordsTheChange()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise);
        var session = await _world.SeedParticipantSessionAsync(exercise, account.Id);
        var older = await _world.IssueAccountResetAsync(account.Id, org, controller.PersonId);
        var current = await _world.IssueAccountResetAsync(account.Id, org, controller.PersonId);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        using (var stale = await ParticipantCredentialTestWorld.ResetAsync(client, older.RawToken, ParticipantCredentialTestWorld.NewPassword))
        {
            stale.StatusCode.Should().Be(HttpStatusCode.BadRequest, "issuing the newer link voided the older one");
            (await stale.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString().Should().Be(PasswordResetService.InvalidTokenError);
        }

        using (var reset = await ParticipantCredentialTestWorld.ResetAsync(client, current.RawToken, ParticipantCredentialTestWorld.NewPassword))
        {
            reset.StatusCode.Should().Be(HttpStatusCode.NoContent, "the same 204 as a staff reset");
            reset.Headers.CacheControl?.NoStore.Should().BeTrue();
        }

        (await _world.ReadSessionAsync(session)).RevokedAt.Should().NotBeNull("every live session of the account is revoked");
        var stored = await _world.ReadAccountAsync(account.Id);
        new ParticipantPasswordHasher().Verify(stored.CredentialHash, ParticipantCredentialTestWorld.NewPassword).Should().BeTrue();
        stored.FailedLoginCount.Should().Be(0);
        stored.LockedOutUntil.Should().BeNull();
        (await _world.ReadTokensAsync(account.Id)).Should().OnlyContain(t => t.UsedAt != null, "nothing outstanding is left");

        var changed = (await _world.ReadEventsAsync(exercise)).Should()
            .ContainSingle(e => e.EventType == PasswordResetService.CredentialChangedKind).Which;
        changed.Channel.Should().Be("system");
        changed.Actor.Kind.Should().Be("participant");
        changed.Actor.ParticipantId.Should().Be(account.Id.ToString());
        changed.ScenarioTime.Should().Be(new DateTimeOffset(2026, 6, 1, 9, 0, 0, TimeSpan.FromHours(-5)));
        changed.Payload.Should().Contain("\"sessionsRevoked\":1").And.NotContain(ParticipantCredentialTestWorld.NewPassword);

        using (var reuse = await ParticipantCredentialTestWorld.ResetAsync(client, current.RawToken, "another-fine-passphrase"))
        {
            reuse.StatusCode.Should().Be(HttpStatusCode.BadRequest, "a token is single-use");
        }

        using (var oldSignIn = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, ParticipantCredentialTestWorld.OldPassword))
        {
            oldSignIn.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "the old password no longer works");
        }

        using (var newSignIn = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, ParticipantCredentialTestWorld.NewPassword))
        {
            newSignIn.StatusCode.Should().Be(HttpStatusCode.OK, "the participant signs in with the new password");
        }
    }

    [RequiresDockerFact]
    public async Task ParticipantReset_APolicyViolation_IsTheSpecificCode_AndKeepsTheToken_AndADisabledAccountIsTheUniformError()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise);
        var disabled = await _world.SeedAccountAsync(exercise);
        var issued = await _world.IssueAccountResetAsync(account.Id, org, controller.PersonId);
        var disabledToken = await _world.IssueAccountResetAsync(disabled.Id, org, controller.PersonId);
        await using (var write = _fixture.CreateContext())
        {
            await write.Accounts.IgnoreQueryFilters().Where(a => a.Id == disabled.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.DisabledAt, DateTimeOffset.UtcNow));
        }

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        using (var tooShort = await ParticipantCredentialTestWorld.ResetAsync(client, issued.RawToken, "short7!"))
        {
            tooShort.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await tooShort.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()
                .Should().Be(PasswordPolicy.TooShortError, "the participant floor is 8");
        }

        using (var eight = await ParticipantCredentialTestWorld.ResetAsync(client, issued.RawToken, "tq9vbz4w"))
        {
            eight.StatusCode.Should().Be(HttpStatusCode.NoContent, "the token survived the policy refusal, and 8 is enough for a participant");
        }

        using (var refused = await ParticipantCredentialTestWorld.ResetAsync(client, disabledToken.RawToken, ParticipantCredentialTestWorld.NewPassword))
        {
            refused.StatusCode.Should().Be(HttpStatusCode.BadRequest);
            (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString().Should().Be(PasswordResetService.InvalidTokenError);
        }
    }

    [RequiresDockerFact]
    public async Task TemporaryPassword_IsShownOnce_Hashed_72Hours_EndsSessions_VoidsTokens_AndIsRecordedWithoutThePassword()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var planner = await SeedStaffAsync(org, exercise, "planner");
        var account = await _world.SeedAccountAsync(exercise, withEmail: false);
        var hasEmail = await _world.SeedAccountAsync(exercise);
        var session = await _world.SeedParticipantSessionAsync(exercise, account.Id);
        await _world.IssueAccountResetAsync(account.Id, org, planner.PersonId);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host, planner.Token);

        using (var conflict = await AccountIdCallers["temporary-password"](client, hasEmail.Id))
        {
            conflict.StatusCode.Should().Be(HttpStatusCode.Conflict);
            (await conflict.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("error").GetString()
                .Should().Be(ParticipantCredentialAdminService.AccountHasEmailError, "a participant with an email gets a reset link instead");
        }

        var before = DateTimeOffset.UtcNow;
        using var response = await AccountIdCallers["temporary-password"](client, account.Id);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        response.Headers.CacheControl?.NoStore.Should().BeTrue();
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["temporaryPassword", "expiresAt"]);
        var password = body.GetProperty("temporaryPassword").GetString()!;
        password.Replace("-", string.Empty, StringComparison.Ordinal).Should().HaveLength(16).And.MatchRegex("^[abcdefghjkmnpqrstuvwxyz23456789]+$",
            "typeable, from an unambiguous alphabet");
        var expiresAt = DateTimeOffset.Parse(body.GetProperty("expiresAt").GetString()!, System.Globalization.CultureInfo.InvariantCulture);
        expiresAt.Should().BeCloseTo(before + TimeSpan.FromHours(72), TimeSpan.FromMinutes(1));

        var stored = await _world.ReadAccountAsync(account.Id);
        stored.CredentialHash.Should().NotContain(password);
        new ParticipantPasswordHasher().Verify(stored.CredentialHash, password).Should().BeTrue();
        stored.TemporaryPasswordExpiresAt.Should().BeCloseTo(expiresAt, TimeSpan.FromMilliseconds(1));
        (await _world.ReadSessionAsync(session)).RevokedAt.Should().NotBeNull("a credential change ends every live session");
        (await _world.ReadTokensAsync(account.Id)).Should().OnlyContain(t => t.UsedAt != null, "and voids every outstanding token");

        var recorded = (await _world.ReadEventsAsync(exercise)).Should()
            .ContainSingle(e => e.EventType == ParticipantCredentialTelemetry.TemporaryPasswordSetEventType).Which;
        recorded.Actor.Role.Should().Be("planner");
        recorded.Payload.Should().NotContain(password).And.Contain("\"sessionsEnded\":1");
        factory.Logs.Messages.Should().NotContain(m => m.Contains(password, StringComparison.Ordinal), "the password never reaches a log");
    }

    [RequiresDockerFact]
    public async Task TemporaryPassword_FirstSignIn_MintsNoSession_SpendsIt_AndAnswersAShortResetToken_ThatSetsTheRealPassword()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var controller = await SeedStaffAsync(org, exercise, "controller");
        var account = await _world.SeedAccountAsync(exercise, withEmail: false);

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        string password;
        using (var staffClient = ParticipantCredentialTestWorld.HostClient(factory, host, controller.Token))
        using (var minted = await AccountIdCallers["temporary-password"](staffClient, account.Id))
        {
            password = (await minted.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("temporaryPassword").GetString()!;
        }

        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);
        using var signIn = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, password);

        signIn.StatusCode.Should().Be(HttpStatusCode.OK);
        signIn.Headers.CacheControl?.NoStore.Should().BeTrue("the body carries a reset token");
        var body = await signIn.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name).Should().BeEquivalentTo(["passwordChangeRequired", "resetToken"], "no session token");
        body.GetProperty("passwordChangeRequired").GetBoolean().Should().BeTrue();
        var resetToken = body.GetProperty("resetToken").GetString()!;

        await using (var read = _fixture.CreateContext())
        {
            (await read.Sessions.AsNoTracking().CountAsync(s => s.AccountId == account.Id)).Should().Be(0, "no session was minted");
        }

        var spent = await _world.ReadAccountAsync(account.Id);
        spent.CredentialHash.Should().BeNull("the temporary password is spent");
        spent.TemporaryPasswordExpiresAt.Should().BeNull();
        var token = (await _world.ReadTokensAsync(account.Id)).Single(t => t.UsedAt == null);
        token.TokenHash.Should().Be(SessionTokens.Hash(resetToken));
        token.IssuedByPersonId.Should().BeNull();
        (token.ExpiresAt - token.CreatedAt).Should().Be(ParticipantLoginService.TemporaryPasswordChangeLifetime, "short-lived (15 minutes)");
        factory.Logs.Messages.Should().NotContain(m => m.Contains(resetToken, StringComparison.Ordinal));

        var loginEvent = (await _world.ReadEventsAsync(exercise)).Last(e => e.EventType == "login");
        loginEvent.Payload.Should().Be("{\"outcome\":\"password-change-required\",\"method\":\"temporary-password\"}");
        loginEvent.Actor.ParticipantId.Should().Be(account.Id.ToString());

        using (var again = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, password))
        {
            again.StatusCode.Should().Be(HttpStatusCode.Unauthorized, "valid for one sign-in only");
        }

        using (var reset = await ParticipantCredentialTestWorld.ResetAsync(client, resetToken, ParticipantCredentialTestWorld.NewPassword))
        {
            reset.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using (var real = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, ParticipantCredentialTestWorld.NewPassword))
        {
            real.StatusCode.Should().Be(HttpStatusCode.OK);
            (await real.Content.ReadFromJsonAsync<JsonElement>()).TryGetProperty("token", out _).Should().BeTrue("an ordinary session now");
        }
    }

    [RequiresDockerFact]
    public async Task AnExpiredTemporaryPassword_IsTheOrdinaryRefusal_AndSpendsNothing()
    {
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, host) = await _world.SeedExerciseAsync(org);
        var account = await _world.SeedAccountAsync(exercise, withEmail: false);
        const string Temporary = "abcd-efgh-jkmn-pqrs";
        await using (var write = _fixture.CreateContext())
        {
            var hash = new ParticipantPasswordHasher().Hash(Temporary);
            await write.Accounts.IgnoreQueryFilters().Where(a => a.Id == account.Id).ExecuteUpdateAsync(set => set
                .SetProperty(a => a.CredentialHash, hash)
                .SetProperty(a => a.TemporaryPasswordExpiresAt, DateTimeOffset.UtcNow.AddMinutes(-1)));
        }

        await using var factory = new CredentialProbeFactory(_fixture.ConnectionString!);
        using var client = ParticipantCredentialTestWorld.HostClient(factory, host);

        using var response = await ParticipantCredentialTestWorld.LoginAsync(client, account.Username, Temporary);

        response.StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await _world.ReadAccountAsync(account.Id)).CredentialHash.Should().NotBeNull("an expired temporary password is not spent");
        (await _world.ReadTokensAsync(account.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task ASignInRacingAPasswordChange_KeepsNoSessionMintedFromTheOldPassword()
    {
        // The post-mint re-read: the hash changed (a reset or a temporary password committed on another connection) after
        // Verify() but before the re-read, so the attempt is the ordinary refusal and no session reaches the caller.
        var (org, _) = await _staff.SeedOrganizationAsync();
        var (exercise, _) = await _world.SeedExerciseAsync(org);
        var account = await _world.SeedAccountAsync(exercise);

        var recording = new Pulse.WebApi.Tests.Features.Identity.Staff.RecordingSessionIssuer();
        var issuer = new RacingSessionIssuer(recording, async () =>
        {
            await using var other = _fixture.CreateContext();
            var newHash = new ParticipantPasswordHasher().Hash(ParticipantCredentialTestWorld.NewPassword);
            await other.Accounts.IgnoreQueryFilters().Where(a => a.Id == account.Id)
                .ExecuteUpdateAsync(set => set.SetProperty(a => a.CredentialHash, newHash));
        });

        ParticipantLoginResult result;
        await using (var context = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise }))
        {
            result = await new ParticipantLoginService(
                    context, new ExerciseContext { CurrentExerciseId = exercise }, issuer, new ParticipantPasswordHasher())
                .LoginAsync(new ParticipantLoginRequest { Username = account.Username, Password = ParticipantCredentialTestWorld.OldPassword });
        }

        result.Outcome.Should().Be(ParticipantLoginOutcome.RejectedCredential, "a session minted from a replaced password is refused");
        result.Issued.Should().BeNull("no session reaches the caller");
        recording.IssueCount.Should().Be(1, "precondition: the session was minted before the re-read");
        (await _world.ReadEventsAsync(exercise)).Should().ContainSingle(e => e.EventType == "login")
            .Which.Payload.Should().Be("{\"outcome\":\"failure\",\"method\":\"password\"}", "the ordinary refusal, and no success event");
        (await _world.ReadAccountAsync(account.Id)).LastLoginAt.Should().BeNull("LastLoginAt is written only once the re-read passes");
    }

    /// <summary>A staff person of <paramref name="organizationId"/> enrolled on the exercise with a live staff session.</summary>
    private async Task<(Guid PersonId, string Token)> SeedStaffAsync(Guid organizationId, Guid exerciseId, string role)
    {
        var (personId, _) = await _staff.SeedPersonAsync(organizationId);
        await _staff.SeedEnrollmentAsync(exerciseId, personId, role);
        var (_, token, _) = await _staff.SeedStaffSessionAsync(personId, exerciseId, role);
        return (personId, token);
    }
}
