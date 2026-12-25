namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748): the evaluator read model over a seeded draft → edits → attach → embargo set/cancel → publish →
/// revise timeline (EF in-memory, the real <c>AddPress()</c>), with a fake audit reader for the approval-trail projection
/// (the real reader over story 06's events is <c>ReleaseApprovalAuditTests</c>). Covers the read model's fields (AC "Evaluator read model"), the edit timeline and the diff on demand (AC "Edit
/// timeline"), the join keys (AC "Latency joins"), session-level views (AC "Session-level labelling") and the service-side
/// isolation (AC "Isolation and role", the HTTP role gate is <c>PressEvaluationEndpointsSqlTests</c>).
/// </summary>
public sealed class ReleaseEvaluationServiceTests
{
    private const string Hedge = "Officials say more shelters may open if needed.";

    [Fact]
    public async Task TheReadModel_CarriesEveryAcField_InBothClocks()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;

        var list = await ListAsync(world.Press.InA());

        list.ApprovalsAvailable.Should().BeTrue("the default reader reads story 06's approval events");
        list.Releases.Single().Approvals.Should().BeEmpty("this release was never sent for approval");
        var release = list.Releases.Should().ContainSingle().Subject;
        var item = await world.Press.Funnel.ItemAsync(seeded.Id);

        release.ReleaseId.Should().Be(seeded.Id);
        release.OrgPersonaId.Should().Be(world.Org.ToString());
        release.OrgName.Should().Be(OrgName);
        release.Status.Should().Be(ChannelVocabulary.StatusPublished);
        release.InputPath.Should().Be(PressVocabulary.InputPathBoth, "a rich body and an attached PDF");

        release.FirstDraft.ScenarioTime.Should().Be(Iso(item.CreatedScenarioTime));
        release.FirstDraft.WallClock.Should().Be(Iso(item.CreatedWallClock), "staff DTO: wall time next to scenario time");
        release.Published!.ScenarioTime.Should().Be(Iso(item.PublishedScenarioTime!.Value));
        release.Published.WallClock.Should().Be(Iso(item.PublishedWallClock!.Value));
        release.FirstAttachment!.ScenarioTime.Should().Be(Iso(seeded.AttachedAt.Scenario), "the attach is its own edit revision (FU-9)");
        release.FirstAttachment.WallClock.Should().Be(Iso(seeded.AttachedAt.Wall));

        release.DraftToPublish!.ScenarioSec.Should().Be(
            (long)(item.PublishedScenarioTime!.Value - item.CreatedScenarioTime).TotalSeconds);
        release.DraftToPublish.WallSec.Should().Be((long)(item.PublishedWallClock!.Value - item.CreatedWallClock).TotalSeconds);
        release.AttachToPublish!.ScenarioSec.Should().Be(
            (long)(item.PublishedScenarioTime!.Value - seeded.AttachedAt.Scenario).TotalSeconds);
        release.AttachToPublish.ScenarioSec.Should().BeLessThan(release.DraftToPublish.ScenarioSec);

        release.RevisionCount.Should().Be(4);
        release.Revisions.Select(r => (r.Number, r.Kind, r.ActingHumanId)).Should().Equal(
            (1, "edit", Author), (2, "edit", Author), (3, "edit", OrgMate), (4, "update", Author));
        release.Revisions.Should().OnlyContain(r => r.At.ScenarioTime.Length > 0 && r.At.WallClock.Length > 0);

        release.Embargo.Select(e => (e.Kind, e.ActingHumanId)).Should().Equal(
            (ReleaseAuditKinds.EmbargoSet, Author), (ReleaseAuditKinds.EmbargoCancelled, OrgMate));
        release.Embargo.Should().OnlyContain(e => e.ScheduledScenarioTime == Iso(seeded.EmbargoAt));
        release.Embargo[1].ApproversNotified.Should().Be(0);
        release.Approvals.Should().BeEmpty();

        release.CrossPost.Requested.Should().BeTrue("the publish asked for a cross-post");
        release.CrossPost.Posted.Should().BeTrue("the paired post exists");

        release.Attribution.Should().BeEquivalentTo(
            [
                new { ActingHumanId = Author, DisplayName = "Jordan Alvarez", Actions = new[] { "drafted", "edited", "embargoed", "revised" } },
                new { ActingHumanId = OrgMate, DisplayName = "Sam Okafor", Actions = new[] { "edited", "embargoed", "published" } },
            ],
            o => o.WithStrictOrdering(),
            "every human behind the shared org handle, and what each did (COR-018)");

        release.JoinKeys.ReleaseId.Should().Be(seeded.Id);
        release.JoinKeys.OrgPersonaId.Should().Be(world.Org.ToString());
        release.JoinKeys.PublishedScenarioTime.Should().Be(release.Published.ScenarioTime);
        release.JoinKeys.ApprovalLatencySec.Should().BeNull("no approval");
        release.JoinKeys.InjectId.Should().BeNull("no inject drove this release");
    }

    [Fact]
    public async Task TheEditTimeline_SaysWhatChanged_AndTheHedgeWasAddedInRevision3()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;

        ReleaseEvaluationDetailDto detail;
        using (var scope = world.Press.InA())
        {
            var result = await Service(scope).GetAsync(Guid.Parse(seeded.Id));
            result.Outcome.Should().Be(ReleaseEvaluationOutcome.Ok);
            detail = result.Value!;
        }

        detail.Release.ReleaseId.Should().Be(seeded.Id);
        detail.Timeline.Should().HaveCount(4);
        detail.Timeline[0].Change.ChangedFields.Should().Contain("headline").And.NotContain("slug", "the slug follows the headline");
        detail.Timeline[1].Change.ChangedFields.Should().Contain("document").And.Contain("inputPath")
            .And.NotContain("media", "the attachment row is derived from payload.document (#1032), already reported");
        detail.Timeline[1].Change.TextLengthDelta.Should().Be(0, "attaching a PDF changes no body text");

        var hedge = detail.Timeline[2];
        hedge.ActingHumanId.Should().Be(OrgMate);
        hedge.Change.ChangedFields.Should().Contain("bodyHtml");
        hedge.Change.TextLengthDelta.Should().Be(Hedge.Length + 1, "the hedge sentence (and its separating space) was added");
        hedge.Change.TextLengthAfter.Should().Be(hedge.Change.TextLengthBefore + hedge.Change.TextLengthDelta);

        var update = detail.Timeline[3];
        update.Kind.Should().Be("update");
        update.Visible.Should().BeTrue();
        update.Note.Should().Be("Added the third shelter address.");
        update.Change.ChangedFields.Should().Contain("bodyHtml", "the last revision is compared with the release as it is now");

        using (var scope = world.Press.InA())
        {
            var diff = (await Service(scope).GetRevisionAsync(Guid.Parse(seeded.Id), 3)).Value!;
            diff.Number.Should().Be(3);
            diff.ActingHumanId.Should().Be(OrgMate);
            diff.Before["bodyHtml"]!.GetValue<string>().Should().NotContain(Hedge);
            diff.After["bodyHtml"]!.GetValue<string>().Should().Contain(Hedge, "the full snapshot diff on demand");
            diff.Change.Should().BeEquivalentTo(hedge.Change);

            var last = (await Service(scope).GetRevisionAsync(Guid.Parse(seeded.Id), 4)).Value!;
            last.After["headline"]!.GetValue<string>().Should().Be((await world.Press.Funnel.ItemAsync(seeded.Id)).Headline);
            last.Change.Should().BeEquivalentTo(update.Change);
        }
    }

    [Fact]
    public async Task Views_AreLabelledSessionLevel_AndCountOnlyThisReleasesViews()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;
        using (var scope = world.Press.InA())
        {
            scope.Db.TelemetryEvents.AddRange(View(world.ExerciseId, seeded.Id), View(world.ExerciseId, seeded.Id), View(world.ExerciseId, Guid.NewGuid().ToString()));
            await scope.Db.SaveChangesAsync();
        }

        var views = (await ListAsync(world.Press.InA())).Releases.Single().Views;

        views.Level.Should().Be("session", "NWS-030/EVL-012: a view is session-level evidence, not a person");
        views.Label.Should().Contain("not per person");
        views.SessionViews.Should().Be(2);
    }

    [Fact]
    public async Task Views_InAnotherExercise_ThatNameThisReleasesId_AreNotCounted()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;
        using (var scope = world.Press.InA())
        {
            scope.Db.TelemetryEvents.AddRange(View(world.ExerciseId, seeded.Id), View(world.ExerciseId, seeded.Id));
            await scope.Db.SaveChangesAsync();
        }

        // Exercise B's row targets A's release id: an id is not a scope, so it must never inflate A's count (XC-001).
        using (var scope = world.Press.In(world.Press.OtherExerciseId))
        {
            scope.Db.TelemetryEvents.Add(View(world.Press.OtherExerciseId, seeded.Id));
            await scope.Db.SaveChangesAsync();
        }

        (await ListAsync(world.Press.InA())).Releases.Single().Views.SessionViews.Should().Be(
            2, "only exercise A's two views of its own release count; B's view naming the same id is filtered out");
    }

    [Fact]
    public async Task TheJoinKeys_CarryTheInjectId_TheReleaseWasPublishedFor()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;
        var inject = Guid.NewGuid();
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(c => c.Id == Guid.Parse(seeded.Id));
            item.InjectId = inject;
            await scope.Db.SaveChangesAsync();
        }

        (await ListAsync(world.Press.InA())).Releases.Single().JoinKeys.InjectId.Should().Be(
            inject.ToString(), "E10 joins a release to the inject timeline on ContentItem.InjectId (S-5)");
    }

    [Fact]
    public async Task Approvals_FromTheAuditSeam_CarryLatencies_AndTheJoinKeysKeepApprovalLatencySeparate()
    {
        var reader = new FakeAuditReader();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services => services.Replace(
            ServiceDescriptor.Scoped<IReleaseAuditReader>(_ => reader)));
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var approval = Guid.NewGuid();
        var t0 = FunnelHarness.ScenarioStart;
        reader.Trails[id] = new ReleaseAuditTrail(
            [],
            [
                new(ReleaseAuditKinds.ApprovalRequested, approval, t0, t0, Author, null, 0, null),
                new(ReleaseAuditKinds.ApprovalReturned, approval, t0.AddMinutes(5), t0.AddMinutes(5), "human-approver", "human-approver", 300, 42),
                new(ReleaseAuditKinds.ApprovalRequested, approval, t0.AddMinutes(9), t0.AddMinutes(9), Author, null, 0, null),
                new(ReleaseAuditKinds.ApprovalApproved, approval, t0.AddMinutes(12), t0.AddMinutes(12), "human-approver", "human-approver", 180, null),
            ]);

        var list = await ListAsync(world.Press.InA());

        list.ApprovalsAvailable.Should().BeTrue();
        var release = list.Releases.Single();
        release.Approvals.Select(a => (a.Kind, a.LatencySec)).Should().Equal(
            ("requested", 0d), ("returned", 300d), ("requested", 0d), ("approved", 180d));
        release.Approvals[1].NoteLength.Should().Be(42, "the note length, never the note");
        release.Approvals.Should().OnlyContain(a => a.ApprovalId == approval.ToString() && a.At.WallClock.Length > 0);
        release.JoinKeys.ApprovalLatencySec.Should().Be(180, "the approving decision's latency, separately (EVL-010)");
        release.Attribution.Single(a => a.ActingHumanId == "human-approver").Actions.Should().Equal("approval");
        release.Attribution.Single(a => a.ActingHumanId == Author).Actions.Should().Contain("approval");
    }

    [Fact]
    public async Task TheApprovalLatencyJoinKey_IsTheLatestApprovingDecisions_WhenThereAreSeveral()
    {
        var reader = new FakeAuditReader();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services => services.Replace(
            ServiceDescriptor.Scoped<IReleaseAuditReader>(_ => reader)));
        var draft = await world.CreateAsync();
        var id = Guid.Parse(draft.Id);
        var (first, second) = (Guid.NewGuid(), Guid.NewGuid());
        var t0 = FunnelHarness.ScenarioStart;
        reader.Trails[id] = new ReleaseAuditTrail(
            [],
            [
                new(ReleaseAuditKinds.ApprovalRequested, first, t0, t0, Author, null, 0, null),
                new(ReleaseAuditKinds.ApprovalApproved, first, t0.AddMinutes(10), t0.AddMinutes(10), "human-approver", "human-approver", 600, null),
                new(ReleaseAuditKinds.ApprovalRequested, second, t0.AddMinutes(30), t0.AddMinutes(30), Author, null, 0, null),
                new(ReleaseAuditKinds.ApprovalApproved, second, t0.AddMinutes(32), t0.AddMinutes(32), "human-approver", "human-approver", 120, null),
            ]);

        var release = (await ListAsync(world.Press.InA())).Releases.Single();

        release.JoinKeys.ApprovalLatencySec.Should().Be(120, "the latest approving decision's latency, never the first one's");
    }

    [Fact]
    public async Task TheApprovalLatencyJoinKey_IgnoresALaterReturn()
    {
        var t0 = FunnelHarness.ScenarioStart;
        var (first, second) = (Guid.NewGuid(), Guid.NewGuid());
        var latency = await LatencyJoinKeyAsync(
        [
            new(ReleaseAuditKinds.ApprovalRequested, first, t0, t0, Author, null, 0, null),
            new(ReleaseAuditKinds.ApprovalApproved, first, t0.AddMinutes(10), t0.AddMinutes(10), "human-approver", "human-approver", 600, null),
            new(ReleaseAuditKinds.ApprovalRequested, second, t0.AddMinutes(30), t0.AddMinutes(30), Author, null, 0, null),
            new(ReleaseAuditKinds.ApprovalReturned, second, t0.AddMinutes(31), t0.AddMinutes(31), "human-approver", "human-approver", 30, 12),
        ]);

        latency.Should().Be(600, "only an approving decision is the approval latency; a later return is not");
    }

    [Fact]
    public async Task TheApprovalLatencyJoinKey_IsNull_WhenNothingWasApproved()
    {
        var t0 = FunnelHarness.ScenarioStart;
        var only = Guid.NewGuid();
        var latency = await LatencyJoinKeyAsync(
        [
            new(ReleaseAuditKinds.ApprovalRequested, only, t0, t0, Author, null, 0, null),
            new(ReleaseAuditKinds.ApprovalReturned, only, t0.AddMinutes(1), t0.AddMinutes(1), "human-approver", "human-approver", 60, 12),
        ]);

        latency.Should().BeNull("a request that was only returned has no approval latency");
    }

    [Fact]
    public async Task ThePayloads_CarryNoAbsoluteUrl()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;

        string json;
        using (var scope = world.Press.InA())
        {
            json = JsonSerializer.Serialize(await Service(scope).ListAsync())
                + JsonSerializer.Serialize((await Service(scope).GetAsync(Guid.Parse(seeded.Id))).Value)
                + JsonSerializer.Serialize((await Service(scope).GetRevisionAsync(Guid.Parse(seeded.Id), 1)).Value);
        }

        json.Should().NotContain("http://").And.NotContain("https://", "FC-9.3: no absolute URL in any evaluator payload");
    }

    // ---- isolation (XC-001) ----

    [Fact]
    public async Task AnotherExercise_SeesNoneOfThisExercisesReleases_AndItsIdsAreTheBare404()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;
        var otherRelease = await SeedRawReleaseAsync(world, world.Press.OtherExerciseId);

        var a = await ListAsync(world.Press.InA());
        a.Releases.Select(r => r.ReleaseId).Should().Equal([seeded.Id], "exercise A sees only A's releases");

        var b = await ListAsync(world.Press.In(world.Press.OtherExerciseId));
        b.Releases.Select(r => r.ReleaseId).Should().Equal([otherRelease.ToString()], "exercise B sees only B's");

        using (var scope = world.Press.In(world.Press.OtherExerciseId))
        {
            var service = Service(scope);
            (await service.GetAsync(Guid.Parse(seeded.Id))).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound, "IDOR: another exercise's id");
            (await service.GetAsync(Guid.NewGuid())).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound, "the same answer as an unknown id");
            (await service.GetRevisionAsync(Guid.Parse(seeded.Id), 1)).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound);

            // The zero is the filter closing the door: the row and its revisions do exist.
            (await scope.Db.ContentItems.IgnoreQueryFilters().AnyAsync(i => i.Id == Guid.Parse(seeded.Id))).Should().BeTrue();
            (await scope.Db.ContentItemRevisions.IgnoreQueryFilters().CountAsync(r => r.ContentItemId == Guid.Parse(seeded.Id)))
                .Should().Be(4);
        }
    }

    [Fact]
    public async Task AnUnresolvedScope_FailsClosed_AndANonReleaseOrMissingRevisionIs404()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;
        var article = await world.Press.Funnel.CreateAsync();

        foreach (var scopeId in new Guid?[] { null, Guid.Empty })
        {
            using var scope = world.Press.In(scopeId);
            var service = Service(scope);
            (await service.ListAsync()).Outcome.Should().Be(ReleaseEvaluationOutcome.Unauthorized, "fail closed, never all exercises");
            (await service.GetAsync(Guid.Parse(seeded.Id))).Outcome.Should().Be(ReleaseEvaluationOutcome.Unauthorized);
            (await service.GetRevisionAsync(Guid.Parse(seeded.Id), 1)).Outcome.Should().Be(ReleaseEvaluationOutcome.Unauthorized);
        }

        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.GetAsync(Guid.Parse(article.Id))).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound, "an article is not a release");
            (await service.GetRevisionAsync(Guid.Parse(seeded.Id), 99)).Outcome.Should().Be(ReleaseEvaluationOutcome.NotFound);
            (await service.ListAsync()).Value!.Releases.Should().ContainSingle("articles are not listed");
        }
    }

    [Fact]
    public async Task TheDefaultAuditReader_ReadsOnlyItsOwnExercisesEmbargoEvents()
    {
        var seeded = await SeededAsync();
        using var world = seeded.World;

        using var scope = world.Press.In(world.Press.OtherExerciseId);
        var trails = await scope.Services.GetRequiredService<IReleaseAuditReader>().ReadAsync([Guid.Parse(seeded.Id)]);

        scope.Services.GetRequiredService<IReleaseAuditReader>().Should().BeOfType<TelemetryReleaseAuditReader>();
        trails.Should().BeEmpty("another exercise's embargo events are invisible (XC-001)");
    }

    // ---- the seeded world ----

    /// <summary>
    /// draft (Author) → rev 1 headline edit (Author) → rev 2 first attach (Author) → rev 3 the hedge (OrgMate) → embargo set
    /// (Author) → cancelled (OrgMate) → publish with cross-post (OrgMate) → rev 4 update (Author). Two minutes between steps.
    /// </summary>
    private static async Task<Seeded> SeededAsync()
    {
        var world = await ReleaseAuthorWorld.CreateAsync();
        var funnel = world.Press.Funnel;
        funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        const string body = "<p>Fulton County has opened three shelters.</p>";

        var draft = await world.CreateAsync(request: Write(world.Org, body: body));
        var id = draft.Id;

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        var v1 = Ok(await world.UpdateAsync(Author, id, Write(world.Org, headline: "Three shelters open in Fulton County", body: body, version: draft.Version)));

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        var document = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var v2 = Ok(await world.UpdateAsync(
            Author,
            id,
            Write(world.Org, headline: "Three shelters open in Fulton County", body: body, version: v1.Version) with { DocumentMediaId = document.ToString() }));
        var attached = (await funnel.RevisionsAsync(id)).Single(r => r.Number == 2);

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        var v3 = Ok(await world.UpdateAsync(
            OrgMate,
            id,
            Write(world.Org, headline: "Three shelters open in Fulton County", body: $"<p>Fulton County has opened three shelters. {Hedge}</p>", version: v2.Version)
                with { DocumentMediaId = document.ToString() }));

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        var embargoAt = FunnelHarness.ScenarioStart.AddHours(3);
        ReleaseActionResultDto scheduled;
        using (var scope = world.Press.InA())
        {
            scheduled = Ok(await Publisher(scope).ScheduleAsync(Author, Guid.Parse(id), new ReleaseScheduleRequest
            {
                Confirmed = true, Version = v3.Version, ScenarioTime = Iso(embargoAt),
            }));
        }

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        ReleaseActionResultDto cancelled;
        using (var scope = world.Press.InA())
        {
            cancelled = Ok(await Publisher(scope).UnscheduleAsync(
                OrgMate, Guid.Parse(id), new ReleaseUnscheduleRequest { Confirmed = true, Version = scheduled.Release.Version }));
        }

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        ReleaseActionResultDto published;
        using (var scope = world.Press.InA())
        {
            published = Ok(await Publisher(scope).PublishAsync(OrgMate, Guid.Parse(id), new ReleasePublishRequest
            {
                Confirmed = true, Version = cancelled.Release.Version, CrossPost = new ReleaseCrossPostRequest { Text = "Shelters are open." },
            }));
        }

        funnel.Time.Advance(TimeSpan.FromMinutes(2));
        using (var scope = world.Press.InA())
        {
            Ok(await Publisher(scope).ReviseAsync(Author, Guid.Parse(id), new ReleaseReviseRequest
            {
                Note = "Added the third shelter address.",
                Fields = Write(
                    world.Org,
                    headline: "Three shelters open in Fulton County",
                    body: $"<p>Fulton County has opened three shelters. {Hedge}</p><p>The third is at 12 Main St.</p>",
                    version: published.Release.Version) with { DocumentMediaId = document.ToString() },
            }));
        }

        return new Seeded(world, id, (attached.ScenarioTime, attached.WallClock), embargoAt);
    }

    private static async Task<Guid> SeedRawReleaseAsync(ReleaseAuthorWorld world, Guid exerciseId)
    {
        using var scope = world.Press.In(exerciseId);
        var item = ChannelRows.ContentItem(exerciseId, world.Press.Funnel.OtherOutletId, slug: "other-release");
        item.ChannelId = ChannelVocabulary.Press;
        item.Kind = ChannelVocabulary.KindRelease;
        scope.Db.ContentItems.Add(item);
        await scope.Db.SaveChangesAsync();
        return item.Id;
    }

    private static TelemetryEvent View(Guid exerciseId, string itemId) => new()
    {
        EventId = Guid.NewGuid().ToString(),
        ExerciseId = exerciseId,
        EventType = "article_view",
        Channel = ChannelVocabulary.Press,
        Actor = new TelemetryActor { Kind = "participant", ParticipantId = $"acct-{Guid.NewGuid():N}" },
        WallClockTime = FunnelHarness.WallStart,
        ScenarioTime = FunnelHarness.ScenarioStart,
        TimeZone = "UTC",
        Target = new TelemetryTarget { EntityType = "content_item", EntityId = itemId },
        Payload = "{\"kind\":\"release\"}",
        EmittedAt = FunnelHarness.WallStart,
    };

    private static ReleaseEvaluationService Service(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<ReleaseEvaluationService>();

    private static ReleasePublishService Publisher(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<ReleasePublishService>();

    private static async Task<ReleaseEvaluationListDto> ListAsync(FunnelHarness.Scope scope)
    {
        using (scope)
        {
            var result = await Service(scope).ListAsync();
            result.Outcome.Should().Be(ReleaseEvaluationOutcome.Ok);
            return result.Value!;
        }
    }

    /// <summary>One release whose audit trail is exactly <paramref name="approvals"/>; returns its approval-latency join key.</summary>
    private static async Task<double?> LatencyJoinKeyAsync(ReleaseApprovalEntry[] approvals)
    {
        var reader = new FakeAuditReader();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services => services.Replace(
            ServiceDescriptor.Scoped<IReleaseAuditReader>(_ => reader)));
        var draft = await world.CreateAsync();
        reader.Trails[Guid.Parse(draft.Id)] = new ReleaseAuditTrail([], approvals);
        return (await ListAsync(world.Press.InA())).Releases.Single().JoinKeys.ApprovalLatencySec;
    }

    private static ReleaseAuthorDto Ok(ReleaseAuthorResult<ReleaseAuthorDto> result)
    {
        result.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", result.Errors));
        return result.Value!;
    }

    private static ReleaseActionResultDto Ok(ReleasePublishResult<ReleaseActionResultDto> result)
    {
        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Value!;
    }

    private static string Iso(DateTimeOffset value) => value.ToString("O", CultureInfo.InvariantCulture);

    private sealed record Seeded(
        ReleaseAuthorWorld World, string Id, (DateTimeOffset Scenario, DateTimeOffset Wall) AttachedAt, DateTimeOffset EmbargoAt);

    private sealed class FakeAuditReader : IReleaseAuditReader
    {
        public Dictionary<Guid, ReleaseAuditTrail> Trails { get; } = [];

        public bool ApprovalsAvailable => true;

        public Task<IReadOnlyDictionary<Guid, ReleaseAuditTrail>> ReadAsync(
            IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default) =>
            Task.FromResult<IReadOnlyDictionary<Guid, ReleaseAuditTrail>>(
                Trails.Where(t => releaseIds.Contains(t.Key)).ToDictionary(t => t.Key, t => t.Value));
    }
}
