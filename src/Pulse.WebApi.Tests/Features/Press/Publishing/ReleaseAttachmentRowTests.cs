namespace Pulse.WebApi.Tests.Features.Press.Publishing;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.Press;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press defect D-15-1 (found by story 15's conformance suite): the release's PDF is also the funnel's <c>attachment</c>
/// media row, kept in step with <c>payload.document</c> through create, autosave, revise and detach, so the participant
/// permalink's <c>media[]</c> carries it (and signs it, like an image) once the release is PUBLISHED, and nothing before
/// that or after a retraction. EF in-memory over the real funnel and the real <c>AddPress()</c>; the signed URL and the
/// download headers are <see cref="ReleaseAttachmentEndpointsSqlTests"/>.
/// </summary>
public sealed class ReleaseAttachmentRowTests
{
    /// <summary>The funnel's slot cap with a PDF attached: its derived row takes one slot.</summary>
    private const int ImagesWithPdf = ContentPublishService.MaxMediaPerItem - 1;

    [Fact]
    public async Task Create_WithADocument_WritesOneAttachmentRow_AfterTheImages_AndTheAuthorViewCarriesIt()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var image = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, Author, "shelter.jpg");
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "statement.pdf");

        var created = await world.CreateAsync(request: Write(world.Org) with
        {
            Images = [new() { MediaId = image.ToString(), Alt = "Shelter entrance" }],
            DocumentMediaId = pdf.ToString(),
        });

        (await LiveRowsAsync(world, created.Id)).Select(r => (r.MediaAssetId, r.Role)).Should().Equal(
            [(image, ChannelVocabulary.MediaRoleInline), (pdf, ChannelVocabulary.MediaRoleAttachment)],
            "the PDF is the release's attachment row, after its images");
        created.Media.Select(m => (m.Id, m.Kind, m.Role)).Should().Equal(
            (image.ToString(), MediaKinds.Image, ChannelVocabulary.MediaRoleInline),
            (pdf.ToString(), MediaKinds.Document, ChannelVocabulary.MediaRoleAttachment));
        created.Payload.Document!.MediaId.Should().Be(pdf.ToString(), "the payload keeps the document's own record");
    }

    [Fact]
    public async Task APublishedRelease_ThePermalinkMediaCarriesTheDocument_ButADraftOrScheduledOneIsNotThere()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        var embargoed = await world.CreateAsync(request: Write(world.Org, headline: "Embargoed shelters") with { DocumentMediaId = pdf.ToString() });
        (await ScheduleAsync(world, embargoed.Id, embargoed.Version)).Outcome.Should().Be(ReleasePublishOutcome.Ok);

        // Draft and scheduled: the attachment row exists (IgnoreQueryFilters is not needed; it is live), yet the participant
        // read path is the one 404 for both, so nothing about the PDF is reachable.
        (await LiveRowsAsync(world, draft.Id)).Should().ContainSingle(r => r.MediaAssetId == pdf);
        (await LiveRowsAsync(world, embargoed.Id)).Should().ContainSingle(r => r.MediaAssetId == pdf);
        (await PermalinkAsync(world, draft.Id)).Outcome.Should().Be(ContentReadOutcome.NotFound, "a draft is never on the participant path");
        (await PermalinkAsync(world, embargoed.Id)).Outcome.Should().Be(ContentReadOutcome.NotFound, "nor is an embargoed release");

        (await PublishAsync(world, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Ok);

        var page = (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Media.Should().ContainSingle(m => m.Kind == MediaKinds.Document).Which.Should().BeEquivalentTo(
            new { Id = pdf.ToString(), Role = ChannelVocabulary.MediaRoleAttachment, ContentType = "application/pdf" },
            "AttachmentBlock reads the PDF's signed URL from the media entry matching payload.document.mediaId");
        page.Payload["document"]!["mediaId"]!.GetValue<string>().Should().Be(pdf.ToString());
    }

    [Fact]
    public async Task Autosave_DetachingOrSwappingTheDocument_KeepsTheAttachmentRowInStep()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var first = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "first.pdf");
        var second = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "second.pdf");
        var created = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = first.ToString() });

        var swapped = await world.UpdateAsync(
            Author, created.Id, Write(world.Org, version: created.Version) with { DocumentMediaId = second.ToString() });
        swapped.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", swapped.Errors));
        (await LiveRowsAsync(world, created.Id)).Select(r => r.MediaAssetId).Should().Equal([second], "the swap replaces the row");
        swapped.Value!.Media.Should().ContainSingle().Which.Id.Should().Be(second.ToString());

        var detached = await world.UpdateAsync(Author, created.Id, Write(world.Org, version: swapped.Value.Version));
        detached.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", detached.Errors));
        (await LiveRowsAsync(world, created.Id)).Should().BeEmpty("a missing documentMediaId detaches the row too");
        detached.Value!.Media.Should().BeEmpty();
        detached.Value.Payload.Document.Should().BeNull();
    }

    [Fact]
    public async Task AnOrgMate_KeepsTheAuthorsDocument_OnAnAutosave_AndItsRowStays()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var created = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });

        var kept = await world.UpdateAsync(
            OrgMate, created.Id, Write(world.Org, headline: "Shelters open", version: created.Version) with { DocumentMediaId = pdf.ToString() });

        kept.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", kept.Errors));
        (await LiveRowsAsync(world, created.Id)).Should().ContainSingle()
            .Which.Should().Match<ContentItemMedia>(r => r.MediaAssetId == pdf && r.Role == ChannelVocabulary.MediaRoleAttachment);
    }

    [Fact]
    public async Task AReleaseWrittenBeforeTheRowExisted_AnOrgMatesSaveIsNotRefused_AndTheUploadersSaveAddsTheRow()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var created = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        using (var scope = world.Press.InA())
        {
            // The shape every release had before D-15-1: the document in the payload, no media row.
            scope.Db.ContentItemMedia.RemoveRange(scope.Db.ContentItemMedia.Where(r => r.ContentItemId == Guid.Parse(created.Id)));
            await scope.Db.SaveChangesAsync();
        }

        var mates = await world.UpdateAsync(
            OrgMate, created.Id, Write(world.Org, headline: "Shelters open", version: created.Version) with { DocumentMediaId = pdf.ToString() });

        mates.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, "the funnel would refuse another human's unattached upload as a row");
        mates.Value!.Payload.Document!.MediaId.Should().Be(pdf.ToString(), "the payload keeps the document");
        (await LiveRowsAsync(world, created.Id)).Should().BeEmpty("the org-mate may not attach it as a new row");

        var authors = await world.UpdateAsync(
            Author, created.Id, Write(world.Org, headline: "Shelters open", version: mates.Value.Version) with { DocumentMediaId = pdf.ToString() });

        authors.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", authors.Errors));
        (await LiveRowsAsync(world, created.Id)).Should().ContainSingle(r => r.MediaAssetId == pdf, "the uploader's save attaches it");
    }

    [Fact]
    public async Task APublishedReleaseWrittenBeforeTheRowExisted_AnOrgMatesReviseDoesNotTurnThePdfIntoARow_ButTheUploadersDoes()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        var published = await PublishAsync(world, draft.Id, draft.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok);
        using (var scope = world.Press.InA())
        {
            // The shape every published release had before D-15-1: the document in the payload, no media row.
            scope.Db.ContentItemMedia.RemoveRange(scope.Db.ContentItemMedia.Where(r => r.ContentItemId == Guid.Parse(draft.Id)));
            await scope.Db.SaveChangesAsync();
        }

        var mates = await ReviseAsync(
            world,
            draft.Id,
            Write(world.Org, headline: "Shelters open; one more added", version: published.Value!.Release.Version) with { DocumentMediaId = pdf.ToString() },
            OrgMate);

        mates.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", mates.Errors));
        (await LiveRowsAsync(world, draft.Id)).Should().BeEmpty(
            "a participant's revise never turns another human's payload-only upload into a downloadable row");
        var page = (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Headline.Should().Be("Shelters open; one more added");
        page.Media.Should().NotContain(m => m.Kind == MediaKinds.Document, "readers get no download from the org-mate's revise");

        var authors = await ReviseAsync(
            world,
            draft.Id,
            Write(world.Org, headline: "Shelters open; two more added", version: mates.Value!.Release.Version) with { DocumentMediaId = pdf.ToString() });

        authors.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", authors.Errors));
        (await LiveRowsAsync(world, draft.Id)).Should().ContainSingle(r => r.MediaAssetId == pdf, "the uploader's revise attaches it");
    }

    [Fact]
    public async Task Revise_SwappingThenDetachingTheDocument_IsWhatReadersGet()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var first = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "first.pdf");
        var second = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "second.pdf");
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = first.ToString() });
        var published = await PublishAsync(world, draft.Id, draft.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok);

        var swapped = await ReviseAsync(
            world, draft.Id, Write(world.Org, version: published.Value!.Release.Version) with { DocumentMediaId = second.ToString() });
        swapped.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", swapped.Errors));
        var page = (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Media.Where(m => m.Kind == MediaKinds.Document).Select(m => m.Id).Should().Equal(
            [second.ToString()], "the revised PDF replaces the old one for readers");

        var detached = await ReviseAsync(world, draft.Id, Write(world.Org, version: swapped.Value!.Release.Version));
        detached.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", detached.Errors));
        page = (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Media.Should().NotContain(m => m.Kind == MediaKinds.Document, "a detached PDF is gone for readers");
        page.Payload["document"].Should().BeNull();
    }

    [Fact]
    public async Task ARetractedRelease_IsATombstone_WithNoMediaAtAll()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        (await PublishAsync(world, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Ok);
        using (var scope = world.Press.InA())
        {
            (await scope.Funnel.RetractAsync(Guid.Parse(draft.Id), FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentTombstoneDto>(
            "a retraction is the XC-010 tombstone: identity and the retraction instant, never media or a download URL");
    }

    [Fact]
    public async Task AnotherExercise_SeesNeitherTheRowNorThePermalink()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        (await PublishAsync(world, draft.Id, draft.Version)).Outcome.Should().Be(ReleasePublishOutcome.Ok);
        var (outletSlug, slug) = await SlugsAsync(world, draft.Id);

        using var other = world.Press.In(world.Press.OtherExerciseId);
        (await other.Db.ContentItemMedia.CountAsync(r => r.MediaAssetId == pdf)).Should().Be(0, "the row is exercise A's");
        (await other.Db.ContentItemMedia.IgnoreQueryFilters().CountAsync(r => r.MediaAssetId == pdf))
            .Should().Be(1, "so the zero is the filter closing the door");
        (await other.Services.GetRequiredService<ContentReadService>().GetPermalinkAsync(ChannelVocabulary.Press, outletSlug, slug))
            .Outcome.Should().Be(ContentReadOutcome.NotFound, "exercise B's reader never reaches exercise A's release");

        using var unscoped = world.Press.In(null);
        (await unscoped.Services.GetRequiredService<ContentReadService>().GetPermalinkAsync(ChannelVocabulary.Press, outletSlug, slug))
            .Outcome.Should().Be(ContentReadOutcome.ScopeUnresolved, "an unresolved scope fails closed");
    }

    [Fact]
    public async Task AnOrgMate_RevisingAPublishedRelease_KeepsTheAuthorsPdfRow_ForReaders()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var draft = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        var published = await PublishAsync(world, draft.Id, draft.Version);
        published.Outcome.Should().Be(ReleasePublishOutcome.Ok);

        var revised = await ReviseAsync(
            world,
            draft.Id,
            Write(world.Org, headline: "Shelters open; one more added", version: published.Value!.Release.Version) with { DocumentMediaId = pdf.ToString() },
            OrgMate);

        revised.Outcome.Should().Be(ReleasePublishOutcome.Ok, "an org-mate may keep the PDF another human attached");
        (await LiveRowsAsync(world, draft.Id)).Should().ContainSingle()
            .Which.Should().Match<ContentItemMedia>(r => r.MediaAssetId == pdf && r.Role == ChannelVocabulary.MediaRoleAttachment);
        var page = (await PermalinkAsync(world, draft.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Headline.Should().Be("Shelters open; one more added");
        page.Media.Should().ContainSingle(m => m.Kind == MediaKinds.Document).Which.Id.Should().Be(pdf.ToString());
    }

    // ---- every writer (Tom, 2026-12-23: the funnel derives the row from payload.document) ----

    [Fact]
    public async Task AStaffScheduledRelease_WithAPdf_IsOnThePermalinkOnlyOnceTheRunnerPublishesIt()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, "human-someone-else");
        var newsroom = await world.NewsroomOrProvisionAsync();
        string id;
        using (var scope = world.Press.InA())
        {
            var created = await scope.Funnel.CreateDraftAsync(StaffRelease(world, newsroom, pdf), FunnelHarness.Controller);
            created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
            id = created.Item!.Id;
            (await scope.Funnel.ScheduleAsync(
                Guid.Parse(id), FunnelHarness.ScenarioStart.AddMinutes(30).ToString("o", System.Globalization.CultureInfo.InvariantCulture), null, FunnelHarness.Controller))
                .Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        (await LiveRowsAsync(world, id)).Should().ContainSingle(r => r.MediaAssetId == pdf, "a staff writer may attach any document in the exercise");
        (await PermalinkAsync(world, id)).Outcome.Should().Be(ContentReadOutcome.NotFound, "scheduled: nothing on the participant path");

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 45);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var page = (await PermalinkAsync(world, id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Media.Should().ContainSingle(m => m.Kind == MediaKinds.Document).Which.Id.Should().Be(pdf.ToString());
    }

    [Theory]
    [InlineData("swap")]
    [InlineData("detach")]
    public async Task AStaffEditOfAScheduledReleasesPdf_IsWhatTheRunnerPublishes(string edit)
    {
        // The runner publishes WITHOUT PrepareAsync, so the row it serves is the one the last edit derived (Gate 1 W-1).
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var pdfA = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, "human-someone-else", "a.pdf");
        var pdfB = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, "human-someone-else", "b.pdf");
        var newsroom = await world.NewsroomOrProvisionAsync();
        string id;
        using (var scope = world.Press.InA())
        {
            var created = await scope.Funnel.CreateDraftAsync(StaffRelease(world, newsroom, pdfA), FunnelHarness.Controller);
            created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
            id = created.Item!.Id;
            var scheduled = await scope.Funnel.ScheduleAsync(
                Guid.Parse(id), FunnelHarness.ScenarioStart.AddMinutes(30).ToString("o", System.Globalization.CultureInfo.InvariantCulture), null, FunnelHarness.Controller);
            scheduled.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", scheduled.Errors));
            scheduled.Item!.Status.Should().Be(ChannelVocabulary.StatusScheduled);

            var write = StaffRelease(world, newsroom, edit == "swap" ? pdfB : null) with { Version = scheduled.Item.Version };
            var edited = await scope.Funnel.UpdateDraftAsync(Guid.Parse(id), write, FunnelHarness.Controller, options: null);
            edited.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", edited.Errors));
            edited.Item!.Status.Should().Be(ChannelVocabulary.StatusScheduled, "the edit keeps the embargo");
        }

        world.Press.Funnel.Clock.Jump(world.ExerciseId, 45);
        (await Runner(world).RunTickAsync()).Should().Be(1);

        var page = (await PermalinkAsync(world, id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        var documents = page.Media.Where(m => m.Kind == MediaKinds.Document).Select(m => m.Id).ToList();
        if (edit == "swap")
        {
            documents.Should().Equal([pdfB.ToString()], "the PDF swapped while scheduled is the one published");
        }
        else
        {
            documents.Should().BeEmpty("a PDF detached while scheduled is not published");
        }
    }

    [Theory]
    [InlineData(ChannelVocabulary.OriginEngine)]
    [InlineData(ChannelVocabulary.OriginInject)]
    public async Task AnEngineOrInjectRelease_WithAPdf_GetsTheRowToo(string origin)
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, "human-someone-else");
        var newsroom = await world.NewsroomOrProvisionAsync();
        var writer = new ContentCaller
        {
            Origin = origin,
            ActingHumanId = "human-authorizer",
            InjectId = origin == ChannelVocabulary.OriginInject ? Guid.NewGuid() : null,
        };
        using var scope = world.Press.InA();

        var created = await scope.Funnel.CreateDraftAsync(StaffRelease(world, newsroom, pdf), writer);
        created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
        created.Item!.Media.Should().ContainSingle(m => m.Id == pdf.ToString(), "a non-participant writer may attach any document in the exercise");

        // An engine draft is published by staff (the funnel's rule); the row is already there from the draft write.
        var published = await scope.Funnel.PublishAsync(Guid.Parse(created.Item.Id), null, FunnelHarness.Controller);
        published.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", published.Errors));

        var page = (await PermalinkAsync(world, created.Item.Id)).Value.Should().BeOfType<ChannelContentDto>().Subject;
        page.Media.Should().ContainSingle(m => m.Kind == MediaKinds.Document).Which.Id.Should().Be(pdf.ToString());
    }

    // ---- Gate 1 W-2: the PDF's row takes one of the funnel's MaxMediaPerItem slots ----

    [Fact]
    public async Task Create_APdfWithMoreThan19Images_IsTheReadable400_AndNothingIsWritten_But19Fit()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var images = await ImagesAsync(world, ContentPublishService.MaxMediaPerItem);

        using (var scope = world.Press.InA())
        {
            var refused = await Service(scope).CreateAsync(Author, Write(world.Org) with
            {
                Images = Entries(images),
                DocumentMediaId = pdf.ToString(),
            });
            refused.Outcome.Should().Be(ReleaseAuthorOutcome.Invalid);
            refused.Errors.Should().Equal(ContentPublishService.PayloadDocumentMediaLimitMessage);
            ContentPublishService.PayloadDocumentMediaLimitMessage.Should().Contain("19", "the 400 names the limit");
            (await scope.Db.ContentItems.CountAsync()).Should().Be(0, "the limit is checked before anything is written");
        }

        var fits = await world.CreateAsync(request: Write(world.Org) with
        {
            Images = Entries(images.Take(ImagesWithPdf)),
            DocumentMediaId = pdf.ToString(),
        });
        (await LiveRowsAsync(world, fits.Id)).Should().HaveCount(ContentPublishService.MaxMediaPerItem)
            .And.ContainSingle(r => r.MediaAssetId == pdf && r.Role == ChannelVocabulary.MediaRoleAttachment);
    }

    [Fact]
    public async Task Autosave_PastTheImageLimitWithAPdf_IsTheReadable400_EitherWayRound()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var images = await ImagesAsync(world, ContentPublishService.MaxMediaPerItem);

        // A PDF and 19 images, then a 20th image.
        var withPdf = await world.CreateAsync(request: Write(world.Org) with
        {
            Images = Entries(images.Take(ImagesWithPdf)),
            DocumentMediaId = pdf.ToString(),
        });
        var oneMore = await world.UpdateAsync(Author, withPdf.Id, Write(world.Org, version: withPdf.Version) with
        {
            Images = Entries(images),
            DocumentMediaId = pdf.ToString(),
        });
        oneMore.Outcome.Should().Be(ReleaseAuthorOutcome.Invalid);
        oneMore.Errors.Should().Equal(ContentPublishService.PayloadDocumentMediaLimitMessage);

        // 20 images, then a PDF.
        var full = await world.CreateAsync(request: Write(world.Org) with { Images = Entries(images) });
        var attach = await world.UpdateAsync(Author, full.Id, Write(world.Org, version: full.Version) with
        {
            Images = Entries(images),
            DocumentMediaId = pdf.ToString(),
        });
        attach.Outcome.Should().Be(ReleaseAuthorOutcome.Invalid);
        attach.Errors.Should().Equal(ContentPublishService.PayloadDocumentMediaLimitMessage);
        (await LiveRowsAsync(world, full.Id)).Should().HaveCount(ContentPublishService.MaxMediaPerItem)
            .And.NotContain(r => r.MediaAssetId == pdf, "the refused attach wrote nothing");
    }

    [Fact]
    public async Task AnOlderReleaseWith20ImagesAndAPayloadPdf_TheUploadersSave_KeepsThePdfPayloadOnly()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var images = await ImagesAsync(world, ContentPublishService.MaxMediaPerItem);
        var created = await world.CreateAsync(request: Write(world.Org) with
        {
            Images = Entries(images.Take(ImagesWithPdf)),
            DocumentMediaId = pdf.ToString(),
        });
        using (var scope = world.Press.InA())
        {
            // The shape before D-15-1 (the document in the payload, no row) with all 20 slots taken by images.
            var itemId = Guid.Parse(created.Id);
            scope.Db.ContentItemMedia.RemoveRange(scope.Db.ContentItemMedia.Where(r => r.ContentItemId == itemId && r.MediaAssetId == pdf));
            scope.Db.ContentItemMedia.Add(new ContentItemMedia
            {
                Id = Guid.NewGuid(),
                ExerciseId = world.ExerciseId,
                ContentItemId = itemId,
                MediaAssetId = images[^1],
                Role = ChannelVocabulary.MediaRoleInline,
                SortOrder = ImagesWithPdf,
                Alt = "Image 20",
            });
            await scope.Db.SaveChangesAsync();
        }

        var saved = await world.UpdateAsync(Author, created.Id, Write(world.Org, headline: "Shelters open", version: created.Version) with
        {
            Images = Entries(images),
            DocumentMediaId = pdf.ToString(),
        });

        saved.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, "an autosave the human did nothing to cause is never refused");
        saved.Value!.Payload.Document!.MediaId.Should().Be(pdf.ToString(), "the PDF stays in the payload");
        var rows = await LiveRowsAsync(world, created.Id);
        rows.Should().HaveCount(ContentPublishService.MaxMediaPerItem).And.NotContain(r => r.MediaAssetId == pdf, "no slot is left for its row");
    }

    private static async Task<List<Guid>> ImagesAsync(ReleaseAuthorWorld world, int count)
    {
        var ids = new List<Guid>(count);
        for (var i = 0; i < count; i++)
        {
            ids.Add(await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, Author, $"image-{i + 1}.jpg"));
        }

        return ids;
    }

    private static List<ReleaseImageWriteDto> Entries(IEnumerable<Guid> images) =>
        [.. images.Select((id, i) => new ReleaseImageWriteDto { MediaId = id.ToString(), Alt = $"Image {i + 1}" })];

    private static ContentWriteRequest StaffRelease(ReleaseAuthorWorld world, Guid newsroom, Guid? pdf)
    {
        var payload = PressHarness.Payload(world.Org);
        payload["document"] = pdf is { } id ? new System.Text.Json.Nodes.JsonObject { ["mediaId"] = id.ToString() } : null;
        return new ContentWriteRequest
        {
            Kind = ChannelVocabulary.KindRelease,
            OutletId = newsroom.ToString(),
            Headline = "County opens two more shelters",
            BodyHtml = "<p>Two more shelters are open.</p>",
            Payload = payload,
        };
    }

    private static ContentScheduleRunner Runner(ReleaseAuthorWorld world) => new(
        world.Press.Funnel.ScopeFactory,
        new PauseTierRegistry(world.Press.Funnel.Clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
        world.Press.Funnel.Clock,
        world.Press.Funnel.Time,
        new ContentScheduleSignal(),
        new ContentScheduleRunnerOptions(),
        NullLogger<ContentScheduleRunner>.Instance);

    private static async Task<List<ContentItemMedia>> LiveRowsAsync(ReleaseAuthorWorld world, string id)
    {
        using var scope = world.Press.InA();
        var itemId = Guid.Parse(id);
        return await scope.Db.ContentItemMedia.AsNoTracking()
            .Where(r => r.ContentItemId == itemId)
            .OrderBy(r => r.SortOrder)
            .ToListAsync();
    }

    private static async Task<(string OutletSlug, string Slug)> SlugsAsync(ReleaseAuthorWorld world, string id)
    {
        using var scope = world.Press.InA();
        var item = await scope.Db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == Guid.Parse(id));
        var outlet = await scope.Db.Outlets.AsNoTracking().SingleAsync(o => o.Id == item.OutletId);
        return (outlet.Slug, item.Slug);
    }

    private static async Task<ContentReadResult<object>> PermalinkAsync(ReleaseAuthorWorld world, string id)
    {
        var (outletSlug, slug) = await SlugsAsync(world, id);
        using var scope = world.Press.InA();
        return await scope.Services.GetRequiredService<ContentReadService>().GetPermalinkAsync(ChannelVocabulary.Press, outletSlug, slug);
    }

    private static ReleasePublishService Publisher(FunnelHarness.Scope scope) =>
        scope.Services.GetRequiredService<ReleasePublishService>();

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> PublishAsync(ReleaseAuthorWorld world, string id, int version)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).PublishAsync(Author, Guid.Parse(id), new ReleasePublishRequest { Confirmed = true, Version = version });
    }

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> ScheduleAsync(ReleaseAuthorWorld world, string id, int version)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).ScheduleAsync(Author, Guid.Parse(id), new ReleaseScheduleRequest
        {
            Confirmed = true,
            Version = version,
            ScenarioTime = "2099-01-01T00:00:00Z",
        });
    }

    private static async Task<ReleasePublishResult<ReleaseActionResultDto>> ReviseAsync(
        ReleaseAuthorWorld world, string id, ReleaseWriteRequest fields, string human = Author)
    {
        using var scope = world.Press.InA();
        return await Publisher(scope).ReviseAsync(human, Guid.Parse(id), new ReleaseReviseRequest { Fields = fields });
    }
}
