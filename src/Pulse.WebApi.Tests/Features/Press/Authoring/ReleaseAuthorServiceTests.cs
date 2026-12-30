namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 04 (#740): the release author service over the real funnel and the real <c>AddPress()</c> (EF
/// in-memory; the SQL + HTTP pipeline is <c>PressEndpointsSqlTests</c>). Create / autosave / read / list / delete, the
/// org-mate rule, revision coalescing, the dek rule, the image alt rule and the draft event.
/// </summary>
public sealed class ReleaseAuthorServiceTests
{
    // ---- create (AC: create via the funnel; one press_draft_created; contact prefill) ----

    [Fact]
    public async Task Create_FilesUnderTheOrgNewsroom_AsTheParticipant_AndEmitsOneDraftEvent()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();

        var created = await world.CreateAsync();

        var newsroom = await world.NewsroomAsync();
        var item = await world.Press.Funnel.ItemAsync(created.Id);
        item.OutletId.Should().Be(newsroom.Id, "a release is filed under its org's newsroom");
        item.Origin.Should().Be(ChannelVocabulary.OriginParticipant);
        item.ActingHumanId.Should().Be(Author, "the acting human is the session's, never the body's");
        item.Status.Should().Be(ChannelVocabulary.StatusDraft);
        created.State.Should().Be(PressVocabulary.StateDraft);
        created.OrgPersonaId.Should().Be(world.Org.ToString());
        created.Payload.InputPath.Should().Be(PressVocabulary.InputPathRich);
        created.Version.Should().Be(item.Version);
        created.LastEditedBy!.DisplayName.Should().Be("Jordan Alvarez");

        var events = (await world.Press.Funnel.EventsAsync())
            .Where(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated).ToList();
        events.Should().ContainSingle("exactly one press_draft_created per create");
        events[0].Payload.Should().Contain("\"inputPath\":\"rich\"");
    }

    [Fact]
    public async Task Create_PrefillsTheContactFromTheLetterhead_OnlyWhenNoneIsSent()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        using (var scope = world.Press.InA())
        {
            (await Service(scope).ListOrgsAsync(Author)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        }

        using (var scope = world.Press.InA())
        {
            var newsroom = await scope.Db.Outlets.SingleAsync(o => o.PairedPersonaId == world.Org);
            newsroom.SkinOverridesJson =
                """{"ext":{"press":{"letterheadContactName":"Pat Rivera","letterheadContactPhone":"404-555-0100"}}}""";
            await scope.Db.SaveChangesAsync();
        }

        var prefilled = await world.CreateAsync(request: Write(world.Org) with { Contact = null });
        var sent = await world.CreateAsync(request: Write(world.Org));

        prefilled.Payload.Contact!.Name.Should().Be("Pat Rivera", "a null contact takes the letterhead default");
        prefilled.Payload.Contact.Phone.Should().Be("404-555-0100");
        sent.Payload.Contact!.Name.Should().Be("Jordan Alvarez", "a sent contact is kept as sent");
    }

    [Fact]
    public async Task Create_RefusesNoGrant403_UnknownOrOtherOrg404_AndAMissingOrg400()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");
        using var scope = world.Press.InA();
        var service = Service(scope);

        (await service.CreateAsync(Outsider, Write(world.Org))).Outcome.Should().Be(ReleaseAuthorOutcome.Forbidden);
        (await service.CreateAsync(Author, Write(otherOrg))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.CreateAsync(Author, Write(Guid.NewGuid()))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.CreateAsync(Author, Write(world.Org) with { OrgPersonaId = null })).Outcome
            .Should().Be(ReleaseAuthorOutcome.Invalid);
        (await service.CreateAsync(Author, null)).Outcome.Should().Be(ReleaseAuthorOutcome.Invalid);
        (await world.Press.Funnel.EventsAsync()).Should().NotContain(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated);
    }

    [Fact]
    public async Task Create_WithADocument_TheAttachIsItsOwnEditRevision_AndTheInputPathIsBoth()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "statement.pdf");

        var created = await world.CreateAsync(request: Write(world.Org) with { DocumentMediaId = pdf.ToString() });
        var attachmentOnly = await world.CreateAsync(
            request: Write(world.Org, body: "") with { DocumentMediaId = pdf.ToString() });

        created.Payload.Document!.MediaId.Should().Be(pdf.ToString());
        created.Payload.Document.FileName.Should().Be("statement.pdf");
        created.Payload.InputPath.Should().Be(PressVocabulary.InputPathBoth);
        attachmentOnly.Payload.InputPath.Should().Be(PressVocabulary.InputPathAttachment);
        var revision = (await world.Press.Funnel.RevisionsAsync(created.Id)).Should().ContainSingle().Subject;
        revision.Kind.Should().Be(ChannelVocabulary.RevisionEdit, "the first attach is an explicit edit revision");

        // The revision snapshots the draft BEFORE the attach: neither the PDF's attachment row nor payload.document (D-15-1
        // Gate 1 W-3). The release as it is now carries both.
        var before = JsonNode.Parse(revision.SnapshotJson)!.AsObject();
        before["media"]!.AsArray().Should().NotContain(
            m => m!["role"]!.GetValue<string>() == ChannelVocabulary.MediaRoleAttachment, "the draft is created without its PDF row");
        before["payload"]!["document"].Should().BeNull("and without payload.document");
        created.Media.Should().ContainSingle(m => m.Id == pdf.ToString() && m.Role == ChannelVocabulary.MediaRoleAttachment);
        using (var scope = world.Press.InA())
        {
            var itemId = Guid.Parse(created.Id);
            (await scope.Db.ContentItemMedia.CountAsync(r => r.ContentItemId == itemId && r.MediaAssetId == pdf
                && r.Role == ChannelVocabulary.MediaRoleAttachment)).Should().Be(1, "the latest state has the row");
        }

        (await world.Press.Funnel.EventsAsync())
            .Where(e => e.EventType == ChannelTelemetryEventTypes.PressDraftCreated)
            .Select(e => e.Payload).Should().HaveCount(2)
            .And.Contain(p => p!.Contains("\"inputPath\":\"both\""))
            .And.Contain(p => p!.Contains("\"inputPath\":\"attachment\""));
    }

    [Fact]
    public async Task Create_WithAnotherHumansDocument_IsTheOne404()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var matesPdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, OrgMate);
        var image = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, Author);
        using var scope = world.Press.InA();

        (await Service(scope).CreateAsync(Author, Write(world.Org) with { DocumentMediaId = matesPdf.ToString() }))
            .Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, "only the caller's own upload may be attached as new");
        (await Service(scope).CreateAsync(Author, Write(world.Org) with { DocumentMediaId = image.ToString() }))
            .Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, "an image is not a document");
    }

    // ---- images (orchestrator decision 3: a new image needs alt text) ----

    [Fact]
    public async Task Images_ANewImageNeedsAlt_MustBeTheCallersOwn_AndImageMediaIdsIsForAttachedIdsOnly()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var own = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, Author, "shelter.jpg");
        var matesImage = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Image, OrgMate, "map.jpg");
        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.CreateAsync(Author, Write(world.Org) with { Images = [new() { MediaId = own.ToString(), Alt = " " }] }))
                .Errors.Should().Equal(ReleaseAuthorService.ImageAltRequiredMessage);
            (await service.CreateAsync(Author, Write(world.Org) with { Images = [new() { MediaId = matesImage.ToString(), Alt = "Map" }] }))
                .Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
            (await service.CreateAsync(Author, Write(world.Org) with { ImageMediaIds = [own.ToString()] }))
                .Outcome.Should().Be(ReleaseAuthorOutcome.Invalid, "a new image cannot arrive without alt text");
            (await service.CreateAsync(Author, Write(world.Org) with { Images = [new() { MediaId = "nope", Alt = "x" }] }))
                .Errors.Should().Equal(ReleaseAuthorService.ImageIdMessage);
        }

        var created = await world.CreateAsync(
            request: Write(world.Org) with { Images = [new() { MediaId = own.ToString(), Alt = "Shelter entrance" }] });

        created.Media.Should().ContainSingle().Which.Alt.Should().Be("Shelter entrance");

        // The org-mate's autosave re-sends the author's image by id (no alt): it keeps its stored alt.
        var kept = await world.UpdateAsync(
            OrgMate, created.Id, Write(world.Org, headline: "Shelters open", version: created.Version) with { ImageMediaIds = [own.ToString()] });
        kept.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", kept.Errors));
        kept.Value!.Media.Should().ContainSingle().Which.Alt.Should().Be("Shelter entrance");

        // A blank alt on an attached image keeps the stored alt too; a sent alt replaces it.
        var relabelled = await world.UpdateAsync(
            OrgMate,
            created.Id,
            Write(world.Org, headline: "Shelters open", version: kept.Value.Version) with
            {
                Images = [new() { MediaId = own.ToString(), Alt = "Main shelter entrance" }],
            });
        relabelled.Value!.Media.Should().ContainSingle().Which.Alt.Should().Be("Main shelter entrance");
    }

    // ---- autosave (AC: version conflicts, coalescing, unchanged, first attach, dek) ----

    [Fact]
    public async Task Update_AStaleVersion_Is409_CarryingTheReleaseAsItIsNow()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        var first = await world.UpdateAsync(Author, created.Id, Write(world.Org, headline: "First", version: created.Version));

        var stale = await world.UpdateAsync(OrgMate, created.Id, Write(world.Org, headline: "Second", version: created.Version));

        first.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        stale.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict);
        stale.Current!.Headline.Should().Be("First", "the 409 carries the current release so the composer can recover");
        stale.Current.Version.Should().Be(first.Value!.Version);
    }

    [Fact]
    public async Task Update_CoalescesOneHumansEditsWithinTheWindow_ButEachOrgMateGetsTheirOwnRevision()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        var version = created.Version;

        async Task SaveAsync(string human, string headline)
        {
            var saved = await world.UpdateAsync(human, created.Id, Write(world.Org, headline: headline, version: version));
            saved.Outcome.Should().Be(ReleaseAuthorOutcome.Ok, string.Join("; ", saved.Errors));
            version = saved.Value!.Version;
        }

        await SaveAsync(Author, "A1");
        world.Press.Funnel.Time.Advance(TimeSpan.FromSeconds(10));
        await SaveAsync(Author, "A2");
        world.Press.Funnel.Time.Advance(TimeSpan.FromSeconds(10));
        await SaveAsync(OrgMate, "M1");
        world.Press.Funnel.Time.Advance(ReleaseAuthorService.EditCoalescingWindow);
        await SaveAsync(OrgMate, "M2");

        var revisions = await world.Press.Funnel.RevisionsAsync(created.Id);
        revisions.Select(r => (r.Kind, r.ActingHumanId)).Should().Equal(
            [
                (ChannelVocabulary.RevisionEdit, Author),
                (ChannelVocabulary.RevisionEdit, OrgMate),
                (ChannelVocabulary.RevisionEdit, OrgMate),
            ],
            "one edit per human per 60 s window; another human's save never folds into it (PRS-004)");

        using var scope = world.Press.InA();
        var read = await Service(scope).GetAsync(Author, Guid.Parse(created.Id));
        read.Value!.Headline.Should().Be("M2");
        read.Value.LastEditedBy!.DisplayName.Should().Be("Sam Okafor", "the last editor is a display name, never an id");
    }

    [Fact]
    public async Task Update_AnUnchangedSave_WritesNothing()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();

        var same = await world.UpdateAsync(Author, created.Id, Write(world.Org, version: created.Version));

        same.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        same.Value!.Version.Should().Be(created.Version, "an unchanged autosave bumps nothing");
        (await world.Press.Funnel.RevisionsAsync(created.Id)).Should().BeEmpty();
    }

    [Fact]
    public async Task Update_TheFirstDocumentAttach_IsAlwaysItsOwnRevision_EvenInsideTheWindow()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        var pdf = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author);
        var edited = await world.UpdateAsync(Author, created.Id, Write(world.Org, headline: "Edited", version: created.Version));
        world.Press.Funnel.Time.Advance(TimeSpan.FromSeconds(5));

        var attached = await world.UpdateAsync(
            Author, created.Id, Write(world.Org, headline: "Edited", version: edited.Value!.Version) with { DocumentMediaId = pdf.ToString() });

        attached.Value!.Payload.InputPath.Should().Be(PressVocabulary.InputPathBoth);
        (await world.Press.Funnel.RevisionsAsync(created.Id)).Should().HaveCount(2, "the attach instant is never folded away");
    }

    [Fact]
    public async Task Update_TheDekFollowsTheContent_UnlessAConsoleDekIsStored()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();

        var first = await world.UpdateAsync(
            Author, created.Id, Write(world.Org, body: "<p>Three shelters are open tonight.</p>", version: created.Version));
        (await world.Press.Funnel.ItemAsync(created.Id)).Dek.Should().Be(
            ReleaseDek.Derive("Shelters open at three county schools", "<p>Three shelters are open tonight.</p>", OrgName));

        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(created.Id));
            item.Dek = "Written in the console.";
            await scope.Db.SaveChangesAsync();
        }

        await world.UpdateAsync(Author, created.Id, Write(world.Org, body: "<p>Four shelters.</p>", version: first.Value!.Version));
        (await world.Press.Funnel.ItemAsync(created.Id)).Dek.Should().Be("Written in the console.", "R-P1: an authored dek is kept");
    }

    [Fact]
    public async Task Update_ServerOwnedFields_AreCarriedForward_AndTheOrgNeverMoves()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Fulton Schools", "fultonschools", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, Author);
        var created = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(created.Id));
            var payload = JsonNode.Parse(item.PayloadJson!)!.AsObject();
            payload["boilerplate"] = "Fulton County Emergency Management coordinates the response.";
            item.PayloadJson = payload.ToJsonString();
            await scope.Db.SaveChangesAsync();
        }

        var moved = await world.UpdateAsync(Author, created.Id, Write(otherOrg, version: created.Version));
        var foreign = await world.UpdateAsync(Author, created.Id, Write(Guid.NewGuid(), version: created.Version));
        var saved = await world.UpdateAsync(Author, created.Id, Write(world.Org, headline: "Edited", version: created.Version));

        moved.Errors.Should().Equal(ReleaseAuthorService.OrgFixedMessage);
        foreign.Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        saved.Value!.Payload.Boilerplate.Should().Be("Fulton County Emergency Management coordinates the response.");
        (await world.Press.Funnel.ItemAsync(created.Id)).OutletId.Should().Be((await world.NewsroomAsync()).Id);
    }

    // ---- visibility (AC: org-mates see and edit; others get the one 404) ----

    [Fact]
    public async Task Visibility_OrgMatesReadAndEdit_AnyoneElseGetsTheOne404()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        var id = Guid.Parse(created.Id);
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");

        using var scope = world.Press.InA();
        var service = Service(scope);
        (await service.GetAsync(OrgMate, id)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        (await service.GetAsync("human-redcross", id)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.GetAsync(Outsider, id)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.GetAsync(Author, Guid.NewGuid())).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.UpdateAsync("human-redcross", id, Write(otherOrg, version: created.Version))).Outcome
            .Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.DeleteAsync(Outsider, id)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
    }

    [Fact]
    public async Task Visibility_FromAnotherExercise_TheReleaseDoesNotExist()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        await world.Press.AddAuthorAsync(world.Press.OtherExerciseId, personaId: world.Org, Author);

        using var scope = world.Press.In(world.Press.OtherExerciseId);
        var service = Service(scope);
        (await service.GetAsync(Author, Guid.Parse(created.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.ResolveReleaseAsync(Author, Guid.Parse(created.Id))).Should().BeNull();
        (await service.ListAsync(Author, org: null, state: null)).Outcome.Should().Be(
            ReleaseAuthorOutcome.Forbidden, "a grant naming exercise A's persona grants nothing in exercise B");
    }

    [Fact]
    public async Task Visibility_AnUnresolvedScope_FailsClosed()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();

        using var scope = world.Press.In(null);
        var service = Service(scope);
        (await service.GetAsync(Author, Guid.Parse(created.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.Unauthorized);
        (await service.ListOrgsAsync(Author)).Outcome.Should().Be(ReleaseAuthorOutcome.Unauthorized);
        (await service.CreateAsync(Author, Write(world.Org))).Outcome.Should().Be(ReleaseAuthorOutcome.Unauthorized);
    }

    // ---- list (AC: org filter, state filter, newest first) ----

    [Fact]
    public async Task List_ShowsTheHumansOrgReleasesOnly_NewestFirst_WithTheStateAndOrgFilters()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");
        var older = await world.CreateAsync(request: Write(world.Org, headline: "Older"));
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        var newer = await world.CreateAsync(OrgMate, Write(world.Org, headline: "Newer"));
        await world.CreateAsync("human-redcross", Write(otherOrg, headline: "Not ours"));
        using (var scope = world.Press.InA())
        {
            var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(older.Id));
            item.CreatedScenarioTime = item.CreatedScenarioTime.AddMinutes(-5);
            await scope.Db.SaveChangesAsync();
            (await scope.Funnel.PublishAsync(Guid.Parse(newer.Id), null, FunnelHarness.Controller)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        using var read = world.Press.InA();
        var service = Service(read);
        (await service.ListAsync(Author, null, null)).Value!.Select(r => r.Headline).Should().Equal("Newer", "Older");
        (await service.ListAsync(Author, null, PressVocabulary.StateDraft)).Value!.Select(r => r.Headline).Should().Equal("Older");
        (await service.ListAsync(Author, null, PressVocabulary.StatePublished)).Value!.Select(r => r.State)
            .Should().Equal(PressVocabulary.StatePublished);
        (await service.ListAsync(Author, otherOrg.ToString(), null)).Value.Should().BeEmpty("another org's id lists nothing");
        (await service.ListAsync(Author, world.Org.ToString(), null)).Value.Should().HaveCount(2);
        (await service.ListAsync(Author, null, "bogus")).Errors.Should().Equal(ReleaseAuthorService.StateFilterMessage);
        (await service.ListAsync(Author, "not-an-id", null)).Errors.Should().Equal(ReleaseAuthorService.OrgFilterMessage);
        (await service.ListAsync(Outsider, null, null)).Outcome.Should().Be(ReleaseAuthorOutcome.Forbidden);
    }

    /// <summary>
    /// Press fault F3: the wire's "Your drafts" section reads <c>?state=draft</c>. A never-submitted draft is listed for every
    /// PIO of its org (the author and an org-mate) and for no one else: another org's PIO (even naming the org), an ordinary
    /// participant and a human with no grant. (Another exercise: <see cref="Visibility_FromAnotherExercise_TheReleaseDoesNotExist"/>
    /// and the isolation conformance; a staff session: the authorization conformance matrix.)
    /// </summary>
    [Fact]
    public async Task List_ANeverSubmittedDraft_IsListedForItsOrgsPios_AndForNoOneElse()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross");
        await world.Press.AddAuthorAsync(world.ExerciseId, personaId: null, "human-citizen", role: EnrollmentRoles.Participant);
        var draft = await world.CreateAsync(request: Write(world.Org, headline: "Never submitted"));
        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(1));
        var mates = await world.CreateAsync(OrgMate, Write(world.Org, headline: "The org-mate's draft"));
        var theirs = await world.CreateAsync("human-redcross", Write(otherOrg, headline: "Red Cross draft"));

        using var scope = world.Press.InA();
        var service = Service(scope);
        async Task<string[]> Drafts(string human, string? org = null) =>
            (await service.ListAsync(human, org, PressVocabulary.StateDraft)).Value!.Select(r => r.Id).ToArray();

        (await Drafts(Author)).Should().Equal([mates.Id, draft.Id], "the author sees the org's drafts, newest first");
        (await Drafts(OrgMate)).Should().Equal([mates.Id, draft.Id], "an org-mate PIO sees the author's draft too");
        (await Drafts("human-redcross")).Should().Equal([theirs.Id], "another org's PIO sees only their own org's draft");
        (await Drafts("human-redcross", world.Org.ToString())).Should().BeEmpty("naming another org lists nothing");
        (await service.GetAsync("human-redcross", Guid.Parse(draft.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        foreach (var human in new[] { "human-citizen", Outsider })
        {
            (await service.ListAsync(human, null, PressVocabulary.StateDraft)).Outcome
                .Should().Be(ReleaseAuthorOutcome.Forbidden, $"{human} may release as no org");
            (await service.GetAsync(human, Guid.Parse(draft.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        }
    }

    /// <summary>
    /// Press fault F3: a draft has no <c>updatedScenarioTime</c> (only a visible revise stamps it), so the author view carries
    /// <c>savedScenarioTime</c>: the creation time for a never-edited draft, then the latest revision's scenario time. The
    /// exercise clock is STARTED, so scenario time (2033) is not the wall clock (2026): a wall-clock regression fails here.
    /// Every way in is checked: the create answer (staff view only), the list and the read (the row's own creation time).
    /// </summary>
    [Fact]
    public async Task TheAuthorDto_OfADraft_CarriesItsLastSavedScenarioTime_NeverTheWallClock()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        world.Press.Funnel.Clock.Start(world.ExerciseId, FunnelHarness.ScenarioStart, TimeZoneInfo.Utc);
        var created = await world.CreateAsync(request: Write(world.Org, headline: "Never submitted"));
        var id = Guid.Parse(created.Id);
        string createdAt, createdWall;
        using (var scope = world.Press.InA())
        {
            var row = await scope.Db.ContentItems.SingleAsync(i => i.Id == id);
            (createdAt, createdWall) = (ContentProjector.Iso(row.CreatedScenarioTime), ContentProjector.Iso(row.CreatedWallClock));
            (await scope.Db.ContentItemRevisions.CountAsync(r => r.ContentItemId == id)).Should().Be(0, "a never-edited draft");
        }

        createdAt.Should().NotBe(createdWall, "the clock is running, so scenario time is not the wall clock");
        created.UpdatedScenarioTime.Should().BeNull("a draft has no participant-visible update");
        created.SavedScenarioTime.Should().Be(createdAt, "a never-edited draft was last saved when it was created")
            .And.NotBe(createdWall);
        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.ListAsync(Author, null, PressVocabulary.StateDraft)).Value!.Single().SavedScenarioTime
                .Should().Be(createdAt, "the list uses each row's own creation time");
            (await service.GetAsync(Author, id)).Value!.SavedScenarioTime.Should().Be(createdAt, "and so does the read");
        }

        world.Press.Funnel.Time.Advance(TimeSpan.FromMinutes(5));
        var edited = (await world.UpdateAsync(OrgMate, created.Id, Write(world.Org, headline: "Edited", version: created.Version))).Value!;
        string revisedAt, revisedWall;
        using (var scope = world.Press.InA())
        {
            var latest = await scope.Db.ContentItemRevisions
                .Where(r => r.ContentItemId == id).OrderByDescending(r => r.Number).FirstAsync();
            (revisedAt, revisedWall) = (ContentProjector.Iso(latest.ScenarioTime), ContentProjector.Iso(latest.WallClock));
        }

        revisedAt.Should().NotBe(revisedWall);
        edited.SavedScenarioTime.Should().Be(revisedAt, "an edit moves the last-saved time to the latest revision")
            .And.NotBe(createdAt).And.NotBe(revisedWall);
        edited.UpdatedScenarioTime.Should().BeNull();
        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.ListAsync(Author, null, PressVocabulary.StateDraft)).Value!.Single().SavedScenarioTime.Should().Be(revisedAt);
            (await service.GetAsync(Author, id)).Value!.SavedScenarioTime.Should().Be(revisedAt);
        }
    }

    [Fact]
    public async Task List_OverTheCandidateCap_ReturnsExactlyTheNewest100_InOrder_AndTheStateFilterApplies()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var template = await world.CreateAsync(request: Write(world.Org, headline: "Template"));
        var newsroom = await world.NewsroomAsync();
        var stored = await world.Press.Funnel.ItemAsync(template.Id);
        var baseTime = stored.CreatedScenarioTime.AddDays(1);

        var seeded = Enumerable.Range(0, 230).Select(i =>
        {
            var row = Pulse.WebApi.Tests.Data.ChannelRows.ContentItem(world.ExerciseId, newsroom.Id, $"r-{i:D3}");
            row.ChannelId = ChannelVocabulary.Press;
            row.Kind = ChannelVocabulary.KindRelease;
            row.Origin = ChannelVocabulary.OriginParticipant;
            row.ActingHumanId = Author;
            row.Headline = $"R{i:D3}";
            row.PayloadJson = stored.PayloadJson;
            // The 120 OLDEST rows are drafts: the newest 200 candidates hold only 90 of them, so a state filter applied after
            // the candidate cap would return 90, not 100.
            row.Status = i < 120 ? ChannelVocabulary.StatusDraft : ChannelVocabulary.StatusPublished;

            // Pairs share a scenario instant (a frozen clock); the later wall clock wins the tie (S-2).
            row.CreatedScenarioTime = baseTime.AddMinutes(i / 2);
            row.CreatedWallClock = FunnelHarness.WallStart.AddSeconds(i);
            return row;
        }).ToList();
        using (var scope = world.Press.InA())
        {
            scope.Db.ContentItems.AddRange(seeded);
            await scope.Db.SaveChangesAsync();
        }

        static string[] Newest(System.Collections.Generic.IEnumerable<ContentItem> rows) => rows
            .OrderByDescending(r => r.CreatedScenarioTime).ThenByDescending(r => r.CreatedWallClock).ThenByDescending(r => r.Id)
            .Take(ReleaseAuthorService.ListLimit).Select(r => r.Headline).ToArray();

        using var read = world.Press.InA();
        var all = (await Service(read).ListAsync(Author, null, null)).Value!;
        var drafts = (await Service(read).ListAsync(Author, null, PressVocabulary.StateDraft)).Value!;

        all.Select(r => r.Headline).Should().Equal(Newest(seeded), "exactly the newest 100, newest first");
        all[0].Headline.Should().Be("R229", "R228 and R229 share a scenario instant; R229's later wall clock breaks the tie");
        drafts.Select(r => r.Headline).Should().Equal(
            Newest(seeded.Where(r => r.Status == ChannelVocabulary.StatusDraft)), "the state filter runs before the cap");
        drafts.Should().HaveCount(ReleaseAuthorService.ListLimit, "120 drafts exist; only 90 are among the newest 200 rows");
        drafts.Should().OnlyContain(r => r.State == PressVocabulary.StateDraft);
        drafts[0].Headline.Should().Be("R119", "R118 and R119 share a scenario instant; the later wall clock wins the tie");
    }

    // ---- delete (AC: drafts only, soft) ----

    [Fact]
    public async Task Delete_SoftDeletesADraft_AndRefusesAnythingElse()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var published = await world.CreateAsync(request: Write(world.Org, headline: "Out"));
        using (var scope = world.Press.InA())
        {
            await scope.Funnel.PublishAsync(Guid.Parse(published.Id), null, FunnelHarness.Controller);
        }

        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            (await service.DeleteAsync(OrgMate, Guid.Parse(draft.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.Deleted);
            var refused = await service.DeleteAsync(Author, Guid.Parse(published.Id));
            refused.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict);
            refused.Errors.Should().Equal(ReleaseAuthorService.DeleteDraftOnlyMessage);
            refused.Current!.State.Should().Be(PressVocabulary.StatePublished);
        }

        using var read = world.Press.InA();
        (await Service(read).GetAsync(Author, Guid.Parse(draft.Id))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await world.Press.Funnel.ItemAsync(draft.Id)).DeletedAt.Should().NotBeNull("a delete is soft (XC-010)");
    }

    // ---- the author DTO (AC: XC-002; one state mapping) ----

    [Theory]
    [InlineData(ChannelVocabulary.StatusDraft, PressVocabulary.StateDraft)]
    [InlineData(ChannelVocabulary.StatusScheduled, PressVocabulary.StateScheduled)]
    [InlineData(ChannelVocabulary.StatusPublished, PressVocabulary.StatePublished)]
    [InlineData(ChannelVocabulary.StatusRetracted, PressVocabulary.StateRetracted)]
    public void StateOf_MapsEveryFoundationStatus(string status, string state) =>
        ReleaseAuthorService.StateOf(status).Should().Be(state);

    /// <summary>Staff-only keys that must appear NOWHERE in the serialized author view (any depth).</summary>
    private static readonly string[] StaffKeys =
    [
        "origin", "injectId", "featuredRank", "background", "createdWallClock", "publishedWallClock", "wallClock",
        "actingHumanId", "revisionLog", "status", "approval", "externalRef", "externalSource", "lastError",
        "publishOptions",
    ];

    [Theory]
    [InlineData(PressVocabulary.StateDraft)]
    [InlineData(PressVocabulary.StateScheduled)]
    [InlineData(PressVocabulary.StatePublished)]
    [InlineData(PressVocabulary.StateRetracted)]
    public async Task TheAuthorDto_OnTheWire_CarriesNoStaffField_InAnyState(string state)
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        var id = Guid.Parse(created.Id);
        using (var scope = world.Press.InA())
        {
            var funnel = scope.Funnel;
            switch (state)
            {
                case PressVocabulary.StateScheduled:
                    (await funnel.ScheduleAsync(id, "2033-09-04T10:00:00Z", null, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
                    break;
                case PressVocabulary.StatePublished:
                    (await funnel.PublishAsync(id, null, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
                    break;
                case PressVocabulary.StateRetracted:
                    (await funnel.PublishAsync(id, null, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
                    (await funnel.RetractAsync(id, FunnelHarness.Controller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
                    break;
            }
        }

        using var read = world.Press.InA();
        var release = (await Service(read).GetAsync(Author, id)).Value!;
        var json = JsonSerializer.Serialize(release);

        release.State.Should().Be(state);
        var tree = JsonNode.Parse(json)!;
        KeysOf(tree).Should().NotIntersectWith(StaffKeys, "the author view is built field by field at every depth (XC-002)");
        json.Should().NotContain(Author, "the acting human id never reaches the author view; lastEditedBy is a display name");
        tree.AsObject().Select(p => p.Key).Should().BeEquivalentTo(
        [
            "id", "orgPersonaId", "state", "headline", "bodyHtml", "payload", "media", "scheduledScenarioTime",
            "updatedScenarioTime", "savedScenarioTime", "lastEditedBy", "returnNote", "permalink", "version", "revisions",
        ]);
    }

    [Theory]
    [InlineData(ChannelVocabulary.OriginController)]
    [InlineData(ChannelVocabulary.OriginInject)]
    public async Task AStaffOrInjectRelease_FiledAsTheOrg_IsNeverOnTheAuthorRoutes(string origin)
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var mine = await world.CreateAsync();
        Guid staffId;
        using (var scope = world.Press.InA())
        {
            await Service(scope).ListOrgsAsync(Author);
        }

        var newsroom = await world.NewsroomAsync();
        using (var scope = world.Press.InA())
        {
            var caller = origin == ChannelVocabulary.OriginInject
                ? new ContentCaller { Origin = origin, ActingHumanId = "cadence", InjectId = Guid.NewGuid() }
                : FunnelHarness.Controller;
            var request = new ContentWriteRequest
            {
                Kind = ChannelVocabulary.KindRelease,
                OutletId = newsroom.Id.ToString(),
                Headline = "Queued: county declares a local emergency",
                BodyHtml = "<p>Scripted for 14:30.</p>",
                Payload = PressHarness.Payload(world.Org),
            };
            var created = await scope.Funnel.CreateDraftAsync(request, caller);
            created.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", created.Errors));
            staffId = Guid.Parse(created.Item!.Id);

            var row = await scope.Db.ContentItems.SingleAsync(i => i.Id == staffId);
            row.Background = true;
            row.FeaturedRank = 1;
            row.InjectId ??= Guid.NewGuid();
            await scope.Db.SaveChangesAsync();
        }

        using var read = world.Press.InA();
        var service = Service(read);
        (await service.ListAsync(Author, null, null)).Value!.Select(r => r.Id).Should().Equal(
            [mine.Id], "a staff or inject release is not the org's draft to see before it fires");
        (await service.GetAsync(Author, staffId)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.ResolveReleaseAsync(Author, staffId)).Should().BeNull();
        (await service.UpdateAsync(Author, staffId, Write(world.Org, version: 1))).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await service.DeleteAsync(Author, staffId)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await world.Press.Funnel.ItemAsync(staffId.ToString())).DeletedAt.Should().BeNull();
    }

    [Fact]
    public async Task Update_AScheduledRelease_Is409_CancelTheEmbargoFirst()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var created = await world.CreateAsync();
        int version;
        using (var scope = world.Press.InA())
        {
            var scheduled = await scope.Funnel.ScheduleAsync(Guid.Parse(created.Id), "2033-09-04T10:00:00Z", null, FunnelHarness.Controller);
            version = scheduled.Item!.Version;
        }

        var refused = await world.UpdateAsync(Author, created.Id, Write(world.Org, headline: "Edited", version: version));

        refused.Outcome.Should().Be(ReleaseAuthorOutcome.Conflict);
        refused.Errors.Should().Equal(ReleaseAuthorService.EditDraftOnlyMessage);
        refused.Current!.State.Should().Be(PressVocabulary.StateScheduled);
        (await world.Press.Funnel.ItemAsync(created.Id)).Headline.Should().NotBe("Edited");
    }

    private static IEnumerable<string> KeysOf(JsonNode? node) => node switch
    {
        JsonObject obj => obj.SelectMany(p => KeysOf(p.Value).Prepend(p.Key)),
        JsonArray array => array.SelectMany(KeysOf),
        _ => [],
    };

    // ---- NFR-004: Word paste ----

    [Fact]
    public async Task Create_AWordPaste_IsRenamedThenSanitized()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        const string word =
            "<h1 class=\"MsoTitle\">Shelters open</h1><p class=\"MsoNormal\" style=\"mso-line-height:12pt\"><b>Three</b> "
            + "<i>sites</i> open.<o:p></o:p></p><script>alert(1)</script><img src=\"data:image/png;base64,AAAA\" onerror=\"x()\">"
            + "<a href=\"javascript:alert(1)\">map</a><table><tr><td onclick=\"x()\">Site</td></tr></table>";

        var created = await world.CreateAsync(request: Write(world.Org, body: word));

        created.BodyHtml.Should().Contain("<h2>Shelters open</h2>").And.Contain("<strong>Three</strong>")
            .And.Contain("<em>sites</em>").And.Contain("<td>Site</td>");
        foreach (var unsafeText in new[] { "<script", "onerror", "onclick", "javascript:", "data:", "Mso", "mso-", "<h1", "<b>", "<i>" })
        {
            created.BodyHtml.Should().NotContain(unsafeText);
        }
    }
}
