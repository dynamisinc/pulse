namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;
using static Pulse.WebApi.Tests.Features.Press.Evaluation.ReleaseCrossPostAndRefusalTests;

/// <summary>
/// Press-room story 12 (#748), the cold review's folds over the real funnel, the real <c>AddPress()</c> and real
/// <see cref="Pulse.WebApi.Features.Channels.Content.Scheduling.ContentScheduleRunner"/> ticks (EF in-memory): the cross-post
/// outcome for a STAFF schedule (W-1), a restore attributed as a restore (W-2), a refused entry's due time from the funnel's
/// own record (W-3), the "no paired persona" skip and the observer's pending-changes guard (W-4), hooks in their own scope
/// pinned to the exercise and its organization (S-1, W-B), a throwing hook constructor skipping only itself (S-a),
/// soft-deleted releases kept for the AAR without loosening the scope (S-2), and reader-session views kept apart from
/// shared read-only observer views (S-3, W-A).
/// </summary>
public sealed class ReleaseEvaluationColdReviewTests
{
    // ---- W-1: a staff schedule records its cross-post outcome too ----

    [Fact]
    public async Task AStaffScheduledRelease_WhosePairedPostFails_RecordsFailed_ByOneRealRunnerTick()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        world.Press.Funnel.PairedPoster = new FakePairedPoster { OnPost = () => throw new InvalidOperationException("social down") };
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            // A controller schedules it through the funnel with a paired post: the options are persisted and replayed.
            (await scope.Funnel.ScheduleAsync(
                Guid.Parse(draft.Id),
                FunnelHarness.ScenarioStart.AddMinutes(10).ToString("o"),
                new PublishOptions { PairedPost = new PairedPostOptions() },
                FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var events = (await world.Press.Funnel.EventsAsync()).Where(e => e.Target?.EntityId == draft.Id).ToList();
        events.Should().Contain(e => e.EventType == ChannelTelemetryEventTypes.ContentPublished, "a staff publish is content_published")
            .And.NotContain(e => e.EventType == ContentTelemetry.PressRelease);
        var row = events.Should().ContainSingle(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType).Subject;
        row.Actor.ActingHumanId.Should().Be(FunnelHarness.Controller.ActingHumanId, "the runner acted as the scheduling controller");
        row.Actor.Kind.Should().Be("system", "a controller action is a system actor carrying the human");
        var payload = JsonNode.Parse(row.Payload!)!.AsObject();
        payload["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Failed);
        payload["reason"]!.GetValue<string>().Should().Be(ContentPublishService.PairedPostFailedMessage);

        var crossPost = (await ReleaseAsync(world)).CrossPost;
        crossPost.Requested.Should().BeNull("content_published does not say; the outcome is recorded regardless");
        crossPost.Outcome.Should().Be(ReleaseCrossPostOutcomes.Failed);
    }

    // ---- W-2: a restore is not a publish ----

    [Fact]
    public async Task ARestore_IsAttributedAsRestored_NeverAsPublished()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        (await WithPublisher(world, p => p.PublishAsync(Author, id, new ReleasePublishRequest { Confirmed = true, Version = draft.Version })))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RetractAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RestoreAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var attribution = (await ReleaseAsync(world)).Attribution;
        attribution.Single(a => a.ActingHumanId == FunnelHarness.Controller.ActingHumanId).Actions.Should().Equal(
            [ReleaseAttributionActions.Restored], "the restore's content_published (action: restore) is not a publish");
        attribution.Single(a => a.ActingHumanId == Author).Actions.Should().Contain(ReleaseAttributionActions.Published);
    }

    // ---- W-3: a refused entry's due time is the funnel's own record ----

    [Fact]
    public async Task ARefusedEntry_TakesTheStaffReschedulesDueTime_NotTheLastPressEmbargoSet()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var authorTime = FunnelHarness.ScenarioStart.AddHours(3);
        var staffTime = FunnelHarness.ScenarioStart.AddMinutes(10);
        await ScheduleAsync(world, draft, authorTime, crossPost: false);

        // A controller moves it: the funnel's unschedule + schedule emit no press_embargo_* event.
        using (var scope = world.Press.InA())
        {
            var id = Guid.Parse(draft.Id);
            (await scope.Funnel.UnscheduleAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            (await scope.Funnel.ScheduleAsync(id, staffTime.ToString("o"), null, FunnelHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        await Runner(world).RunTickAsync();
        world.Press.Funnel.Gates.Clear();

        var embargo = (await ReleaseAsync(world)).Embargo;
        embargo.Select(e => e.Kind).Should().Equal(ReleaseAuditKinds.EmbargoSet, ReleaseAuditKinds.EmbargoRefused);
        embargo[1].ScheduledScenarioTime.Should().Be(
            EvaluationInstantDto.Iso(staffTime.ToUniversalTime()), "the time that actually came due, from content_schedule_failed itself");
        embargo[0].ScheduledScenarioTime.Should().Be(EvaluationInstantDto.Iso(authorTime), "the author's set is unchanged");
    }

    [Fact]
    public async Task ARefusedEntry_KeepsItsDueTime_WhenTheAuthorReEmbargoesAfterTheRefusal()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        var first = FunnelHarness.ScenarioStart.AddMinutes(10);
        await ScheduleAsync(world, draft, first, crossPost: false);
        world.Press.Funnel.Gates.Add(new TestGate(ContentPublishGateDecision.Hold("Awaiting approval.")));
        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        await Runner(world).RunTickAsync();
        world.Press.Funnel.Gates.Clear();

        // After the refusal (back in draft), the author embargoes it again: a LATER press_embargo_set (the wall clock moves on).
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(2));
        var again = FunnelHarness.ScenarioStart.AddHours(5);
        var version = (await world.Press.Funnel.ItemAsync(draft.Id)).Version;
        await ScheduleAsync(world, draft with { Version = version }, again, crossPost: false);

        var embargo = (await ReleaseAsync(world)).Embargo;
        embargo.Select(e => e.Kind).Should().Equal(
            ReleaseAuditKinds.EmbargoSet, ReleaseAuditKinds.EmbargoRefused, ReleaseAuditKinds.EmbargoSet);
        embargo[1].ScheduledScenarioTime.Should().Be(
            EvaluationInstantDto.Iso(first.ToUniversalTime()), "a set made after the refusal never rewrites what came due");
    }

    [Fact]
    public void RefusedDueTime_ReadsTheFunnelsPrefix_AndIsNullOtherwise()
    {
        ReleaseEvaluationService.RefusedDueTime("Scheduled publish for 2033-06-14T15:30:00Z was refused: Awaiting approval.")
            .Should().Be(new DateTimeOffset(2033, 6, 14, 15, 30, 0, TimeSpan.Zero));
        ReleaseEvaluationService.RefusedDueTime("Awaiting approval.").Should().BeNull("no due time was recorded");
        ReleaseEvaluationService.RefusedDueTime("Scheduled publish for soon was refused: x").Should().BeNull();
        ReleaseEvaluationService.RefusedDueTime(null).Should().BeNull();
    }

    // ---- W-4: the "no paired persona" skip, on both paths ----

    [Fact]
    public async Task NoPairedPersona_PublishNow_IsRecordedAsSkipped_WithTheResponsesOwnReason()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync(realPairedPoster: true);
        var draft = await world.CreateAsync();
        await UnpairNewsroomAsync(world);

        var result = await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version, CrossPost = new() }));

        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        result.Value!.PairedPost!.Status.Should().Be(ReleasePairedPostStatuses.Skipped);
        result.Value.PairedPost.Message.Should().Be(ContentPublishService.NoPairedPersonaMessage);
        var recorded = await OutcomeAsync(world, draft.Id);
        recorded["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Skipped);
        recorded["reason"]!.GetValue<string>().Should().Be(result.Value.PairedPost.Message);
    }

    [Fact]
    public async Task NoPairedPersona_OnEmbargo_IsRecordedAsSkipped_TheSameWay()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync(realPairedPoster: true);
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var draft = await world.CreateAsync();
        await ScheduleAsync(world, draft, FunnelHarness.ScenarioStart.AddMinutes(10), crossPost: true);
        await UnpairNewsroomAsync(world);

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 20);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var recorded = await OutcomeAsync(world, draft.Id);
        recorded["outcome"]!.GetValue<string>().Should().Be(ReleaseCrossPostOutcomes.Skipped);
        recorded["reason"]!.GetValue<string>().Should().Be(ContentPublishService.NoPairedPersonaMessage);
        (await ReleaseAsync(world)).CrossPost.Outcome.Should().Be(ReleaseCrossPostOutcomes.Skipped);
    }

    // ---- W-4: the observer never commits a write that is not its own ----

    [Fact]
    public async Task TheObserver_RecordsNothing_AndSavesNothing_WhenTheUnitOfWorkHasPendingChanges()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        (await WithPublisher(world, p => p.PublishAsync(
            Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version, CrossPost = new() })))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        (await OutcomesAsync(world, draft.Id)).Should().ContainSingle("the publish recorded its outcome once");
        var headline = (await world.Press.Funnel.ItemAsync(draft.Id)).Headline;

        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(c => c.Id == Guid.Parse(draft.Id));
            item.Headline = "A pending write that is not the observer's";
            await Observer(scope).OnPublishSideEffectsCompletedAsync(item, new PublishSideEffectsOutcome { AlertRequested = false });
        }

        (await OutcomesAsync(world, draft.Id)).Should().ContainSingle("nothing was recorded over someone else's pending write");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Headline.Should().Be(headline, "and that write was never flushed");
    }

    // ---- S-1 / W-B: each hook in its own scope, pinned to the release's exercise and that exercise's organization ----

    [Fact]
    public async Task EachHook_RunsInItsOwnScope_PinnedToTheReleasesExerciseAndOrganization_NeverThePublishsDbContext()
    {
        var sink = new ScopeSink();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddSingleton(sink);
            services.AddScoped<IReleaseReactionHook, ScopeProbeHook>();
        });
        var first = await world.CreateAsync();
        var second = await world.CreateAsync();
        var exerciseOrg = await MoveExerciseToANewOrganizationAsync(world);

        PulseDbContext publishDb;
        using (var scope = world.Press.InA())
        {
            publishDb = scope.Db;
            var publisher = scope.Services.GetRequiredService<ReleasePublishService>();
            (await publisher.PublishAsync(Author, Guid.Parse(first.Id), new ReleasePublishRequest { Confirmed = true, Version = first.Version }))
                .Outcome.Should().Be(ReleasePublishOutcome.Ok);
            (await publisher.PublishAsync(Author, Guid.Parse(second.Id), new ReleasePublishRequest { Confirmed = true, Version = second.Version }))
                .Outcome.Should().Be(ReleasePublishOutcome.Ok);
        }

        sink.Calls.Should().HaveCount(2);
        sink.Calls.Should().OnlyContain(c => !ReferenceEquals(c.Db, publishDb), "a hook never shares the publish's PulseDbContext");
        sink.Calls.Should().OnlyContain(c => c.ExerciseId == world.ExerciseId, "the hook's scope is pinned to the release's exercise");
        sink.Calls.Should().OnlyContain(
            c => c.OrganizationId == exerciseOrg,
            "the hook's scope is pinned to the exercise's own organization, read from its row, not the harness's default tenant");
        ReferenceEquals(sink.Calls[0].Hook, sink.Calls[1].Hook).Should().BeFalse("a scoped hook is fresh per release");
    }

    // ---- S-a: a hook whose constructor throws skips only itself ----

    [Fact]
    public async Task AHookWhoseConstructorThrows_IsSkippedAlone_TheOthersStillRunInTheirPinnedScopes()
    {
        var sink = new ScopeSink();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddSingleton(sink);
            services.AddScoped<IReleaseReactionHook, ScopeProbeHook>();
            services.AddScoped<IReleaseReactionHook, ThrowingConstructorHook>();
            services.AddScoped<IReleaseReactionHook>(provider => new ScopeProbeHook(
                sink,
                provider.GetRequiredService<PulseDbContext>(),
                provider.GetRequiredService<IExerciseContext>(),
                provider.GetRequiredService<IOrganizationContext>()));
        });
        var draft = await world.CreateAsync();
        var exerciseOrg = await MoveExerciseToANewOrganizationAsync(world);

        using (var scope = world.Press.InA())
        {
            (await scope.Services.GetRequiredService<ReleasePublishService>()
                .PublishAsync(Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version }))
                .Outcome.Should().Be(ReleasePublishOutcome.Ok, "a throwing hook never fails the publish");
        }

        sink.Calls.Should().HaveCount(2, "the type-registered and the factory-registered hooks both ran; only the throwing one was lost");
        sink.Calls.Should().OnlyContain(c => c.ExerciseId == world.ExerciseId && c.OrganizationId == exerciseOrg, "each still in its pinned scope");
        (await world.Press.Funnel.ItemAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
    }

    // ---- S-2: soft-deleted releases stay in the record, inside the scope ----

    [Fact]
    public async Task ASoftDeletedRelease_StaysInTheReadModel_FlaggedDeleted_AndOnlyInItsOwnExercise()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var kept = await world.CreateAsync();
        var deleted = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.SoftDeleteAsync(Guid.Parse(deleted.Id), FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        using (var scope = world.Press.InA())
        {
            var list = (await Evaluation(scope).ListAsync()).Value!.Releases;
            list.Select(r => (r.ReleaseId, r.Deleted)).Should().BeEquivalentTo(new[] { (kept.Id, false), (deleted.Id, true) });
            (await Evaluation(scope).GetAsync(Guid.Parse(deleted.Id))).Value!.Release.Deleted.Should().BeTrue();
        }

        using (var scope = world.Press.In(world.Press.OtherExerciseId))
        {
            (await Evaluation(scope).ListAsync()).Value!.Releases.Should().BeEmpty("A's deleted release is still A's (XC-001)");
            (await Evaluation(scope).GetAsync(Guid.Parse(deleted.Id))).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound);
            (await scope.Db.ContentItems.IgnoreQueryFilters().AnyAsync(c => c.Id == Guid.Parse(deleted.Id)))
                .Should().BeTrue("the row exists: B's zero is the scope closing the door");
        }

        using (var scope = world.Press.In(Guid.Empty))
        {
            (await Evaluation(scope).ListAsync()).Outcome.Should().Be(ReleaseEvaluationOutcome.Unauthorized, "an unset scope fails closed");
        }
    }

    // ---- S-3 / W-A: reader-session views and shared read-only observer views, each counted apart ----

    [Fact]
    public async Task ReaderViews_AndObserverViews_AreCountedApart_ByTheServersSessionKind_NeverTheClientsFields()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var observer1 = SessionRow("readonly", world.ExerciseId);
        var observer2 = SessionRow("readonly", world.ExerciseId);
        var participant = SessionRow("participant", world.ExerciseId);
        var staff = SessionRow("staff", world.ExerciseId);
        var otherExerciseObserver = SessionRow("readonly", world.Press.OtherExerciseId);
        using (var scope = world.Press.InA())
        {
            scope.Db.Sessions.AddRange(observer1, observer2, participant, staff, otherExerciseObserver);
            scope.Db.TelemetryEvents.AddRange(
                View(world.ExerciseId, draft.Id, "participant"),
                View(world.ExerciseId, draft.Id, "participant"),
                // Read-only observers, as the ingest stores them: actor.kind rewritten to system, actor.sessionId stamped with
                // the persisted readonly session. The payload's sessionLevel flag is the client's and is not what decides.
                View(world.ExerciseId, draft.Id, "system", ObserverPayload, observer1.Id.ToString()),
                View(world.ExerciseId, draft.Id, "system", sessionId: observer1.Id.ToString()),
                View(world.ExerciseId, draft.Id, "system", "{\"kind\":\"release\",\"sessionLevel\":false}", observer2.Id.ToString()),
                // W-2's forgery: a PARTICIPANT session posting kind system with sessionLevel true (the ingest stamps its own
                // session id, so it still names the participant session).
                View(world.ExerciseId, draft.Id, "system", ObserverPayload, participant.Id.ToString()),
                // Not observers either: a staff session; a readonly session bound to another exercise; an unknown session; no
                // session at all; and staff, engine and persona rows even on a real observer session.
                View(world.ExerciseId, draft.Id, "system", ObserverPayload, staff.Id.ToString()),
                View(world.ExerciseId, draft.Id, "system", ObserverPayload, otherExerciseObserver.Id.ToString()),
                View(world.ExerciseId, draft.Id, "system", ObserverPayload),
                View(world.ExerciseId, draft.Id, "system", ObserverPayload, sessionId: null),
                View(world.ExerciseId, draft.Id, "staff", ObserverPayload, observer1.Id.ToString()),
                View(world.ExerciseId, draft.Id, "engine", ObserverPayload, observer1.Id.ToString()),
                View(world.ExerciseId, draft.Id, "persona", ObserverPayload, observer1.Id.ToString()),
                // Another exercise's observer of the same id: never A's (XC-001).
                View(world.Press.OtherExerciseId, draft.Id, "system", ObserverPayload, otherExerciseObserver.Id.ToString()));
            await scope.Db.SaveChangesAsync();
        }

        var views = (await ReleaseAsync(world)).Views;
        views.SessionViews.Should().Be(2, "only participant actors are reader sessions");
        views.ObserverSessionViews.Should().Be(
            3,
            "a row is an observer's only when its stamped session is a readonly session of this exercise; a participant claiming "
            + "system and sessionLevel is not one, and staff, engine and persona rows are neither");
    }

    // ---- helpers ----

    private static async Task UnpairNewsroomAsync(ReleaseAuthorWorld world)
    {
        using var scope = world.Press.InA();
        var newsroom = await scope.Db.Outlets.SingleAsync(o => o.ChannelId == ChannelVocabulary.Press && o.PairedPersonaId == world.Org);
        newsroom.PairedPersonaId = null;
        await scope.Db.SaveChangesAsync();
    }

    private static async Task<JsonObject> OutcomeAsync(ReleaseAuthorWorld world, string id) =>
        JsonNode.Parse((await OutcomesAsync(world, id)).Should().ContainSingle().Subject.Payload!)!.AsObject();

    private static async Task<List<TelemetryEvent>> OutcomesAsync(ReleaseAuthorWorld world, string id) =>
        (await world.Press.Funnel.EventsAsync())
            .Where(e => e.EventType == PressTelemetry.CrossPostOutcomeEventType && e.Target!.EntityId == id)
            .ToList();

    private static async Task<ReleaseEvaluationDto> ReleaseAsync(ReleaseAuthorWorld world)
    {
        using var scope = world.Press.InA();
        return (await Evaluation(scope).ListAsync()).Value!.Releases.Should().ContainSingle().Subject;
    }

    private static ReleaseEvaluationService Evaluation(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<ReleaseEvaluationService>();

    private static PressReleaseObserver Observer(FunnelHarness.Scope scope) =>
        scope.Services.GetServices<IContentPublishedObserver>().OfType<PressReleaseObserver>().Single();

    private static async Task<T> WithPublisher<T>(ReleaseAuthorWorld world, Func<ReleasePublishService, Task<T>> call)
    {
        using var scope = world.Press.InA();
        return await call(scope.Services.GetRequiredService<ReleasePublishService>());
    }

    private static Session SessionRow(string kind, Guid exerciseId)
    {
        var id = Guid.NewGuid();
        return new Session
        {
            Id = id,
            TokenHash = $"hash-{id:N}",
            Kind = kind,
            ExerciseId = exerciseId,
            PrincipalId = $"principal-{id:N}",
            Role = kind == "staff" ? "controller" : "participant",
            ActingHumanId = $"human-{id:N}",
            IsReadOnly = kind == "readonly",
            IssuedAt = FunnelHarness.WallStart,
            ExpiresAt = FunnelHarness.WallStart.AddHours(8),
        };
    }

    private const string ObserverPayload = "{\"kind\":\"release\",\"sessionLevel\":true}";

    /// <summary>
    /// Moves exercise A to a fresh organization (only its row: the harness's request scopes keep the default tenant), so a
    /// hook scope's organization can only match it by being pinned from the exercise's row.
    /// </summary>
    private static async Task<Guid> MoveExerciseToANewOrganizationAsync(ReleaseAuthorWorld world)
    {
        var organizationId = Guid.NewGuid();
        using var scope = world.Press.InA();
        var exercise = await scope.Db.Exercises.SingleAsync(e => e.Id == world.ExerciseId);
        exercise.OrganizationId = organizationId;
        await scope.Db.SaveChangesAsync();
        return organizationId;
    }

    private static TelemetryEvent View(
        Guid exerciseId, string itemId, string actorKind, string payload = "{\"kind\":\"release\"}", string? sessionId = "default") => new()
    {
        EventId = Guid.NewGuid().ToString(),
        ExerciseId = exerciseId,
        EventType = "article_view",
        Channel = ChannelVocabulary.Press,
        Actor = actorKind == "participant"
            ? new TelemetryActor { Kind = actorKind, ParticipantId = $"acct-{Guid.NewGuid():N}" }
            : new TelemetryActor
            {
                Kind = actorKind,
                SessionId = sessionId == "default" ? Guid.NewGuid().ToString() : sessionId,
                // The envelope guard needs a reach key: a session-less row carries a participant id instead.
                ParticipantId = string.IsNullOrEmpty(sessionId) ? $"acct-{Guid.NewGuid():N}" : null,
                PersonaId = Guid.NewGuid().ToString(),
            },
        WallClockTime = FunnelHarness.WallStart,
        ScenarioTime = FunnelHarness.ScenarioStart,
        TimeZone = "UTC",
        Target = new TelemetryTarget { EntityType = "content_item", EntityId = itemId },
        Payload = payload,
        EmittedAt = FunnelHarness.WallStart,
    };

    private sealed class ScopeSink
    {
        public List<(object Hook, PulseDbContext Db, Guid? ExerciseId, Guid? OrganizationId)> Calls { get; } = [];
    }

    private sealed class ScopeProbeHook(
        ScopeSink sink, PulseDbContext db, IExerciseContext exerciseContext, IOrganizationContext organizationContext) : IReleaseReactionHook
    {
        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default)
        {
            sink.Calls.Add((this, db, exerciseContext.CurrentExerciseId, organizationContext.CurrentOrganizationId));
            return Task.CompletedTask;
        }
    }

    private sealed class ThrowingConstructorHook : IReleaseReactionHook
    {
        public ThrowingConstructorHook() => throw new InvalidOperationException("a broken hook constructor");

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
    }
}
