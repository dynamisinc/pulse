namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// The F04 funnel's payload-derived document attachment (press defect D-15-1; Tom's sign-off 2026-12-23: the funnel derives
/// the release attachment row from <c>payload.document</c>, for every writer), over the funnel's test <c>release</c>
/// descriptor with <see cref="TestKindDescriptor.PayloadDocument"/> set. That descriptor does NOT validate the id, so these
/// pin the funnel's OWN guard: exercise scope, <c>document</c> kind, the participant own-uploads rule, the slot cap, one row
/// in step on swap and detach, and nothing at all for a kind that does not derive.
/// </summary>
public sealed class PayloadDocumentDerivationTests
{
    private const string Uploader = "human-uploader";

    [Fact]
    public async Task AStaffWrite_DerivesOneAttachmentRow_FromAnyDocumentInTheExercise_AfterTheOtherMedia()
    {
        using var harness = Deriving();
        var image = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Image);
        var pdf = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);

        var created = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, pdf, image));

        (await RowsAsync(harness, created.Id)).Select(r => (r.MediaAssetId, r.Role)).Should().Equal(
            [(image, ChannelVocabulary.MediaRoleInline), (pdf, ChannelVocabulary.MediaRoleAttachment)],
            "a staff writer may attach any document in the exercise (the funnel's staff media rule), as the last row");
        created.Media.Should().Contain(m => m.Id == pdf.ToString() && m.Kind == MediaKinds.Document);
    }

    [Theory]
    [InlineData("other-exercise")]
    [InlineData("image")]
    [InlineData("unknown")]
    public async Task ADocumentIdThatDoesNotResolve_InScope_AsADocument_IsThe400_AndNoRow(string which)
    {
        using var harness = Deriving();
        var id = which switch
        {
            "other-exercise" => await AssetAsync(harness, harness.OtherExerciseId, MediaKinds.Document),
            "image" => await AssetAsync(harness, harness.ExerciseId, MediaKinds.Image),
            _ => Guid.NewGuid(),
        };

        using var scope = harness.InA();
        var result = await scope.Funnel.CreateDraftAsync(Release(harness, id), FunnelHarness.Controller);

        result.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        result.Errors.Should().Equal(ContentPublishService.MediaNotFoundMessage);
        (await scope.Db.ContentItems.CountAsync()).Should().Be(0);
        (await scope.Db.ContentItemMedia.IgnoreQueryFilters().CountAsync(r => r.MediaAssetId == id)).Should().Be(0, "never a row");
    }

    [Fact]
    public async Task AParticipant_GetsARowOnlyForTheirOwnUpload_AnotherHumansStaysPayloadOnly()
    {
        using var harness = Deriving();
        var own = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document, FunnelHarness.Participant.ActingHumanId!);
        var others = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document, Uploader);

        var mine = await harness.CreateAsync(FunnelHarness.Participant, Release(harness, own));
        var notMine = await harness.CreateAsync(FunnelHarness.Participant, Release(harness, others));

        (await RowsAsync(harness, mine.Id)).Should().ContainSingle(r => r.MediaAssetId == own);
        (await RowsAsync(harness, notMine.Id)).Should().BeEmpty("a participant never turns someone else's upload into a row");
        (await harness.ItemAsync(notMine.Id)).PayloadJson.Should().Contain(others.ToString(), "the payload keeps it");
    }

    [Fact]
    public async Task AnOptedInParticipant_MayKeepADocumentAlreadyARow_WhoeverUploadedIt()
    {
        using var harness = Deriving();
        var pdf = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document, Uploader);
        var created = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, pdf));

        using var scope = harness.InA();
        var kept = await scope.Funnel.UpdateDraftAsync(
            Guid.Parse(created.Id),
            Release(harness, pdf, headline: "Edited by a participant", version: created.Version),
            FunnelHarness.Participant,
            new DraftUpdateOptions { AcceptAttachedMedia = true });
        kept.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", kept.Errors));
        (await RowsAsync(harness, created.Id)).Should().ContainSingle(r => r.MediaAssetId == pdf, "an attached row may be kept");

        var notOptedIn = await scope.Funnel.UpdateDraftAsync(
            Guid.Parse(created.Id),
            Release(harness, pdf, headline: "Edited again", version: kept.Item!.Version),
            FunnelHarness.Participant,
            options: null);

        notOptedIn.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", notOptedIn.Errors));
        (await RowsAsync(harness, created.Id)).Should().BeEmpty(
            "without the opt-in, another human's document is never a participant's row (the funnel's own-uploads rule)");
    }

    [Fact]
    public async Task SwapAndDetach_KeepOneRowInStep_AndARoundTrippedDocumentEntryIsNeverADuplicate()
    {
        using var harness = Deriving();
        var first = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var second = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var created = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, first));
        using var scope = harness.InA();
        var id = Guid.Parse(created.Id);

        // A staff editor round-trips the item's media (the derived row included) while the payload swaps the PDF.
        var swap = Release(harness, second, version: created.Version) with
        {
            Media = [new ContentMediaWriteRequest { MediaId = first.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
        };
        var swapped = await scope.Funnel.UpdateDraftAsync(id, swap, FunnelHarness.Controller, options: null);
        swapped.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", swapped.Errors));
        (await RowsAsync(harness, created.Id)).Select(r => r.MediaAssetId).Should().Equal(
            [second], "the payload is the single source: the stale round-tripped row is dropped");

        var same = Release(harness, second, version: swapped.Item!.Version) with
        {
            Media = [new ContentMediaWriteRequest { MediaId = second.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
        };
        (await scope.Funnel.UpdateDraftAsync(id, same, FunnelHarness.Controller, options: null)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await RowsAsync(harness, created.Id)).Should().ContainSingle("the same document twice is one row");

        var current = await harness.ItemAsync(created.Id);
        var detach = Release(harness, null, version: current.Version) with
        {
            Media = [new ContentMediaWriteRequest { MediaId = second.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
        };
        (await scope.Funnel.UpdateDraftAsync(id, detach, FunnelHarness.Controller, options: null)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        (await RowsAsync(harness, created.Id)).Should().BeEmpty("no payload document, no row, whatever the media list sends");
    }

    [Fact]
    public async Task TheRevisionSnapshot_IsTheStateBeforeTheChange_AndARevisedPdfIsWhatThePermalinkGets()
    {
        using var harness = Deriving();
        var first = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var second = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var created = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, first));
        using var scope = harness.InA();
        var published = await scope.Funnel.PublishAsync(Guid.Parse(created.Id), null, FunnelHarness.Controller);
        published.Outcome.Should().Be(ContentPublishOutcome.Ok);

        var revised = await scope.Funnel.ReviseAsync(
            Guid.Parse(created.Id),
            new ReviseOptions { Kind = ChannelVocabulary.RevisionUpdate, Fields = Release(harness, second, version: published.Item!.Version) },
            FunnelHarness.Controller);

        revised.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", revised.Errors));
        (await RowsAsync(harness, created.Id)).Select(r => r.MediaAssetId).Should().Equal([second]);
        var snapshot = JsonNode.Parse((await harness.RevisionsAsync(created.Id)).Last().SnapshotJson)!;
        snapshot["media"]!.AsArray().Select(m => m!["mediaId"]!.GetValue<string>()).Should().Equal(
            [first.ToString()], "the revision snapshots the row as it was before the revise");
    }

    [Fact]
    public async Task TheSlotCap_IsThe400PastIt_ButAnItemWrittenBeforeTheRowExisted_KeepsItsPdfPayloadOnly()
    {
        using var harness = Deriving();
        var pdf = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var images = new List<Guid>();
        for (var i = 0; i < ContentPublishService.MaxMediaPerItem; i++)
        {
            images.Add(await AssetAsync(harness, harness.ExerciseId, MediaKinds.Image));
        }

        using var scope = harness.InA();
        var full = await scope.Funnel.CreateDraftAsync(Release(harness, pdf, [.. images]), FunnelHarness.Controller);
        full.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        full.Errors.Should().Equal(ContentPublishService.PayloadDocumentMediaLimitMessage);

        var fits = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, pdf, [.. images.Take(ContentPublishService.MaxMediaPerItem - 1)]));
        (await RowsAsync(harness, fits.Id)).Should().HaveCount(ContentPublishService.MaxMediaPerItem);

        // An item from before D-15-1: 20 images and the PDF in its payload alone.
        harness.Release.PayloadDocument = null;
        var legacy = await harness.CreateAsync(FunnelHarness.Controller, Release(harness, pdf, [.. images]));
        harness.Release.PayloadDocument = DocumentOf;
        var saved = await scope.Funnel.UpdateDraftAsync(
            Guid.Parse(legacy.Id), Release(harness, pdf, [.. images], "Edited", legacy.Version), FunnelHarness.Controller, options: null);

        saved.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", saved.Errors));
        (await RowsAsync(harness, legacy.Id)).Should().HaveCount(ContentPublishService.MaxMediaPerItem)
            .And.NotContain(r => r.MediaAssetId == pdf, "the save keeps the PDF payload-only rather than refuse it");
    }

    [Fact]
    public async Task AKindThatDoesNotDerive_GetsNoRow_AndItsMediaAreExactlyWhatItSends()
    {
        using var harness = FunnelHarness.Create();
        harness.Article.AllowedMediaKinds = new HashSet<string> { "image", "video", "document" };
        var pdf = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var other = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var request = harness.Request() with
        {
            Payload = new JsonObject { ["document"] = new JsonObject { ["mediaId"] = pdf.ToString() } },
            Media = [new ContentMediaWriteRequest { MediaId = other.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
        };

        var created = await harness.CreateAsync(FunnelHarness.Controller, request);

        (await RowsAsync(harness, created.Id)).Select(r => (r.MediaAssetId, r.Role)).Should().Equal(
            [(other, ChannelVocabulary.MediaRoleAttachment)],
            "a kind that does not derive keeps its media as sent and gets nothing from its payload");
    }

    [Fact]
    public async Task AMediaDocumentThePayloadDoesNotName_IsDroppedWithAWarning_ButARoundTrippedRowIsSilent()
    {
        using var harness = Deriving();
        var named = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var stray = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        using var scope = harness.InA();

        // An inject template that lists a PDF in media but names another (or none) in its payload.
        var created = await scope.Funnel.CreateDraftAsync(
            Release(harness, named) with
            {
                Media = [new ContentMediaWriteRequest { MediaId = stray.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
            },
            FunnelHarness.Controller);
        created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
        created.SideEffectWarnings.Should().Equal(ContentPublishService.PayloadDocumentIgnoredMediaMessage);
        (await RowsAsync(harness, created.Item!.Id)).Select(r => r.MediaAssetId).Should().Equal([named], "the payload alone decides");

        // The staff console round-trips the current row while detaching: expected, so no warning.
        var detached = await scope.Funnel.UpdateDraftAsync(
            Guid.Parse(created.Item.Id),
            Release(harness, null, version: created.Item.Version) with
            {
                Media = [new ContentMediaWriteRequest { MediaId = named.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
            },
            FunnelHarness.Controller,
            options: null);
        detached.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", detached.Errors));
        detached.SideEffectWarnings.Should().BeNull("a round-tripped attachment row is not puzzling, it is the console");
        (await RowsAsync(harness, created.Item.Id)).Should().BeEmpty();
    }

    [Theory]
    [InlineData("swap")]
    [InlineData("detach")]
    public async Task TheConsolesSecondSave_AfterASwapOrDetach_StillSendingTheOldRow_IsSilent_AndTheRowsStayRight(string edit)
    {
        using var harness = Deriving();
        var first = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        var second = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        using var scope = harness.InA();
        var created = await scope.Funnel.CreateDraftAsync(Release(harness, first), FunnelHarness.Controller);
        created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
        var id = Guid.Parse(created.Item!.Id);
        Guid? payload = edit == "swap" ? second : null;
        Guid[] expected = edit == "swap" ? [second] : [];

        // The console loaded the item with the first PDF's row and, after a save, updates only its version: both saves send it.
        var stale = new ContentMediaWriteRequest { MediaId = first.ToString(), Role = ChannelVocabulary.MediaRoleAttachment };
        var firstSave = await scope.Funnel.UpdateDraftAsync(
            id, Release(harness, payload, version: created.Item.Version) with { Media = [stale] }, FunnelHarness.Controller, options: null);
        firstSave.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", firstSave.Errors));
        firstSave.SideEffectWarnings.Should().BeNull("the first save round-trips the current row");
        (await RowsAsync(harness, created.Item.Id)).Select(r => r.MediaAssetId).Should().Equal(expected);

        var secondSave = await scope.Funnel.UpdateDraftAsync(
            id,
            Release(harness, payload, headline: "Shelters open.", version: firstSave.Item!.Version) with { Media = [stale] },
            FunnelHarness.Controller,
            options: null);

        secondSave.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", secondSave.Errors));
        secondSave.SideEffectWarnings.Should().BeNull("the old row was this item's own (now soft-deleted), so it is the console, not a stray PDF");
        (await RowsAsync(harness, created.Item.Id)).Select(r => r.MediaAssetId).Should().Equal(
            expected, "the stale entry is dropped again; the payload alone decides the row");
    }

    [Fact]
    public async Task ACreateWhoseMediaNamesItsOwnPayloadPdf_IsSilent_AndWritesOneRow()
    {
        using var harness = Deriving();
        var pdf = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        using var scope = harness.InA();

        var created = await scope.Funnel.CreateDraftAsync(
            Release(harness, pdf) with
            {
                Media = [new ContentMediaWriteRequest { MediaId = pdf.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
            },
            FunnelHarness.Controller);

        created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
        created.SideEffectWarnings.Should().BeNull("media naming the payload's own PDF agrees with it; there is no item row yet to excuse it");
        (await RowsAsync(harness, created.Item!.Id)).Select(r => r.MediaAssetId).Should().Equal([pdf], "one row, not two");
    }

    [Fact]
    public async Task ARefusedWrite_LeavesNoNote_ForTheNextChangeInTheSameScope()
    {
        using var harness = Deriving();
        var stray = await AssetAsync(harness, harness.ExerciseId, MediaKinds.Document);
        using var scope = harness.InA();

        // A stray PDF in media (which would be noted) with a payload document that does not resolve (the derivation's 400).
        var refused = await scope.Funnel.CreateDraftAsync(
            Release(harness, Guid.NewGuid()) with
            {
                Media = [new ContentMediaWriteRequest { MediaId = stray.ToString(), Role = ChannelVocabulary.MediaRoleAttachment }],
            },
            FunnelHarness.Controller);
        refused.Outcome.Should().Be(ContentPublishOutcome.Invalid);
        refused.Errors.Should().Equal(ContentPublishService.MediaNotFoundMessage);

        var next = await scope.Funnel.CreateDraftAsync(Release(harness, null, headline: "Roads reopen"), FunnelHarness.Controller);

        next.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", next.Errors));
        next.SideEffectWarnings.Should().BeNull("the refused write must not leave its note for a later change in the same scope");
    }

    [Fact]
    public void AKindThatDerivesItsDocument_MustAllowDocumentMedia_OrTheHostRefusesToStart()
    {
        var deriving = new TestKindDescriptor("release", "press", "plain") { PayloadDocument = DocumentOf };

        var act = () => ContentKindStartupCheck.Validate([deriving], new SanitizerProfileRegistry());

        act.Should().Throw<InvalidOperationException>().WithMessage("*'release'*payload document*'document'*");
        deriving.AllowedMediaKinds = new HashSet<string> { "image", "document" };
        act.Should().NotThrow("allowing document media satisfies the rule");
    }

    private static FunnelHarness Deriving()
    {
        var harness = FunnelHarness.Create();
        harness.Release.AllowedMediaKinds = new HashSet<string> { "image", "video", "document" };
        harness.Release.PayloadDocument = DocumentOf;
        return harness;
    }

    private static Guid? DocumentOf(JsonObject payload) =>
        Guid.TryParse(payload["document"]?["mediaId"]?.GetValue<string>(), out var id) ? id : null;

    private static ContentWriteRequest Release(
        FunnelHarness harness, Guid? document, Guid[]? images = null, string headline = "Shelters open", int version = 0) =>
        harness.Request(headline, "release") with
        {
            Payload = new JsonObject
            {
                ["document"] = document is { } id ? new JsonObject { ["mediaId"] = id.ToString() } : null,
            },
            Media = [.. (images ?? []).Select((image, i) => new ContentMediaWriteRequest
            {
                MediaId = image.ToString(),
                Role = ChannelVocabulary.MediaRoleInline,
                Alt = $"Image {i + 1}",
            })],
            Version = version,
        };

    private static ContentWriteRequest Release(FunnelHarness harness, Guid document, Guid image) =>
        Release(harness, document, [image]);

    private static async Task<Guid> AssetAsync(FunnelHarness harness, Guid exerciseId, string kind, string uploadedBy = Uploader)
    {
        using var scope = harness.In(exerciseId);
        var asset = ChannelRows.MediaAsset(exerciseId);
        asset.Kind = kind;
        asset.ContentType = kind == MediaKinds.Document ? "application/pdf" : "image/jpeg";
        asset.UploadedByHumanId = uploadedBy;
        scope.Db.MediaAssets.Add(asset);
        await scope.Db.SaveChangesAsync();
        return asset.Id;
    }

    private static async Task<List<ContentItemMedia>> RowsAsync(FunnelHarness harness, string id)
    {
        using var scope = harness.InA();
        var itemId = Guid.Parse(id);
        return await scope.Db.ContentItemMedia.AsNoTracking()
            .Where(r => r.ContentItemId == itemId)
            .OrderBy(r => r.SortOrder)
            .ToListAsync();
    }
}
