namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Press-room story 04's ONE foundation edit: the opt-in <see cref="DraftUpdateOptions"/> on the funnel's draft update
/// (edit-revision coalescing and skipping an unchanged save). The default path (no options, or null) is pinned unchanged:
/// every update writes an <c>edit</c> revision and bumps the version, as the staff editors rely on. EF in-memory, no Docker.
/// </summary>
public sealed class DraftUpdateOptionsTests
{
    private static readonly DraftUpdateOptions Coalescing = new()
    {
        EditCoalescingWindow = TimeSpan.FromSeconds(60),
        SkipUnchanged = true,
    };

    [Fact]
    public async Task NoOptions_WritesAnEditRevisionOnEveryUpdate_EvenSecondsApart()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync();
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var first = await scope.Funnel.UpdateDraftAsync(id, harness.Request("Second") with { Version = 1 }, FunnelHarness.Controller);
        harness.Time.Advance(TimeSpan.FromSeconds(5));
        var second = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("Third") with { Version = first.Item!.Version }, FunnelHarness.Controller, options: null);
        harness.Time.Advance(TimeSpan.FromSeconds(5));
        var unchanged = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("Third") with { Version = second.Item!.Version }, FunnelHarness.Controller);

        unchanged.Outcome.Should().Be(ContentPublishOutcome.Ok);
        unchanged.Item!.Version.Should().Be(4, "without options an unchanged save still bumps the version (today's behaviour)");
        (await harness.RevisionsAsync(draft.Id)).Select(r => r.Kind).Should().Equal(
            ["edit", "edit", "edit"], "the default path writes one edit revision per update, never coalescing");
    }

    [Fact]
    public async Task Coalescing_SameHumanWithinTheWindow_SavesWithoutANewRevision()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var first = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("Shelters open", "release") with { Version = 1 }, FunnelHarness.Participant, Coalescing);
        harness.Time.Advance(TimeSpan.FromSeconds(20));
        var second = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("Shelters open tonight", "release") with { Version = first.Item!.Version }, FunnelHarness.Participant, Coalescing);

        first.Item!.RevisionLog.Should().ContainSingle("the first edit after create always writes a revision");
        second.Outcome.Should().Be(ContentPublishOutcome.Ok);
        second.Item!.Headline.Should().Be("Shelters open tonight", "the change is saved");
        second.Item.Version.Should().Be(first.Item.Version + 1, "the version still bumps");
        (await harness.RevisionsAsync(draft.Id)).Should().ContainSingle("a save 20 s after the last edit coalesces");
    }

    [Fact]
    public async Task Coalescing_AfterTheWindow_WritesTheNextRevision()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var first = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("A", "release") with { Version = 1 }, FunnelHarness.Participant, Coalescing);
        harness.Time.Advance(TimeSpan.FromSeconds(60));
        await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("B", "release") with { Version = first.Item!.Version }, FunnelHarness.Participant, Coalescing);

        (await harness.RevisionsAsync(draft.Id)).Should().HaveCount(2, "one revision per >= 60 s window");
    }

    [Fact]
    public async Task Coalescing_NeverFoldsAnotherHumansEdit()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var id = Guid.Parse(draft.Id);
        var orgMate = FunnelHarness.Participant with { ActingHumanId = "human-org-mate" };

        using var scope = harness.InA();
        var first = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request("A", "release") with { Version = 1 }, FunnelHarness.Participant, Coalescing);
        harness.Time.Advance(TimeSpan.FromSeconds(5));
        await scope.Funnel.UpdateDraftAsync(id, harness.Request("B", "release") with { Version = first.Item!.Version }, orgMate, Coalescing);

        (await harness.RevisionsAsync(draft.Id)).Select(r => r.ActingHumanId).Should().Equal(
            ["human-ptc", "human-org-mate"], "each human's edit is its own revision (COR-018 per-human evidence)");
    }

    [Fact]
    public async Task SkipUnchanged_WritesNothing_AndAStaleVersionIsStillAConflict()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var same = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request(kind: "release") with { Version = 1 }, FunnelHarness.Participant, Coalescing);
        var stale = await scope.Funnel.UpdateDraftAsync(
            id, harness.Request(kind: "release") with { Version = 0 }, FunnelHarness.Participant, Coalescing);

        same.Outcome.Should().Be(ContentPublishOutcome.Ok);
        same.Item!.Version.Should().Be(1, "an unchanged save bumps nothing");
        (await harness.RevisionsAsync(draft.Id)).Should().BeEmpty("an unchanged save writes no revision");
        stale.Outcome.Should().Be(ContentPublishOutcome.Conflict);
    }

    [Fact]
    public async Task ADefaultOptionsInstance_BehavesLikeNoOptions()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync();
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var first = await scope.Funnel.UpdateDraftAsync(id, harness.Request() with { Version = 1 }, FunnelHarness.Controller, new DraftUpdateOptions());
        await scope.Funnel.UpdateDraftAsync(
            id, harness.Request() with { Version = first.Item!.Version }, FunnelHarness.Controller, new DraftUpdateOptions());

        first.Item.Version.Should().Be(2);
        (await harness.RevisionsAsync(draft.Id)).Should().HaveCount(2);
    }

    [Fact]
    public async Task AcceptAttachedMedia_LetsAnOrgMateKeepAnotherHumansAttachedImage_ButNotAttachANewOne()
    {
        using var harness = FunnelHarness.Create();
        var authorImage = await ImageAsync(harness, uploadedBy: "human-ptc");
        var otherImage = await ImageAsync(harness, uploadedBy: "human-ptc");
        var orgMate = FunnelHarness.Participant with { ActingHumanId = "human-org-mate" };
        var withImage = harness.Request(kind: "release") with
        {
            Media = [new ContentMediaWriteRequest { MediaId = authorImage.ToString(), Alt = "Shelter entrance" }],
        };
        var draft = await harness.CreateAsync(FunnelHarness.Participant, withImage);
        var id = Guid.Parse(draft.Id);

        using var scope = harness.InA();
        var byDefault = await scope.Funnel.UpdateDraftAsync(id, withImage with { Headline = "B", Version = 1 }, orgMate);
        var accepted = await scope.Funnel.UpdateDraftAsync(
            id, withImage with { Headline = "B", Version = 1 }, orgMate, new DraftUpdateOptions { AcceptAttachedMedia = true });
        var newImage = await scope.Funnel.UpdateDraftAsync(
            id,
            withImage with
            {
                Headline = "C",
                Version = accepted.Item!.Version,
                Media = [.. withImage.Media, new ContentMediaWriteRequest { MediaId = otherImage.ToString(), Alt = "Map" }],
            },
            orgMate,
            new DraftUpdateOptions { AcceptAttachedMedia = true });

        byDefault.Errors.Should().Equal([ContentPublishService.MediaNotFoundMessage], "by default a participant attaches only their own uploads");
        accepted.Outcome.Should().Be(ContentPublishOutcome.Ok, "an image already on the draft may be kept by an org-mate");
        newImage.Errors.Should().Equal([ContentPublishService.MediaNotFoundMessage], "a NEW id must still be the caller's own upload");
    }

    [Fact]
    public async Task AcceptAttachedMedia_RejectsAnAttachmentAlreadyRemoved_AndAnotherExercisesMedia()
    {
        using var harness = FunnelHarness.Create();
        var authorImage = await ImageAsync(harness, uploadedBy: "human-ptc");
        var orgMate = FunnelHarness.Participant with { ActingHumanId = "human-org-mate" };
        var keep = new DraftUpdateOptions { AcceptAttachedMedia = true };
        var withImage = harness.Request(kind: "release") with
        {
            Media = [new ContentMediaWriteRequest { MediaId = authorImage.ToString(), Alt = "Shelter entrance" }],
        };
        var draft = await harness.CreateAsync(FunnelHarness.Participant, withImage);
        var id = Guid.Parse(draft.Id);

        Guid otherExerciseImage;
        using (var b = harness.In(harness.OtherExerciseId))
        {
            var asset = ChannelRows.MediaAsset(harness.OtherExerciseId);
            asset.UploadedByHumanId = "human-org-mate";
            b.Db.MediaAssets.Add(asset);
            await b.Db.SaveChangesAsync();
            otherExerciseImage = asset.Id;
        }

        using var scope = harness.InA();
        var removed = await scope.Funnel.UpdateDraftAsync(
            id, withImage with { Headline = "No image", Media = [], Version = 1 }, FunnelHarness.Participant);
        var reAdded = await scope.Funnel.UpdateDraftAsync(
            id, withImage with { Headline = "Image back", Version = removed.Item!.Version }, orgMate, keep);
        var crossExercise = await scope.Funnel.UpdateDraftAsync(
            id,
            withImage with
            {
                Headline = "Other exercise",
                Media = [new ContentMediaWriteRequest { MediaId = otherExerciseImage.ToString(), Alt = "Map" }],
                Version = removed.Item.Version,
            },
            orgMate,
            keep);

        removed.Outcome.Should().Be(ContentPublishOutcome.Ok);
        reAdded.Errors.Should().Equal(
            [ContentPublishService.MediaNotFoundMessage], "only media attached NOW may be kept; a removed attachment is new again");
        crossExercise.Errors.Should().Equal(
            [ContentPublishService.MediaNotFoundMessage], "another exercise's media is not found, whatever the option");
    }

    [Fact]
    public async Task Coalescing_NeverFoldsIntoALatestRevisionThatIsNotAnEdit()
    {
        using var harness = FunnelHarness.Create();
        var draft = await harness.CreateAsync(FunnelHarness.Participant, harness.Request(kind: "release"));
        var id = Guid.Parse(draft.Id);

        int version;
        using (var scope = harness.InA())
        {
            var first = await scope.Funnel.UpdateDraftAsync(
                id, harness.Request("Shelters open", "release") with { Version = 1 }, FunnelHarness.Participant, Coalescing);
            version = first.Item!.Version;

            // The latest revision becomes a non-edit one by the SAME human, inside the window (e.g. an update or a publish).
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == id);
            item.RevisionCount++;
            scope.Db.ContentItemRevisions.Add(new ContentItemRevision
            {
                Id = Guid.NewGuid(),
                ExerciseId = harness.ExerciseId,
                ContentItemId = id,
                Number = item.RevisionCount,
                Kind = ChannelVocabulary.RevisionUpdate,
                ScenarioTime = FunnelHarness.WallStart,
                WallClock = harness.Time.GetUtcNow(),
                ActingHumanId = FunnelHarness.Participant.ActingHumanId,
                Visible = true,
            });
            await scope.Db.SaveChangesAsync();
        }

        harness.Time.Advance(TimeSpan.FromSeconds(5));
        using (var scope = harness.InA())
        {
            var next = await scope.Funnel.UpdateDraftAsync(
                id, harness.Request("Shelters open tonight", "release") with { Version = version }, FunnelHarness.Participant, Coalescing);
            next.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", next.Errors));
        }

        (await harness.RevisionsAsync(draft.Id)).Select(r => r.Kind).Should().Equal(
            ["edit", "update", "edit"], "only an edit by the same human within the window absorbs the next edit");
    }

    private static async Task<Guid> ImageAsync(FunnelHarness harness, string uploadedBy)
    {
        using var scope = harness.InA();
        var asset = ChannelRows.MediaAsset(harness.ExerciseId);
        asset.UploadedByHumanId = uploadedBy;
        scope.Db.MediaAssets.Add(asset);
        await scope.Db.SaveChangesAsync();
        return asset.Id;
    }
}
