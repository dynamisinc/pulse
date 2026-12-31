namespace Pulse.WebApi.Tests.Features.Identity.LinkEmail;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.LinkEmail;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Injects;

/// <summary>
/// easy-login/13: <see cref="LinkEmailService"/> against real SQL with a fake mailer. Each eligible participant (enabled,
/// a deliverable address, an active link whose copy decrypts) gets ONE message carrying their OWN join link; everyone
/// else is <c>skipped</c> with the reason (<c>disabled</c>, <c>noEmail</c>, <c>noActiveLink</c>,
/// <c>tokenUnrecoverable</c>, <c>notFound</c>); a failed, throttled or faulting send is that person's <c>failed</c>
/// result and never aborts the batch. One <c>participant.link.emailed</c> event per attempt, and no address, token, URL
/// or name in any event, log line or result. The caps (100), the strict body, the 503 when dark and the time budget.
/// Isolation lives in <see cref="LinkEmailIsolationTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class LinkEmailServiceTests
{
    private readonly LinkEmailTestWorld _world;

    public LinkEmailServiceTests(MsSqlContainerFixture fixture) => _world = new LinkEmailTestWorld(fixture);

    [RequiresDockerFact]
    public async Task EachEligibleParticipant_GetsOneMessage_WithTheirOwnLink_AndEveryoneElseIsSkippedWithTheReason()
    {
        var exercise = await _world.SeedExerciseAsync(name: "HURREX internal", participantName: "Coastal Surge 2026");
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var ann = await _world.SeedParticipantAsync(exercise, "Ann Active");
        var ben = await _world.SeedParticipantAsync(exercise, "Ben NoEmail", email: string.Empty);
        var cal = await _world.SeedParticipantAsync(exercise, "Cal NoLink", EmailSeededLink.None);
        var dee = await _world.SeedParticipantAsync(exercise, "Dee Revoked", EmailSeededLink.Revoked);
        var eve = await _world.SeedParticipantAsync(exercise, "Eve Disabled", disabled: true);
        var fay = await _world.SeedParticipantAsync(exercise, "Fay LostKeyRing", EmailSeededLink.LostKeyRing);
        var gus = await _world.SeedParticipantAsync(exercise, "Gus Active");
        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Outcome.Should().Be(LinkEmailOutcome.Ok);
        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (ann.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (ben.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoEmail),
                (cal.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoActiveLink),
                (dee.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoActiveLink),
                (eve.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.Disabled),
                (fay.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.TokenUnrecoverable),
                (gus.AccountId.ToString(), RosterEmailStatuses.Sent, null),
            ],
            "omitting the ids considers everyone, in name order, and only the eligible are emailed");

        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal([ann.Email, gus.Email], "one message per eligible person");
        var annMessage = mailer.Messages[0];
        annMessage.Subject.Should().Be(
            "Your sign-in link for Coastal Surge 2026", "the subject carries the participant-facing name (§8.4)");
        annMessage.HtmlBody.Should().Contain(ann.JoinUrl).And.Contain(ann.SignInName).And.NotContain(gus.JoinUrl!);
        annMessage.PlainTextBody.Should().Contain(ann.JoinUrl).And.Contain(ann.SignInName);
        mailer.Messages[1].HtmlBody.Should().Contain(gus.JoinUrl).And.NotContain(ann.JoinUrl!, "each email carries its OWN link");
    }

    [RequiresDockerFact]
    public async Task ParticipantIds_LimitTheBatch_DeduplicatedCaseInsensitively_AndUnknownIdsAreNotFound()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "planner"));
        var one = await _world.SeedParticipantAsync(exercise, "One Person");
        await _world.SeedParticipantAsync(exercise, "Not Requested");
        var unknown = Guid.NewGuid().ToString();
        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(
            exercise,
            staff,
            mailer,
            [one.AccountId.ToString(), one.AccountId.ToString().ToUpperInvariant(), unknown, "not-a-guid", "NOT-A-GUID"]);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (one.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (unknown, RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NotFound),
                ("not-a-guid", RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NotFound),
            ],
            "only the requested accounts, once each; a malformed id is notFound, never 'everyone'");
        mailer.Messages.Should().ContainSingle().Which.RecipientAddress.Should().Be(one.Email);
    }

    [RequiresDockerFact]
    public async Task OneFailure_NeverAbortsTheBatch_FailedThrottledAndFaultingSendsAreReported_AndTheRestGoOut()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var a = await _world.SeedParticipantAsync(exercise, "A Refused");
        var b = await _world.SeedParticipantAsync(exercise, "B Faulting");
        var c = await _world.SeedParticipantAsync(exercise, "C Fine");
        var d = await _world.SeedParticipantAsync(exercise, "D Throttled");
        var mailer = new FakeParticipantLinkMailer()
            .Answer(a.Email!, LinkMailSendOutcome.Failed)
            .ThrowFor(b.Email!)
            .Answer(d.Email!, LinkMailSendOutcome.RateLimited);
        var logs = new LinkEmailCapturingLoggerProvider();

        var result = await _world.SendAsync(exercise, staff, mailer, logs: logs);

        result.Outcome.Should().Be(LinkEmailOutcome.Ok);
        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (a.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.SendFailed),

                // Gate-1 W-1 on the #487 follow-ups: the fault came from INSIDE the mailer, after the message was handed
                // over, so it may have left: unconfirmed (timedOut), never sendFailed.
                (b.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.TimedOut),
                (c.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (d.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.RateLimited),
            ]);
        mailer.Messages.Should().HaveCount(4, "every eligible person was attempted, in order, despite the failures");

        var events = await _world.EmailEventsAsync(exercise);
        events.Should().HaveCount(4, "one event per send ATTEMPT");
        events.Select(e => (e.Target!.EntityId, Outcome(e.Payload!))).Should().BeEquivalentTo(
            [
                (a.LinkId.ToString(), "failed"),
                (b.LinkId.ToString(), "failed"),
                (c.LinkId.ToString(), "sent"),
                (d.LinkId.ToString(), "failed"),
            ]);

        logs.All.Should().Contain("InvalidOperationException", "an unexpected fault is logged by type");
        AssertNoSecrets(logs.All, a, b, c, d);
    }

    [RequiresDockerFact]
    public async Task EachAttempt_RecordsOneEvent_WithTheStaffActorAndTheLink_AndNoSecretAnywhere()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "planner"));
        var jane = await _world.SeedParticipantAsync(exercise, "Jane Smith");
        var skipped = await _world.SeedParticipantAsync(exercise, "Zed NoEmail", email: string.Empty);
        var logs = new LinkEmailCapturingLoggerProvider();

        var result = await _world.SendAsync(exercise, staff, new FakeParticipantLinkMailer(), logs: logs);

        var emitted = (await _world.EmailEventsAsync(exercise)).Should().ContainSingle("a skip records nothing").Subject;
        emitted.EventType.Should().Be("participant.link.emailed");
        emitted.Channel.Should().Be("system");
        emitted.Actor.Kind.Should().Be("system");
        emitted.Actor.Role.Should().Be("planner");
        emitted.Actor.ActingHumanId.Should().Be(staff.ToString());
        emitted.Actor.ParticipantId.Should().BeNull();
        emitted.Target!.EntityType.Should().Be("participantLink");
        emitted.Target.EntityId.Should().Be(jane.LinkId.ToString());
        JsonDocument.Parse(emitted.Payload!).RootElement.EnumerateObject().Select(p => (p.Name, p.Value.GetString()))
            .Should().Equal([("outcome", "sent")]);

        var everything = JsonSerializer.Serialize(emitted) + JsonSerializer.Serialize(result.Body) + logs.All;
        AssertNoSecrets(everything, jane);
        everything.Should().NotContain(skipped.Name);
        logs.All.Should().Contain("1 sent, 1 skipped, 0 failed", "one count-only summary line per batch");
    }

    [RequiresDockerFact]
    public async Task OnlyRosterAccounts_AreEmailed_AnyOtherRoleIsNotFound_AndNeverEmailed()
    {
        // W-1: the same participant-world roles the roster lists (participant, pio). A bootstrap, staff-like or
        // org-admin account in the exercise, even with an address and an active link, is never emailed.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var participant = await _world.SeedParticipantAsync(exercise, "Ann Participant");
        var pio = await _world.SeedParticipantAsync(exercise, "Pat Pio", role: "pio");
        var others = new List<EmailSeededParticipant>();
        // identity-auth-roles/16: the enrollment role vocabulary is checked, so the retired orgAdmin and the free-string
        // "bootstrap" can no longer exist; every staff-world role still exercises the roster-role filter.
        foreach (var role in new[] { "controller", "evaluator", "planner" })
        {
            others.Add(await _world.SeedParticipantAsync(exercise, $"Zed {role}", role: role));
        }

        var mailer = new FakeParticipantLinkMailer();

        var everyone = await _world.SendAsync(exercise, staff, mailer);
        var named = await _world.SendAsync(exercise, staff, mailer, others.Select(o => o.AccountId.ToString()).ToList());

        everyone.Body!.Results.Select(r => r.ParticipantId).Should().BeEquivalentTo(
            [participant.AccountId.ToString(), pio.AccountId.ToString()],
            "'everyone' is everyone ON THE ROSTER");
        named.Body!.Results.Should().HaveCount(others.Count).And.OnlyContain(
            r => r.Status == RosterEmailStatuses.Skipped && r.Reason == RosterEmailSkipReasons.NotFound,
            "an account that is not on the roster reads exactly like an unknown id");
        mailer.Messages.Select(m => m.RecipientAddress).Should().BeEquivalentTo([participant.Email, pio.Email]);
        foreach (var other in others)
        {
            mailer.Messages.Should().NotContain(m => m.RecipientAddress == other.Email);
        }
    }

    [RequiresDockerFact]
    public async Task ATimedOutSend_IsFailedTimedOut_NotSendFailed_AndTheBatchContinues()
    {
        // Gate-1 S-4: a timeout is unconfirmed (the provider may have accepted it), so it carries its own reason and the
        // roster does not offer it for a blind resend.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var slow = await _world.SeedParticipantAsync(exercise, "A Slow");
        var fine = await _world.SeedParticipantAsync(exercise, "B Fine");
        var mailer = new FakeParticipantLinkMailer().Answer(slow.Email!, LinkMailSendOutcome.TimedOut);

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (slow.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.TimedOut),
                (fine.AccountId.ToString(), RosterEmailStatuses.Sent, null),
            ]);
        mailer.Messages.Should().HaveCount(2, "a timeout is not a throttle: the next send still goes");
        var events = await _world.EmailEventsAsync(exercise);
        events.Single(e => e.Target!.EntityId == slow.LinkId.ToString()).Payload.Should().Contain("\"failed\"",
            "the frozen telemetry outcome is sent|failed; not confirmed sent is recorded as failed");
    }

    [RequiresDockerFact]
    public async Task AfterTheFirst429_NobodyElseIsAttempted_TheyAreRateLimited_AndNothingIsRecordedForThem()
    {
        // S-1: the provider's throttle window is minutes long on a managed domain; the next send would only be throttled.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var a = await _world.SeedParticipantAsync(exercise, "A Sent");
        var b = await _world.SeedParticipantAsync(exercise, "B Throttled");
        var c = await _world.SeedParticipantAsync(exercise, "C Waiting");
        var d = await _world.SeedParticipantAsync(exercise, "D Waiting");
        var skipped = await _world.SeedParticipantAsync(exercise, "E NoEmail", email: string.Empty);
        var mailer = new FakeParticipantLinkMailer().Answer(b.Email!, LinkMailSendOutcome.RateLimited);

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (a.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (b.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.RateLimited),
                (c.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.RateLimited),
                (d.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.RateLimited),
                (skipped.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoEmail),
            ],
            "a skip is still a skip; only the eligible people after the 429 become rateLimited");
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal([a.Email, b.Email], "the provider is not called again");

        var events = await _world.EmailEventsAsync(exercise);
        events.Select(e => e.Target!.EntityId).Should().BeEquivalentTo(
            [a.LinkId.ToString(), b.LinkId.ToString()], "only the two attempts are recorded");
    }

    [RequiresDockerFact]
    public async Task AHostileName_IsHtmlEncodedInTheMessage()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var hostile = await _world.SeedParticipantAsync(exercise, "<img src=x onerror=alert(1)>\r\nBcc: x@evil.example");
        var mailer = new FakeParticipantLinkMailer();

        await _world.SendAsync(exercise, staff, mailer, [hostile.AccountId.ToString()]);

        var message = mailer.Messages.Should().ContainSingle().Subject;
        message.HtmlBody.Should().NotContain("<img").And.Contain("&lt;img src");
        message.PlainTextBody.Should().NotContain("\r").And.Contain("Hello <img src=x onerror=alert(1)> Bcc: x@evil.example,");
        message.RecipientAddress.Should().Be(hostile.Email, "the recipient is the stored address, never anything from the name");
    }

    [RequiresDockerFact]
    public async Task AnAddressThatIsNotASingleBareMailbox_IsNoEmail()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var folded = await _world.SeedParticipantAsync(exercise, "Folded", email: "a@example.org\r\nBcc: b@example.org");
        var named = await _world.SeedParticipantAsync(exercise, "Named", email: "Jane <jane@example.org>");
        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(exercise, staff, mailer, [folded.AccountId.ToString(), named.AccountId.ToString()]);

        result.Body!.Results.Should().OnlyContain(r => r.Status == RosterEmailStatuses.Skipped && r.Reason == RosterEmailSkipReasons.NoEmail);
        mailer.Messages.Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task NotConfigured_IsTheDarkAnswer_AndNothingIsReadSentOrRecorded()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        await _world.SeedParticipantAsync(exercise, "Ann Active");
        var mailer = new FakeParticipantLinkMailer(configured: false);

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Outcome.Should().Be(LinkEmailOutcome.NotConfigured);
        result.Message.Should().Be("Email delivery is not configured");
        mailer.Messages.Should().BeEmpty();
        (await _world.EmailEventsAsync(exercise)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task PersonalLinksOff_IsRefused_AndNothingIsSent()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        await _world.SeedParticipantAsync(exercise, "Ann Active");
        await using (var context = _world.Fixture.CreateContext())
        {
            await context.Exercises.Where(e => e.Id == exercise)
                .ExecuteUpdateAsync(set => set.SetProperty(
                    e => e.SignInMethods, ExerciseSignInMethods.DayWord | ExerciseSignInMethods.Password));
        }

        var mailer = new FakeParticipantLinkMailer();
        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Outcome.Should().Be(LinkEmailOutcome.PersonalLinksOff);
        mailer.Messages.Should().BeEmpty();
        (await _world.EmailEventsAsync(exercise)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task NoJoinBase_IsJoinLinksUnavailable_AndNothingIsSent()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        await _world.SeedParticipantAsync(exercise, "Ann Active");
        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(exercise, staff, mailer, frontendBase: null);

        result.Outcome.Should().Be(LinkEmailOutcome.JoinLinksUnavailable);
        mailer.Messages.Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task TheBodyShape_IsStrict_AndTheCapIs100()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var mailer = new FakeParticipantLinkMailer();

        var nullBody = await _world.SendWithBodyAsync(exercise, staff, mailer, body: null);
        var empty = await _world.SendAsync(exercise, staff, mailer, []);
        var hundred = await _world.SendAsync(exercise, staff, mailer, Enumerable.Range(0, 100).Select(_ => Guid.NewGuid().ToString()).ToList());
        var tooMany = await _world.SendAsync(exercise, staff, mailer, Enumerable.Range(0, 101).Select(_ => Guid.NewGuid().ToString()).ToList());

        nullBody.Outcome.Should().Be(LinkEmailOutcome.Invalid);
        empty.Outcome.Should().Be(LinkEmailOutcome.Invalid, "an empty array is never 'everyone': only an omitted participantIds is");
        hundred.Outcome.Should().Be(LinkEmailOutcome.Ok);
        hundred.Body!.Results.Should().HaveCount(100).And.OnlyContain(r => r.Reason == RosterEmailSkipReasons.NotFound);
        tooMany.Outcome.Should().Be(LinkEmailOutcome.TooMany);
        tooMany.Message.Should().Contain("100");
        mailer.Messages.Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task OmittedIds_WithMoreThan100Eligible_IsRefusedBeforeAnySend()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        for (var i = 0; i < 101; i++)
        {
            await _world.SeedParticipantAsync(exercise, $"Person {i:D3}");
        }

        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Outcome.Should().Be(LinkEmailOutcome.TooMany);
        result.Message.Should().Contain("100");
        mailer.Messages.Should().BeEmpty("the cap is decided before the first email leaves");
        (await _world.EmailEventsAsync(exercise)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task OnceTheBatchBudgetIsSpent_TheRestAreNotAttempted_AndRecordNothing()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var first = await _world.SeedParticipantAsync(exercise, "A First");
        var second = await _world.SeedParticipantAsync(exercise, "B Second");
        var third = await _world.SeedParticipantAsync(exercise, "C Third");
        var mailer = new FakeParticipantLinkMailer();

        // A budget of one tick: the first send always starts; every later one finds the budget spent.
        var result = await _world.SendAsync(exercise, staff, mailer, pacing: p => p.BatchBudget = TimeSpan.FromTicks(1));

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (first.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (second.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.NotAttempted),
                (third.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.NotAttempted),
            ]);
        mailer.Messages.Should().ContainSingle();
        (await _world.EmailEventsAsync(exercise)).Should().ContainSingle("only an attempt records an event");
    }

    [RequiresDockerFact]
    public async Task AnAddressChangedAfterPlanning_IsSentToTheCurrentAddress_NeverTheOldOne()
    {
        // Copilot review on #487: a batch runs up to 150 s, and a roster import can change Account.Email meanwhile. Each
        // participant is re-read just before their send, so the email goes to the address on file NOW. The change is
        // made while A's send is in flight, i.e. after B was planned and before B's send: deterministic, no sleep.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var first = await _world.SeedParticipantAsync(exercise, "A First");
        var moved = await _world.SeedParticipantAsync(exercise, "B Moved");
        var newAddress = $"new-{Guid.NewGuid():N}@example.org";
        var mailer = new FakeParticipantLinkMailer
        {
            OnSend = async message =>
            {
                if (message.RecipientAddress == first.Email)
                {
                    await _world.ChangeAccountAsync(moved.AccountId, account => account.Email = newAddress);
                }
            },
        };

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (first.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (moved.AccountId.ToString(), RosterEmailStatuses.Sent, null),
            ]);
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal(
            [first.Email, newAddress], "B's link goes to the address on file at send time, not the one planned");
        mailer.Messages[1].HtmlBody.Should().Contain(moved.JoinUrl, "the link itself did not change");
    }

    [RequiresDockerFact]
    public async Task ALinkRevokedAfterPlanning_IsSkippedNoActiveLink_AndAReissuedOne_IsSentWithTheNewLink()
    {
        // The existing eligibility rule, applied at send time: a revoked link is noActiveLink (skipped, no send, no event);
        // a reissued link is ACTIVE with a new token, so it is emailed, carrying the NEW link (the old one is dead).
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var first = await _world.SeedParticipantAsync(exercise, "A First");
        var revoked = await _world.SeedParticipantAsync(exercise, "B Revoked");
        var reissued = await _world.SeedParticipantAsync(exercise, "C Reissued");
        string? newJoinUrl = null;
        var mailer = new FakeParticipantLinkMailer
        {
            OnSend = async message =>
            {
                if (message.RecipientAddress == first.Email)
                {
                    await _world.RevokeLinkAsync(revoked.LinkId!.Value);
                    newJoinUrl = await _world.ReissueLinkAsync(reissued.LinkId!.Value);
                }
            },
        };

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (first.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (revoked.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoActiveLink),
                (reissued.AccountId.ToString(), RosterEmailStatuses.Sent, null),
            ]);
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal(
            [first.Email, reissued.Email], "a link revoked after planning is never emailed");
        var reissuedMessage = mailer.Messages[1];
        reissuedMessage.HtmlBody.Should().Contain(newJoinUrl).And.NotContain(reissued.Token!, "never the dead link");
        reissuedMessage.PlainTextBody.Should().Contain(newJoinUrl).And.NotContain(reissued.Token!);

        var events = await _world.EmailEventsAsync(exercise);
        events.Select(e => e.Target!.EntityId).Should().BeEquivalentTo(
            [first.LinkId.ToString(), reissued.LinkId.ToString()], "a skip at send time records nothing, like any skip");
    }

    [RequiresDockerFact]
    public async Task AnAccountDisabledOrItsAddressRemovedAfterPlanning_IsSkippedWithThatReason_AndNothingIsSentOrRecorded()
    {
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var first = await _world.SeedParticipantAsync(exercise, "A First");
        var disabled = await _world.SeedParticipantAsync(exercise, "B Disabled");
        var cleared = await _world.SeedParticipantAsync(exercise, "C Cleared");
        var mailer = new FakeParticipantLinkMailer
        {
            OnSend = async message =>
            {
                if (message.RecipientAddress == first.Email)
                {
                    await _world.ChangeAccountAsync(disabled.AccountId, account => account.DisabledAt = DateTimeOffset.UtcNow);
                    await _world.ChangeAccountAsync(cleared.AccountId, account => account.Email = null);
                }
            },
        };

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (first.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (disabled.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.Disabled),
                (cleared.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoEmail),
            ]);
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal([first.Email], "neither is emailed on the planned data");
        (await _world.EmailEventsAsync(exercise)).Should().ContainSingle().Which.Target!.EntityId.Should().Be(first.LinkId.ToString());
    }

    [RequiresDockerFact]
    public async Task AFailedReRead_StopsTheBatch_With200_TheSentAreReported_AndTheRestAreNotAttempted()
    {
        // Gate-1 W-2 on the #487 follow-ups: a re-read that throws (here a real SqlException, a command timeout) must
        // not turn the batch into a 500 that discards who was already emailed (the UI would then re-offer the whole
        // selection and email them twice). The participant whose re-read failed, and everyone planned after them, are
        // failed/notAttempted with no call and no event, exactly as when the budget runs out.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var a = await _world.SeedParticipantAsync(exercise, "A First");
        var b = await _world.SeedParticipantAsync(exercise, "B Second");
        var c = await _world.SeedParticipantAsync(exercise, "C ReReadFails");
        var d = await _world.SeedParticipantAsync(exercise, "D After");
        var skipped = await _world.SeedParticipantAsync(exercise, "E NoEmail", email: string.Empty);
        var reReads = new LinkEmailReReadHook()
            .When(c.AccountId, () => throw SqlExceptionFactory.Create(-2, "Execution Timeout Expired."));
        var mailer = new FakeParticipantLinkMailer();
        var logs = new LinkEmailCapturingLoggerProvider();

        var result = await _world.SendAsync(exercise, staff, mailer, logs: logs, reReads: reReads);

        result.Outcome.Should().Be(LinkEmailOutcome.Ok, "the batch answers 200 with what really happened");
        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (a.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (b.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (c.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.NotAttempted),
                (d.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.NotAttempted),
                (skipped.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NoEmail),
            ]);
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal([a.Email, b.Email], "exactly the two sends");
        (await _world.EmailEventsAsync(exercise)).Select(e => e.Target!.EntityId).Should().BeEquivalentTo(
            [a.LinkId.ToString(), b.LinkId.ToString()], "no call, no event for anyone not attempted");
        logs.All.Should().Contain("SqlException", "the fault is logged by type");
        AssertNoSecrets(logs.All, a, b, c, d);
    }

    [RequiresDockerFact]
    public async Task ASlowReRead_ThatSpendsTheBudget_LeavesThatParticipantNotAttempted()
    {
        // Gate-1 S-3 on the #487 follow-ups: the budget is checked again AFTER the re-read, immediately before the send,
        // so a slow re-read cannot push a send past the budget (and the request past the front end's 230 s). The clock
        // is driven by hand: B's re-read "takes" longer than the whole budget.
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var a = await _world.SeedParticipantAsync(exercise, "A First");
        var b = await _world.SeedParticipantAsync(exercise, "B SlowReRead");
        var clock = new ManualTimeProvider(new DateTimeOffset(2026, 10, 14, 12, 0, 0, TimeSpan.Zero));
        var reReads = new LinkEmailReReadHook().When(b.AccountId, () => clock.Advance(TimeSpan.FromSeconds(11)));
        var mailer = new FakeParticipantLinkMailer();

        var result = await _world.SendAsync(
            exercise, staff, mailer, pacing: p => p.BatchBudget = TimeSpan.FromSeconds(10), reReads: reReads, clock: clock);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (a.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (b.AccountId.ToString(), RosterEmailStatuses.Failed, RosterEmailFailureReasons.NotAttempted),
            ]);
        mailer.Messages.Should().ContainSingle("no send starts once the budget is spent, however it was spent");
        (await _world.EmailEventsAsync(exercise)).Should().ContainSingle();
    }

    [RequiresDockerFact]
    public async Task AnAccountMovedToANonRosterRoleAfterPlanning_IsNotFound_AndNeverEmailed()
    {
        // Gate-1 S-1 on the #487 follow-ups: pins the re-read's roster-role filter (participant, pio only).
        var exercise = await _world.SeedExerciseAsync();
        var staff = await _world.SeedStaffAsync((exercise, "controller"));
        var first = await _world.SeedParticipantAsync(exercise, "A First");
        var promoted = await _world.SeedParticipantAsync(exercise, "B Promoted");
        var mailer = new FakeParticipantLinkMailer
        {
            OnSend = async message =>
            {
                if (message.RecipientAddress == first.Email)
                {
                    await _world.ChangeAccountAsync(promoted.AccountId, account => account.Enrollment.Role = "controller");
                }
            },
        };

        var result = await _world.SendAsync(exercise, staff, mailer);

        result.Body!.Results.Select(r => (r.ParticipantId, r.Status, r.Reason)).Should().Equal(
            [
                (first.AccountId.ToString(), RosterEmailStatuses.Sent, null),
                (promoted.AccountId.ToString(), RosterEmailStatuses.Skipped, RosterEmailSkipReasons.NotFound),
            ],
            "an account no longer on the roster at send time reads like any id that is not on it");
        mailer.Messages.Select(m => m.RecipientAddress).Should().Equal([first.Email]);
    }

    [RequiresDockerFact]
    public async Task AnEvaluator_IsForbidden_AndNoSessionIsUnauthenticated_AndNeitherSendsAnything()
    {
        var exercise = await _world.SeedExerciseAsync();
        var evaluator = await _world.SeedStaffAsync((exercise, "evaluator"));
        await _world.SeedParticipantAsync(exercise, "Ann Active");
        var mailer = new FakeParticipantLinkMailer();

        var forbidden = await _world.SendAsync(exercise, evaluator, mailer);
        var anonymous = await _world.SendAsync(exercise, staffUserId: null, mailer);

        forbidden.Outcome.Should().Be(LinkEmailOutcome.Forbidden);
        anonymous.Outcome.Should().Be(LinkEmailOutcome.Unauthenticated);
        mailer.Messages.Should().BeEmpty();
        (await _world.EmailEventsAsync(exercise)).Should().BeEmpty();
    }

    private static string? Outcome(string payload) =>
        JsonDocument.Parse(payload).RootElement.GetProperty("outcome").GetString();

    private static void AssertNoSecrets(string text, params EmailSeededParticipant[] people)
    {
        foreach (var person in people)
        {
            text.Should().NotContain(person.Email!, "no email address in any event, log or result");
            if (person.Token is not null)
            {
                text.Should().NotContain(person.Token, "no token anywhere");
                text.Should().NotContain(person.JoinUrl!, "no join URL anywhere");
            }

            text.Should().NotContain(person.Name, "no participant name in a log or event");
        }

        text.Should().NotContain("/join/");
    }
}
