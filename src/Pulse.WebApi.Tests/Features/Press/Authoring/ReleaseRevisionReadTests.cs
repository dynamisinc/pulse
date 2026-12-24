namespace Pulse.WebApi.Tests.Features.Press.Authoring;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 11 (#747): the author view's <c>revisions[].revisedBy</c> and
/// <c>GET /api/press/releases/{id}/revisions/{number}</c> (<see cref="ReleaseAuthorService.GetRevisionAsync"/>), over the real
/// funnel and the real <c>AddPress()</c> (EF in-memory; the HTTP + SQL path is <c>ReleaseRevisionEndpointsSqlTests</c>). Org
/// members read the wording a visible revision replaced; everyone else, and every other exercise, gets the one 404 (XC-001).
/// The reviser is a display name, null for staff, and never an id or a wall clock (XC-002).
/// </summary>
public sealed class ReleaseRevisionReadTests
{
    private const string FirstHeadline = "Shelters open at three county schools";
    private const string FirstBody = "<p>Fulton County has opened three shelters.</p>";

    [Fact]
    public async Task AnOrgMember_ReadsTheWordingARevisionReplaced_WithItsScenarioTimeNoteAndReviser()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var document = await world.Press.AddUploadAsync(world.ExerciseId, MediaKinds.Document, Author, "shelters.pdf");
        var published = await PublishedAsync(world, Write(world.Org) with { DocumentMediaId = document.ToString() });

        // The org-mate revises: a new headline, body and contact, and the document detached.
        var revised = await ReviseAsync(world, OrgMate, published, "Adds a fourth shelter.", Write(
            world.Org, headline: "Shelters open at four county schools", body: "<p>Four shelters are open.</p>", version: published.Version) with
        {
            Contact = new ReleaseContactDto { Name = "Sam Okafor", Phone = "404-555-0199" },
        });

        var entry = revised.Revisions.Should().ContainSingle().Subject;
        entry.Kind.Should().Be(ChannelVocabulary.RevisionUpdate);
        entry.RevisedBy!.DisplayName.Should().Be("Sam Okafor", "the author view names who revised, by display name");

        // The AUTHOR (another org member) reads the version that revision replaced.
        var result = await GetRevisionAsync(world, Author, published.Id, entry.Number);

        result.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        var version = result.Value!;
        version.Number.Should().Be(entry.Number);
        version.Kind.Should().Be(ChannelVocabulary.RevisionUpdate);
        version.ScenarioTime.Should().Be(entry.ScenarioTime, "the revision's scenario time, as the list shows it (COR-053)");
        version.Note.Should().Be("Adds a fourth shelter.");
        version.RevisedBy!.DisplayName.Should().Be("Sam Okafor");
        version.Headline.Should().Be(FirstHeadline, "the wording the update replaced");
        version.BodyHtml.Should().Be(FirstBody);
        version.Contact!.Name.Should().Be("Jordan Alvarez");
        version.Document.Should().NotBeNull("the attachment metadata as it was, though the revision detached it");
        version.Document!.MediaId.Should().Be(document.ToString());
        version.Document.FileName.Should().Be("shelters.pdf");
        version.Document.SizeBytes.Should().BePositive();

        revised.Headline.Should().Be("Shelters open at four county schools", "the current release is the latest version");
        revised.Payload.Document.Should().BeNull();
    }

    [Fact]
    public async Task ANonMemberThePublicAnotherOrgAndAnotherExercise_GetTheOne404_AndNoScopeIs401()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var published = await PublishedAsync(world);
        var revised = await ReviseAsync(world, OrgMate, published, "Adds a fourth shelter.", Write(world.Org, headline: "Four shelters", version: published.Version));
        var number = revised.Revisions.Single().Number;

        // The in-fiction public: a plain participant account in exercise A with no org grant.
        await world.Press.AddAuthorAsync(world.ExerciseId, null, "human-public", "Dana Reyes", role: EnrollmentRoles.Participant);
        var otherOrg = await world.Press.AddOrgAsync(world.ExerciseId, "Red Cross", "redcross", pio: false);
        await world.Press.AddAuthorAsync(world.ExerciseId, otherOrg, "human-redcross", "Kim Lee");

        foreach (var human in new[] { Outsider, "human-public", "human-redcross" })
        {
            (await GetRevisionAsync(world, human, published.Id, number)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, human);
        }

        (await GetRevisionAsync(world, Author, Guid.NewGuid().ToString(), number)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);

        // Another exercise: the same human, the same id, from exercise B's scope. Fails closed.
        await world.Press.AddAuthorAsync(world.Press.OtherExerciseId, null, Author, "Jordan Alvarez");
        using (var scopeB = world.Press.In(world.Press.OtherExerciseId))
        {
            (await Service(scopeB).GetRevisionAsync(Author, Guid.Parse(published.Id), number)).Outcome
                .Should().Be(ReleaseAuthorOutcome.NotFound, "another exercise's release is the one 404 (XC-001)");
            (await scopeB.Db.ContentItemRevisions.IgnoreQueryFilters().CountAsync(r => r.ContentItemId == Guid.Parse(published.Id)))
                .Should().BeGreaterThan(0, "the zero is the filter closing the door, not an empty table");
        }

        using (var unscoped = world.Press.In(null))
        {
            (await Service(unscoped).GetRevisionAsync(Author, Guid.Parse(published.Id), number)).Outcome
                .Should().Be(ReleaseAuthorOutcome.Unauthorized, "an unresolved scope fails closed");
        }

        (await GetRevisionAsync(world, Author, published.Id, number)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok, "the control: a member reads it");
    }

    [Fact]
    public async Task OnlyAVisibleRevisionOfThisRelease_IsReadable_EditsSilentRewritesAndDeletedRowsAre404()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        (await world.UpdateAsync(Author, draft.Id, Write(world.Org, headline: "Draft two", version: draft.Version))).Outcome
            .Should().Be(ReleaseAuthorOutcome.Ok);
        var other = await world.CreateAsync();

        var edits = (await world.Press.Funnel.RevisionsAsync(draft.Id)).Where(r => r.Kind == ChannelVocabulary.RevisionEdit).ToList();
        edits.Should().NotBeEmpty("an autosave writes an edit revision");
        foreach (var edit in edits)
        {
            (await GetRevisionAsync(world, Author, draft.Id, edit.Number)).Outcome
                .Should().Be(ReleaseAuthorOutcome.NotFound, "a draft save is not a published version");
        }

        var silent = await SeedRevisionAsync(world, draft.Id, ChannelVocabulary.RevisionSilentRewrite, "human-ctl", visible: false);
        var deleted = await SeedRevisionAsync(world, draft.Id, ChannelVocabulary.RevisionUpdate, Author, visible: true, deleted: true);

        // A staff revise with touchUpdatedStamp: false writes an update that is NOT visible: only the Visible filter refuses it.
        var hiddenUpdate = await SeedRevisionAsync(world, draft.Id, ChannelVocabulary.RevisionUpdate, "human-ctl", visible: false);

        // A visible row of a staff-only kind: only the participant-kind check refuses it.
        var visibleSilent = await SeedRevisionAsync(world, draft.Id, ChannelVocabulary.RevisionSilentRewrite, "human-ctl", visible: true);
        var visible = await SeedRevisionAsync(world, draft.Id, ChannelVocabulary.RevisionUpdate, Author, visible: true);

        (await GetRevisionAsync(world, Author, draft.Id, silent)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound, "a quiet rewrite stays quiet");
        (await GetRevisionAsync(world, Author, draft.Id, deleted)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        (await GetRevisionAsync(world, Author, draft.Id, hiddenUpdate)).Outcome
            .Should().Be(ReleaseAuthorOutcome.NotFound, "an update that is not visible is not a published version (XC-002)");
        (await GetRevisionAsync(world, Author, draft.Id, visibleSilent)).Outcome
            .Should().Be(ReleaseAuthorOutcome.NotFound, "a silent_rewrite is never readable, even if flagged visible");
        (await GetRevisionAsync(world, Author, other.Id, visible)).Outcome
            .Should().Be(ReleaseAuthorOutcome.NotFound, "a revision number of another release");
        foreach (var number in new[] { 0, -1, 999 })
        {
            (await GetRevisionAsync(world, Author, draft.Id, number)).Outcome.Should().Be(ReleaseAuthorOutcome.NotFound);
        }

        (await GetRevisionAsync(world, Author, draft.Id, visible)).Outcome.Should().Be(ReleaseAuthorOutcome.Ok, "the control");
    }

    [Fact]
    public async Task AStaffRevision_HasANullReviser_InTheListAndTheVersion_AndNeverAStaffIdentity()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var published = await PublishedAsync(world);
        var staffUserId = Guid.NewGuid().ToString();

        // A real staff correction through the funnel, as a controller with no participant account.
        using (var scope = world.Press.InA())
        {
            var service = Service(scope);
            var release = await service.ResolveReleaseAsync(Author, Guid.Parse(published.Id));
            var write = (await service.PrepareEditAsync(Author, release!, Write(world.Org, headline: "Corrected shelters", version: published.Version))).Write!;
            var staff = new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staffUserId };
            (await scope.Funnel.ReviseAsync(
                    Guid.Parse(published.Id),
                    new ReviseOptions { Kind = ChannelVocabulary.RevisionCorrection, Note = "Corrects the shelter address.", Fields = write },
                    staff)).Outcome
                .Should().Be(ContentPublishOutcome.Ok);
        }

        var view = await GetAsync(world, Author, published.Id);
        var entry = view.Revisions.Should().ContainSingle().Subject;
        entry.Kind.Should().Be(ChannelVocabulary.RevisionCorrection);
        entry.RevisedBy.Should().BeNull("a staff reviser has no participant account; staff is never named");

        var version = (await GetRevisionAsync(world, Author, published.Id, entry.Number)).Value!;
        version.RevisedBy.Should().BeNull();
        version.Headline.Should().Be(FirstHeadline);

        foreach (var json in new[] { JsonSerializer.Serialize(view), JsonSerializer.Serialize(version) })
        {
            json.Should().NotContain(staffUserId, "no staff id on an author response (XC-002)");
            json.Should().NotContain("human-ctl");
        }
    }

    [Fact]
    public async Task ThePreviousBody_IsSanitizedOnRead()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var draft = await world.CreateAsync();
        var number = await SeedRevisionAsync(
            world,
            draft.Id,
            ChannelVocabulary.RevisionUpdate,
            Author,
            visible: true,
            body: "<p onclick=\"steal()\">Shelters <script>alert('x')</script>open<img src=x onerror=alert(1)></p>"
                + "<a href=\"javascript:alert(1)\">map</a><iframe src=\"https://evil.test\"></iframe>",
            headline: "Shelters open");

        var version = (await GetRevisionAsync(world, Author, draft.Id, number)).Value!;

        version.BodyHtml.Should().Contain("Shelters").And.Contain("open");
        foreach (var dangerous in new[] { "<script", "onclick", "onerror", "javascript:", "<iframe", "alert(" })
        {
            version.BodyHtml.Should().NotContainEquivalentOf(dangerous, "a stored snapshot body is sanitized again on read (NFR-004)");
        }

        version.Headline.Should().Be("Shelters open");
    }

    [Fact]
    public async Task TheListAndTheVersion_NeverCarryAHumanIdWallClockOrStaffField()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync();
        var published = await PublishedAsync(world);
        var revised = await ReviseAsync(world, OrgMate, published, null, Write(world.Org, headline: "Four shelters", version: published.Version));
        var version = (await GetRevisionAsync(world, Author, published.Id, revised.Revisions.Single().Number)).Value!;

        foreach (var json in new[] { JsonSerializer.Serialize(revised), JsonSerializer.Serialize(version) })
        {
            json.Should().NotContain(OrgMate).And.NotContain(Author, "the reviser is a display name, never the acting human id");
            foreach (var field in new[] { "actingHumanId", "wallClock", "origin", "exerciseId", "injectId", "snapshot", "background", "featuredRank" })
            {
                json.Should().NotContainEquivalentOf($"\"{field}", "XC-002");
            }
        }

        version.Note.Should().BeNull("no note was given");
        version.RevisedBy!.DisplayName.Should().Be("Sam Okafor");
    }

    // ---- helpers ----

    private static async Task<ReleaseAuthorDto> PublishedAsync(ReleaseAuthorWorld world, ReleaseWriteRequest? request = null)
    {
        var draft = await world.CreateAsync(request: request);
        using var scope = world.Press.InA();
        var result = await scope.Services.GetRequiredService<ReleasePublishService>()
            .PublishAsync(Author, Guid.Parse(draft.Id), new ReleasePublishRequest { Confirmed = true, Version = draft.Version });
        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Value!.Release;
    }

    private static async Task<ReleaseAuthorDto> ReviseAsync(
        ReleaseAuthorWorld world, string human, ReleaseAuthorDto release, string? note, ReleaseWriteRequest fields)
    {
        using var scope = world.Press.InA();
        var result = await scope.Services.GetRequiredService<ReleasePublishService>()
            .ReviseAsync(human, Guid.Parse(release.Id), new ReleaseReviseRequest { Note = note, Fields = fields });
        result.Outcome.Should().Be(ReleasePublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Value!.Release;
    }

    private static async Task<ReleaseAuthorDto> GetAsync(ReleaseAuthorWorld world, string human, string id)
    {
        using var scope = world.Press.InA();
        var result = await Service(scope).GetAsync(human, Guid.Parse(id));
        result.Outcome.Should().Be(ReleaseAuthorOutcome.Ok);
        return result.Value!;
    }

    private static async Task<ReleaseAuthorResult<ReleaseRevisionVersionDto>> GetRevisionAsync(
        ReleaseAuthorWorld world, string human, string id, int number)
    {
        using var scope = world.Press.InA();
        return await Service(scope).GetRevisionAsync(human, Guid.Parse(id), number);
    }

    /// <summary>Seeds a revision row on <paramref name="id"/> (a raw snapshot), returning its number.</summary>
    private static async Task<int> SeedRevisionAsync(
        ReleaseAuthorWorld world,
        string id,
        string kind,
        string actingHumanId,
        bool visible,
        bool deleted = false,
        string body = FirstBody,
        string headline = FirstHeadline)
    {
        using var scope = world.Press.InA();
        var item = await scope.Db.ContentItems.SingleAsync(i => i.Id == Guid.Parse(id));
        item.RevisionCount++;
        var snapshot = JsonSerializer.Serialize(new
        {
            headline,
            bodyHtml = body,
            payload = System.Text.Json.Nodes.JsonNode.Parse(item.PayloadJson),
            background = "staff-only background",
            featuredRank = 1,
        });
        scope.Db.ContentItemRevisions.Add(new ContentItemRevision
        {
            Id = Guid.NewGuid(),
            ExerciseId = world.ExerciseId,
            ContentItemId = item.Id,
            Number = item.RevisionCount,
            Kind = kind,
            SnapshotJson = snapshot,
            ScenarioTime = FunnelHarness.ScenarioStart,
            WallClock = FunnelHarness.WallStart,
            ActingHumanId = actingHumanId,
            Visible = visible,
            DeletedAt = deleted ? FunnelHarness.WallStart : null,
        });
        await scope.Db.SaveChangesAsync();
        return item.RevisionCount;
    }
}
