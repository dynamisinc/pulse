namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.Core.Features.Autonomy.Models;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.AvatarLibrary;
using Xunit;

/// <summary>
/// exercise-build-golive/07 (#580): <c>/api/org/exercises/{exerciseId}/reset</c> over the real pipeline and real SQL. The
/// foreign-tenant 404 is proven with every other id route in <see cref="OrgExerciseByIdIsolationTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ExerciseResetEndpointTests
{
    private static readonly DateTimeOffset During = ExerciseDuplicateEndpointTests.FirstLive.AddHours(1);

    private readonly MsSqlContainerFixture _fixture;

    /// <summary>Creates the suite over the shared real-SQL fixture.</summary>
    /// <param name="fixture">The shared migrated database.</param>
    public ExerciseResetEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Reset_ClearsTheRun_AndKeepsWhatWasPreparedAndThePeople()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, store);
        var run = await SeedRunAsync(exercise.Id);
        var neighbour = await SeedNeighbourAsync(world);
        await SeedEvaluatorNotesAsync(exercise.Id, onPost: "During the run", archivedToo: true);
        await SeedEvaluatorNotesAsync(neighbour, onPost: "Theirs", archivedToo: false);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = ExerciseDuplicateEndpointTests.WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);
        var autonomy = host.Services.GetRequiredService<EngineAutonomyRegistry>();
        autonomy.GetOrCreate(exercise.Id).SetSwampedMode(true, "x", 0);
        autonomy.GetOrCreate(exercise.Id).SetExerciseDefault(AutonomyLevel.DelayedAuto, "x", 0);
        await host.Services.GetRequiredService<PauseTierRegistry>().SetTierAsync(exercise.Id, PauseTier.Freeze, "x");

        // The preview counts the same rows, and touches none.
        var preview = await client.GetFromJsonAsync<JsonElement>(Route(exercise.Id));
        using var response = await ResetAsync(client, exercise.Id, exercise.Name);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("exercise").GetProperty("status").GetString().Should().Be("build");
        var removed = body.GetProperty("removed");
        removed.GetRawText().Should().Be(preview.GetProperty("removed").GetRawText());
        removed.GetProperty("posts").GetInt32().Should().Be(2, "the participant's post, and the set-up reply under it");
        removed.GetProperty("messages").GetInt32().Should().Be(1);
        removed.GetProperty("stories").GetInt32().Should().Be(1);
        removed.GetProperty("files").GetInt32().Should().Be(1);
        removed.GetProperty("repliesToFix").GetInt32().Should().Be(1);
        removed.GetProperty("participantsKept").GetInt32().Should().Be(1);
        removed.GetProperty("evaluatorNotes").GetInt32().Should().Be(2, "the notes evaluators see; the archived one goes unseen");

        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        var after = await db.Exercises.SingleAsync(e => e.Id == exercise.Id);
        after.Status.Should().Be("build");
        after.FirstLiveAt.Should().NotBeNull("an exercise that ran is put away with Archive, never deleted");
        after.Hostname.Should().Be(exercise.Hostname);

        // The run is gone.
        var posts = await db.Posts.ToListAsync();
        posts.Select(p => p.Body).Should().BeEquivalentTo("Welcome", "More below");
        posts.Should().OnlyContain(p => p.EditCount == 0);
        (await db.PostReactions.AnyAsync()).Should().BeFalse();
        (await db.PostEdits.AnyAsync()).Should().BeFalse();
        (await db.DmConversations.IgnoreQueryFilters().AnyAsync(c => c.ExerciseId == exercise.Id)).Should().BeFalse();
        (await db.ContentItemRevisions.IgnoreQueryFilters().AnyAsync(r => r.ExerciseId == exercise.Id)).Should().BeFalse();
        (await db.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == exercise.Id))
            .Should().Be(0, "evaluator notes are records of the run, archived ones included (Tom, 31 Dec)");
        (await db.Follows.Select(f => f.IsSetupContent).ToListAsync()).Should().Equal(true);
        (await db.TelemetryEvents.Select(e => e.EventType).ToListAsync())
            .Should().BeEquivalentTo("exercise.reset", "exercise.lifecycle.transitioned");
        var resetPayload = await db.TelemetryEvents.Where(e => e.EventType == "exercise.reset").Select(e => e.Payload).SingleAsync();
        resetPayload.Should().Contain("\"posts\":2").And.NotContain("evaluatorNotes", "notes stay out of telemetry (B7)");
        (await db.OrgAuditEvents.IgnoreQueryFilters().CountAsync(e => e.ExerciseId == exercise.Id && e.Kind == ExerciseManagementService.ResetAuditKind))
            .Should().Be(1);

        // The people and their ways in are not. The participant is signed out, and signs in again as before.
        (await db.Accounts.SingleAsync()).Id.Should().Be(run.AccountId);
        (await db.ParticipantLinks.SingleAsync()).RevokedAt.Should().BeNull();
        (await db.Personas.CountAsync()).Should().Be(3);
        (await db.Sessions.CountAsync(s => s.ExerciseId == exercise.Id && s.StaffUserId == null)).Should().Be(0);
        (await db.Sessions.CountAsync(s => s.ExerciseId == exercise.Id)).Should().Be(1, "staff stay signed in");

        // A participant's file goes unless something kept still shows it.
        (await db.MediaAssets.Select(a => a.Id).ToListAsync()).Should().Contain(run.PictureInUse).And.NotContain(run.PhotoOfTheRun);
        store.Blobs.Should().HaveCount(2);

        // Every item waits again. The run sheet moved on, so an open one shows it.
        var items = await db.InjectItems.Include(i => i.Posts).ToListAsync();
        items.Should().HaveCount(4).And.OnlyContain(i => i.Status == "pending" && i.FiredScenarioTime == null && i.ShiftSeconds == 0);
        items.SelectMany(i => i.Posts).Should().OnlyContain(p => p.Status == "pending" && p.FiredPostId == null);
        items.Single(i => i.Title == "Reply to opening").Posts.Single().ReplyToPostId.Should().Be(posts.Single(p => p.Body == "Welcome").Id);
        var lost = items.Single(i => i.Title == "Reply to run");
        lost.Posts.Single().ReplyToPostId.Should().BeNull();
        lost.Notes.Should().Be($"Ask first. {RunSheetRestart.LostReplyAfterResetNote}");

        (await db.ContentItems.Select(s => new { s.Headline, s.Status }).ToListAsync()).Should().BeEquivalentTo(new[]
        {
            new { Headline = "Opening", Status = "published" },
            new { Headline = "On the run sheet", Status = "draft" },
            new { Headline = "On a timer", Status = "scheduled" },
        });

        // Nor does the server remember it.
        autonomy.GetOrCreate(exercise.Id).SwampedModeEnabled.Should().BeFalse();
        autonomy.GetOrCreate(exercise.Id).ExerciseDefault.Should().Be(AutonomyLevel.Suggest);
        host.Services.GetRequiredService<PauseTierRegistry>().GetTier(exercise.Id).Should().Be(PauseTier.Running);

        await using var other = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = neighbour });
        (await other.Posts.CountAsync()).Should().Be(1, "another exercise of the same customer is untouched");
        (await other.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == neighbour))
            .Should().Be(2, "another exercise keeps its evaluator notes");
    }

    [RequiresDockerFact]
    public async Task AStoryWrittenAfterAReset_IsPreparation_ForTheNextReset()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, store);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = ExerciseDuplicateEndpointTests.WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);
        (await ResetAsync(client, exercise.Id, exercise.Name)).StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id }))
        {
            var opening = await db.ContentItems.AsNoTracking().SingleAsync(s => s.Headline == "Opening");
            opening.Id = Guid.NewGuid();
            opening.Slug = "second";
            opening.Headline = "Written for the second run";
            opening.CreatedWallClock = DateTimeOffset.UtcNow;
            opening.PublishedWallClock = DateTimeOffset.UtcNow;
            db.Add(opening);
            (await db.Exercises.SingleAsync(e => e.Id == exercise.Id)).Status = "staged";
            await db.SaveChangesAsync();
        }

        using var second = await ResetAsync(client, exercise.Id, exercise.Name);

        second.StatusCode.Should().Be(HttpStatusCode.OK, "a dry run is cleared from staged");
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        (await read.ContentItems.SingleAsync(s => s.Headline == "Written for the second run")).Status.Should().Be("published");
    }

    [RequiresDockerFact]
    public async Task AStoryCorrectedDuringTheRun_GetsItsPreparedWordingBack()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, store);
        Guid photo;
        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id }))
        {
            photo = (await db.PostMediaItems.SingleAsync()).MediaAssetId;
            (await db.MediaAssets.SingleAsync(a => a.Id == photo)).UploadedByAccountId = (await db.Accounts.SingleAsync()).Id;
            var story = await db.ContentItems.SingleAsync(s => s.Headline == "On the run sheet");
            story.Headline = "CORRECTION: the bridge is open";
            story.BodyHtml = "<p>Open</p>";
            db.AddRange(
                NewRevision(story, 1, "edit", ExerciseDuplicateEndpointTests.FirstLive.AddHours(-1), new { headline = "First idea" }),
                NewRevision(
                    story,
                    2,
                    "correction",
                    During,
                    new
                    {
                        headline = "The bridge is closed",
                        dek = "Use the ferry",
                        bodyHtml = "<p>Closed</p>",
                        media = new[] { new { mediaId = photo, role = "inline", alt = "The bridge" } },
                        payload = new { deskNote = "x" },
                    }),
                NewRevision(story, 3, "correction", During.AddMinutes(5), new { headline = "The bridge may open" }));
            await db.SaveChangesAsync();
        }

        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = ExerciseDuplicateEndpointTests.WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);
        using var response = await ResetAsync(client, exercise.Id, exercise.Name);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        var after = await read.ContentItems.SingleAsync(s => s.Dek == "Use the ferry");
        after.Headline.Should().Be("The bridge is closed");
        after.BodyHtml.Should().Be("<p>Closed</p>");
        after.PayloadJson.Should().Contain("deskNote");
        after.Status.Should().Be("draft");
        (await read.ContentItemMedia.SingleAsync(m => m.ContentItemId == after.Id)).Alt.Should().Be("The bridge");
        (await read.MediaAssets.AnyAsync(a => a.Id == photo)).Should().BeTrue("the prepared wording shows it again");
    }

    [RequiresDockerFact]
    public async Task ResetOfADryRun_TakesItsStoriesOffThePage_AndKeepsOpeningContent()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, new InMemoryMediaStore());
        var staged = ExerciseDuplicateEndpointTests.FirstLive;
        await using (var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id }))
        {
            var row = await db.Exercises.SingleAsync(e => e.Id == exercise.Id);
            row.Status = "staged";
            row.FirstLiveAt = null;
            db.Add(new TelemetryEvent
            {
                EventId = $"{Guid.NewGuid()}",
                SchemaVersion = "v0",
                ExerciseId = exercise.Id,
                EventType = "exercise.lifecycle.transitioned",
                Channel = "system",
                Actor = new TelemetryActor { Kind = "system" },
                WallClockTime = staged,
                ScenarioTime = staged,
                TimeZone = "UTC",
                Payload = """{"from":"build","to":"staged"}""",
                EmittedAt = staged,
            });
            var test = await db.ContentItems.AsNoTracking().SingleAsync(s => s.Headline == "Opening");
            test.Id = Guid.NewGuid();
            test.Slug = "test";
            test.Headline = "TEST: dam failure";
            test.CreatedWallClock = During;
            test.PublishedWallClock = During;
            db.Add(test);
            (await db.Posts.SingleAsync(p => p.Body == "Welcome")).PinnedForAllAt = During;
            await db.SaveChangesAsync();
        }

        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);
        (await ResetAsync(client, exercise.Id, exercise.Name)).StatusCode.Should().Be(HttpStatusCode.OK);

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        (await read.ContentItems.SingleAsync(s => s.Headline == "TEST: dam failure")).Status.Should().Be("draft", "never lost, only taken off the page");
        (await read.ContentItems.SingleAsync(s => s.Headline == "Opening")).Status.Should().Be("published");
        (await read.Posts.AnyAsync(p => p.PinnedForAllAt != null)).Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task Reset_WhileARunSheetPostIsGoingOut_ChangesNothing()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, new InMemoryMediaStore());
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        (await db.InjectItemPosts.FirstAsync()).ClaimedAt = DateTimeOffset.UtcNow;
        await db.SaveChangesAsync();
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        using var refused = await ResetAsync(client, exercise.Id, exercise.Name);

        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString()
            .Should().Be(ExerciseManagementService.ResetBusyReason);
        (await db.Posts.CountAsync()).Should().Be(4);
        (await db.Exercises.AsNoTracking().SingleAsync(e => e.Id == exercise.Id)).Status.Should().Be("completed");
    }

    [RequiresDockerFact]
    public async Task Reset_WithAnotherName_OrInAnotherState_ClearsNothing()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var exercise = await ExerciseDuplicateEndpointTests.SeedAsync(_fixture, world, new InMemoryMediaStore());
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

        (await ResetAsync(client, exercise.Id, "something else")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        foreach (var state in new[] { "build", "live", "paused", "archived" })
        {
            await using (var set = _fixture.CreateContext())
            {
                await set.Exercises.Where(e => e.Id == exercise.Id).ExecuteUpdateAsync(row => row.SetProperty(e => e.Status, state));
            }

            using var refused = await ResetAsync(client, exercise.Id, exercise.Name);
            refused.StatusCode.Should().Be(HttpStatusCode.Conflict, "{0}", state);
            (await refused.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("reason").GetString()
                .Should().Be(ExerciseManagementService.NotResettableReason);
            (await client.GetAsync(Route(exercise.Id))).StatusCode.Should().Be(HttpStatusCode.Conflict);
        }

        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id });
        (await db.Posts.CountAsync()).Should().Be(4);
    }

    private static Uri Route(Guid exerciseId) => new($"/api/org/exercises/{exerciseId}/reset", UriKind.Relative);

    private static Task<HttpResponseMessage> ResetAsync(HttpClient client, Guid exerciseId, string confirmName) =>
        client.PostAsJsonAsync(Route(exerciseId), new { confirmName });

    /// <summary>What a run leaves on top of <see cref="ExerciseDuplicateEndpointTests.SeedAsync"/>.</summary>
    private async Task<(Guid AccountId, Guid PictureInUse, Guid PhotoOfTheRun)> SeedRunAsync(Guid id)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = id });
        var account = await db.Accounts.SingleAsync();
        var mayor = await db.Personas.SingleAsync(p => p.Handle == "@mayor");
        var rosa = await db.Personas.SingleAsync(p => p.Handle == "@rosa");
        var opening = await db.Posts.SingleAsync(p => p.Body == "Welcome");
        opening.EditCount = 1;
        var photo = (await db.PostMediaItems.SingleAsync()).MediaAssetId;
        foreach (var asset in await db.MediaAssets.Where(a => a.Id == photo || a.Id == mayor.AvatarMediaId).ToListAsync())
        {
            asset.UploadedByAccountId = account.Id;
        }

        var conversation = new DmConversation { Id = Guid.NewGuid(), ExerciseId = id, PersonaLowId = Min(mayor.Id, rosa.Id), PersonaHighId = Max(mayor.Id, rosa.Id) };
        db.AddRange(
            new PostReaction { Id = Guid.NewGuid(), ExerciseId = id, PostId = opening.Id, PersonaId = rosa.Id, Kind = "like", CreatedScenarioTime = During },
            new PostEdit { Id = Guid.NewGuid(), ExerciseId = id, PostId = opening.Id, EditNumber = 1, PreviousBody = "Hi", ActingHumanId = "x" },
            conversation,
            new DmMessage
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                ConversationId = conversation.Id,
                SenderPersonaId = rosa.Id,
                Sequence = 1,
                Body = "Hello",
                ClientMessageId = "1",
                Origin = "participant",
                ActingHumanId = "x",
            },
            new ContentItemRevision
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                ContentItemId = (await db.ContentItems.FirstAsync(s => s.Headline == "Opening")).Id,
                Number = 1,
                Kind = "publish",
                ScenarioTime = During,
                WallClock = During,
                ActingHumanId = "x",
            },
            new ParticipantLink { Id = Guid.NewGuid(), ExerciseId = id, AccountId = account.Id, TokenHash = $"{Guid.NewGuid():N}", IssuedAt = During },
            NewSession(id, account.Id, staff: null),
            NewSession(id, accountId: null, staff: Guid.NewGuid()));
        await db.SaveChangesAsync();
        return (account.Id, mayor.AvatarMediaId!.Value, photo);
    }

    private static ContentItemRevision NewRevision(ContentItem story, int number, string kind, DateTimeOffset at, object snapshot) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = story.ExerciseId,
        ContentItemId = story.Id,
        Number = number,
        Kind = kind,
        SnapshotJson = JsonSerializer.Serialize(snapshot),
        ScenarioTime = at,
        WallClock = at,
        ActingHumanId = "x",
    };

    // SQL Server orders ids its own way, and the table keeps the lower one first.
    private static Guid Min(Guid a, Guid b) => new System.Data.SqlTypes.SqlGuid(a).CompareTo(new System.Data.SqlTypes.SqlGuid(b)) < 0 ? a : b;

    private static Guid Max(Guid a, Guid b) => Min(a, b) == a ? b : a;

    private static Session NewSession(Guid exerciseId, Guid? accountId, Guid? staff) => new()
    {
        Id = Guid.NewGuid(),
        TokenHash = $"{Guid.NewGuid():N}",
        Kind = staff is null ? "participant" : "staff",
        ExerciseId = exerciseId,
        PrincipalId = "x",
        AccountId = accountId,
        StaffUserId = staff,
        Role = staff is null ? "participant" : "controller",
        ActingHumanId = "x",
        IssuedAt = DateTimeOffset.UtcNow,
        ExpiresAt = DateTimeOffset.UtcNow.AddHours(1),
    };

    /// <summary>An evaluator's notes on the run: one on a moment, one on a post, and optionally one archived.</summary>
    private async Task SeedEvaluatorNotesAsync(Guid exerciseId, string onPost, bool archivedToo)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var post = await db.Posts.SingleAsync(p => p.Body == onPost);
        EvaluatorNote NewNote(string anchorKind, Guid? anchorPostId, DateTimeOffset? deletedAt = null) => new()
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorStaffUserId = Guid.NewGuid(),
            Category = EvaluatorNote.DefaultCategory,
            Body = "Checked the feed.",
            AnchorKind = anchorKind,
            AnchorPostId = anchorPostId,
            AnchorScenarioTime = During,
            CreatedScenarioTime = During,
            CreatedWallClock = During,
            DeletedAt = deletedAt,
        };
        db.AddRange(NewNote(EvaluatorNotePolicy.AnchorMoment, null), NewNote(EvaluatorNotePolicy.AnchorPost, post.Id));
        if (archivedToo)
        {
            db.Add(NewNote(EvaluatorNotePolicy.AnchorMoment, null, deletedAt: During));
        }

        await db.SaveChangesAsync();
    }

    private async Task<Guid> SeedNeighbourAsync(OrgAdminTestWorld.SeededWorld world)
    {
        var id = Guid.NewGuid();
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = id });
        var persona = new Persona { Id = Guid.NewGuid(), ExerciseId = id, DisplayName = "N", Handle = "@n", Kind = "persona" };
        db.AddRange(
            new Exercise { Id = id, OrganizationId = world.OwnOrganizationId, Name = "Neighbour", TimeZone = "UTC", Status = "completed" },
            persona,
            new Post
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                AuthorPersonaId = persona.Id,
                Body = "Theirs",
                Origin = "participant",
                ActingHumanId = "x",
                CreatedScenarioTime = During,
                CreatedWallClock = During,
            });
        await db.SaveChangesAsync();
        return id;
    }
}
