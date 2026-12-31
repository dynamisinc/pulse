namespace Pulse.WebApi.Tests.Features.ExerciseLifecycleAdmin;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.AvatarLibrary;
using Xunit;

/// <summary>
/// exercise-build-golive/06 (#76): <c>POST /api/org/exercises/{exerciseId}/duplicate</c> over the real pipeline and real
/// SQL. The foreign-tenant 404 is proven with every other id route in <see cref="OrgExerciseByIdIsolationTests"/>.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class ExerciseDuplicateEndpointTests
{
    internal static readonly DateTimeOffset FirstLive = DateTimeOffset.UtcNow.AddDays(-1);
    private static readonly DateTimeOffset Before = FirstLive.AddDays(-1);
    private static readonly DateTimeOffset During = FirstLive.AddHours(1);

    private readonly MsSqlContainerFixture _fixture;

    /// <summary>Creates the suite over the shared real-SQL fixture.</summary>
    /// <param name="fixture">The shared migrated database.</param>
    public ExerciseDuplicateEndpointTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task Duplicate_CopiesWhatWasPrepared_AndNothingOfTheRunOrItsPlayers()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var source = await SeedAsync(_fixture, world, store);
        await SeedEvaluatorNotesAsync(source.Id);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);

        using var response = await DuplicateAsync(client, source.Id, name: null);

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        var copyId = Guid.Parse(body.GetProperty("exercise").GetProperty("exerciseId").GetString()!);
        body.GetProperty("exercise").GetProperty("name").GetString().Should().Be($"Copy of {source.Name}");
        body.GetProperty("exercise").GetProperty("status").GetString().Should().Be("build");
        var copied = body.GetProperty("copied");
        copied.GetProperty("personas").GetInt32().Should().Be(2);
        copied.GetProperty("posts").GetInt32().Should().Be(2);
        copied.GetProperty("stories").GetInt32().Should().Be(3);
        copied.GetProperty("runSheetItems").GetInt32().Should().Be(3);
        copied.GetProperty("runSheetItemsLeftOut").GetInt32().Should().Be(1, "it posts as a real participant");
        copied.GetProperty("repliesToFix").GetInt32().Should().Be(1);
        copied.GetProperty("filesMissing").GetInt32().Should().Be(0);

        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = copyId });
        var exercise = await db.Exercises.SingleAsync(e => e.Id == copyId);
        exercise.OrganizationId.Should().Be(world.OwnOrganizationId);
        exercise.WorldName.Should().Be("Riverside");
        exercise.FirstLiveAt.Should().BeNull();
        exercise.Hostname.Should().NotBeNull().And.NotBe(source.Hostname);

        // The cast, without the account made for a real participant.
        var personas = await db.Personas.ToListAsync();
        personas.Select(p => p.Handle).Should().BeEquivalentTo("@mayor", "@fake_mayor");
        var mayor = personas.Single(p => p.Handle == "@mayor");
        personas.Single(p => p.Handle == "@fake_mayor").ImitatesPersonaId.Should().Be(mayor.Id);

        // Its picture is a file of its own, so deleting either exercise leaves the other whole.
        var picture = await db.MediaAssets.SingleAsync(a => a.Id == mayor.AvatarMediaId);
        picture.BlobName.Should().StartWith($"{copyId}/");
        store.Blobs.Should().ContainKey(picture.BlobName);
        exercise.BrandLogoMediaId.Should().Be(picture.Id, "the sign-in page logo is the copy's own file too");
        (await db.MediaAssets.CountAsync()).Should().Be(2, "the picture in use and the staff library, not the participant's photo");

        // Opening posts and their thread; not a post of the run, and not a reply to one.
        var posts = await db.Posts.ToListAsync();
        posts.Select(p => p.Body).Should().BeEquivalentTo("Welcome", "More below");
        posts.Single(p => p.Body == "More below").ParentPostId.Should().Be(posts.Single(p => p.Body == "Welcome").Id);
        posts.Should().OnlyContain(p => p.AuthorPersonaId == mayor.Id && p.IsSetupContent);

        // Every item waits again; a reply target follows its copy, and one from the run is dropped and noted.
        var items = await db.InjectItems.Include(i => i.Posts).ToListAsync();
        items.Should().OnlyContain(i => i.Status == "pending" && i.FiredScenarioTime == null && i.ShiftSeconds == 0);
        items.SelectMany(i => i.Posts).Should().OnlyContain(p => p.Status == "pending" && p.FiredPostId == null && p.PersonaId == mayor.Id);
        items.Single(i => i.Title == "Reply to opening").Posts.Single().ReplyToPostId.Should().Be(posts.Single(p => p.Body == "Welcome").Id);
        var lost = items.Single(i => i.Title == "Reply to run");
        lost.Posts.Single().ReplyToPostId.Should().BeNull();
        lost.Notes.Should().Be($"Ask first. {RunSheetRestart.LostReplyNote}");

        // Opening story stays published; the fired and the scheduled ones wait again; the reporter's own one stays behind.
        var stories = await db.ContentItems.ToListAsync();
        stories.Select(s => (s.Headline, s.Status)).Should().BeEquivalentTo(
            [("Opening", "published"), ("On the run sheet", "draft"), ("On a timer", "scheduled")]);
        stories.Should().OnlyContain(s => s.PublishedScenarioTime == null || s.Headline == "Opening");
        stories.Single(s => s.Headline == "Opening").PayloadJson.Should().Contain(picture.Id.ToString());
        items.Single(i => i.Title == "Story").ContentItemId.Should().Be(stories.Single(s => s.Headline == "On the run sheet").Id);

        (await db.Follows.CountAsync()).Should().Be(1);
        (await db.Accounts.AnyAsync()).Should().BeFalse();
        (await db.Enrollments.Select(e => new { e.PersonId, e.Role }).ToListAsync())
            .Should().Equal(new { PersonId = (Guid?)world.CallerStaffUserId, Role = "planner" });
        (await db.TelemetryEvents.Select(e => e.EventType).ToListAsync()).Should().Equal(ExerciseManagementService.DuplicatedEventType);
        (await db.OrgAuditEvents.IgnoreQueryFilters().CountAsync(e => e.ExerciseId == copyId)).Should().Be(1);
        (await db.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == copyId))
            .Should().Be(0, "an evaluator's notes are a record of one run, left behind");

        // The source is only read.
        await using var before = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = source.Id });
        (await before.Posts.CountAsync()).Should().Be(4);
        (await before.EvaluatorNotes.IgnoreQueryFilters().CountAsync(n => n.ExerciseId == source.Id))
            .Should().Be(2, "the source keeps its notes");
        (await before.Exercises.SingleAsync(e => e.Id == source.Id)).Status.Should().Be("completed");
        (await before.ContentItems.CountAsync(s => s.Status == "published")).Should().Be(4);
    }

    [RequiresDockerFact]
    public async Task Duplicate_NumbersItsOwnName_AndRefusesAGivenNameInUse()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var source = await SeedAsync(_fixture, world, store);
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);
        (await DuplicateAsync(client, source.Id, name: null)).StatusCode.Should().Be(HttpStatusCode.Created);

        var second = await (await DuplicateAsync(client, source.Id, name: null)).Content.ReadFromJsonAsync<JsonElement>();
        second.GetProperty("exercise").GetProperty("name").GetString().Should().Be($"Copy of {source.Name} (2)");

        (await DuplicateAsync(client, source.Id, name: source.Name)).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [RequiresDockerFact]
    public async Task Duplicate_WithAFileStorageLost_StillCopies_AndSaysSo()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var source = await SeedAsync(_fixture, world, store);
        store.Blobs.Clear();
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);

        using var response = await DuplicateAsync(client, source.Id, "Second run");

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("copied").GetProperty("filesMissing").GetInt32().Should().Be(2);
        var copyId = Guid.Parse(body.GetProperty("exercise").GetProperty("exerciseId").GetString()!);
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = copyId });
        (await db.Personas.SingleAsync(p => p.Handle == "@mayor")).AvatarMediaId.Should().BeNull();
        (await db.Exercises.SingleAsync(e => e.Id == copyId)).BrandLogoMediaId.Should().BeNull();
    }

    [RequiresDockerFact]
    public async Task Duplicate_WhenStorageFails_MakesNoExercise()
    {
        var world = await OrgAdminTestWorld.SeedAsync(_fixture, ExerciseAdminRoles.OrgAdmin);
        var store = new InMemoryMediaStore();
        var source = await SeedAsync(_fixture, world, store);
        store.SaveFault = new InvalidOperationException("storage is down");
        await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
        await using var host = WithStore(factory, store);
        using var client = OrgAdminTestWorld.CreateClient(host, world.Token);

        using var response = await DuplicateAsync(client, source.Id, "Second run");

        response.StatusCode.Should().Be(HttpStatusCode.InternalServerError);
        await using var db = _fixture.CreateContext();
        (await db.Exercises.CountAsync(e => e.OrganizationId == world.OwnOrganizationId)).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Duplicate_ByAControllerOrEvaluator_Is403()
    {
        foreach (var role in new[] { ExerciseAdminRoles.Controller, "evaluator" })
        {
            var world = await OrgAdminTestWorld.SeedAsync(_fixture, role);
            await using var factory = new OrgAdminProbeFactory(_fixture.ConnectionString!);
            using var client = OrgAdminTestWorld.CreateClient(factory, world.Token);

            using var response = await DuplicateAsync(client, world.OwnExercise.Id, "Second run");

            response.StatusCode.Should().Be(HttpStatusCode.Forbidden, "{0}", role);
        }
    }

    private static Task<HttpResponseMessage> DuplicateAsync(HttpClient client, Guid exerciseId, string? name) =>
        client.PostAsJsonAsync(new Uri($"/api/org/exercises/{exerciseId}/duplicate", UriKind.Relative), new { name });

    internal static WebApplicationFactory<Program> WithStore(OrgAdminProbeFactory factory, InMemoryMediaStore store) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<IMediaStore>(store);
            services.AddSingleton<IMediaBlobReader>(store);
        }));

    /// <summary>An evaluator's notes on the run: one on a moment, one on the source's opening post.</summary>
    private async Task SeedEvaluatorNotesAsync(Guid exerciseId)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var post = await db.Posts.FirstAsync(p => p.Body == "Welcome");
        EvaluatorNote NewNote(string anchorKind, Guid? anchorPostId) => new()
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
        };
        db.AddRange(NewNote(EvaluatorNotePolicy.AnchorMoment, null), NewNote(EvaluatorNotePolicy.AnchorPost, post.Id));
        await db.SaveChangesAsync();
    }

    /// <summary>A completed exercise with prepared content and a run's worth of leftovers.</summary>
    internal static async Task<Exercise> SeedAsync(
        MsSqlContainerFixture fixture, OrgAdminTestWorld.SeededWorld world, InMemoryMediaStore store)
    {
        var id = world.OwnExercise.Id;
        await using var db = fixture.CreateContext(new ExerciseContext { CurrentExerciseId = id });
        var exercise = await db.Exercises.SingleAsync(e => e.Id == id);
        exercise.Status = "completed";
        exercise.FirstLiveAt = FirstLive;
        exercise.WorldName = "Riverside";
        exercise.Hostname = $"run-{Guid.NewGuid():N}";

        MediaAsset NewAsset(string uploader)
        {
            var assetId = Guid.NewGuid();
            var asset = new MediaAsset
            {
                Id = assetId,
                ExerciseId = id,
                Kind = "image",
                ContentType = "image/png",
                BlobName = MediaBlobNames.Build(id, assetId, "png"),
                Bytes = 3,
                OriginalFileName = "a.png",
                UploadedByHumanId = uploader,
                CreatedScenarioTime = Before,
                CreatedWallClock = Before,
            };
            store.Blobs[asset.BlobName] = ("image/png", [1, 2, 3]);
            db.Add(asset);
            return asset;
        }

        // The mayor's picture was a participant's upload (it is in use, so it comes along); then the staff library; then a photo.
        var picture = NewAsset("participant-1");
        NewAsset(world.CallerStaffUserId.ToString());
        var photo = NewAsset("participant-1");
        exercise.BrandLogoMediaId = picture.Id;
        await db.SaveChangesAsync();

        Persona NewPersona(string handle, Guid? avatar = null, Guid? imitates = null)
        {
            var persona = new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                DisplayName = handle,
                Handle = handle,
                Kind = "persona",
                AvatarMediaId = avatar,
                ImitatesPersonaId = imitates,
            };
            db.Add(persona);
            return persona;
        }

        var mayor = NewPersona("@mayor", picture.Id);
        var fake = NewPersona("@fake_mayor", imitates: mayor.Id);
        var rosa = NewPersona("@rosa");
        var enrollment = new Enrollment { Id = Guid.NewGuid(), ExerciseId = id, Role = "participant", PersonaId = rosa.Id, CreatedAt = Before };
        db.AddRange(enrollment, new Account
        {
            Id = Guid.NewGuid(),
            ExerciseId = id,
            Username = "rosa",
            DisplayName = "Rosa",
            EnrollmentId = enrollment.Id,
            CitizenPersonaId = rosa.Id,
            CreatedAt = Before,
        });
        db.AddRange(NewFollow(id, fake.Id, mayor.Id, setup: true), NewFollow(id, mayor.Id, fake.Id, setup: false));
        await db.SaveChangesAsync();

        Post NewPost(Persona author, string text, bool setup, Guid? parent = null)
        {
            var post = new Post
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                AuthorPersonaId = author.Id,
                Body = text,
                CreatedScenarioTime = setup ? Before : During,
                CreatedWallClock = setup ? Before : During,
                Origin = author == rosa ? "participant" : "controller-as-persona",
                ActingHumanId = "x",
                ParentPostId = parent,
                IsSetupContent = setup,
            };
            db.Add(post);
            return post;
        }

        var opening = NewPost(mayor, "Welcome", setup: true);
        NewPost(mayor, "More below", setup: true, opening.Id);
        var run = NewPost(rosa, "During the run", setup: false);
        NewPost(mayor, "Set-up reply to the run", setup: true, run.Id);
        db.Add(new PostMediaItem { Id = Guid.NewGuid(), ExerciseId = id, PostId = run.Id, MediaAssetId = photo.Id, Alt = "A" });

        var outlet = new Outlet { Id = Guid.NewGuid(), ExerciseId = id, ChannelId = "news", Slug = "herald", Name = "Herald", SkinKey = "s", PairedPersonaId = mayor.Id };
        db.Add(outlet);
        await db.SaveChangesAsync();

        ContentItem NewStory(string headline, DateTimeOffset created, DateTimeOffset published, string origin = "controller")
        {
            var story = new ContentItem
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                ChannelId = "news",
                Kind = "article",
                OutletId = outlet.Id,
                Slug = $"{Guid.NewGuid():N}",
                Status = "published",
                Headline = headline,
                PayloadJson = $$"""{"mediaId":"{{picture.Id}}"}""",
                CreatedScenarioTime = created,
                CreatedWallClock = created,
                PublishedScenarioTime = published,
                PublishedWallClock = published,
                Origin = origin,
                ActingHumanId = "x",
                RevisionCount = 1,
            };
            db.Add(story);
            return story;
        }

        NewStory("Opening", Before, Before);
        var fired = NewStory("On the run sheet", Before, During);
        NewStory("On a timer", Before, During).ScheduledScenarioTime = During;
        NewStory("Written by a player", During, During, "participant");

        InjectItem NewItem(string title, Persona? author, Guid? replyTo = null, Guid? story = null)
        {
            var item = new InjectItem
            {
                Id = Guid.NewGuid(),
                ExerciseId = id,
                Kind = story is null ? "post" : "content",
                Title = title,
                Notes = title == "Reply to run" ? "Ask first." : null,
                Status = "fired",
                FiredScenarioTime = During,
                ShiftSeconds = 12,
                CreatedByHumanId = world.CallerStaffUserId,
                ContentItemId = story,
            };
            if (author is not null)
            {
                item.Posts.Add(new InjectItemPost
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = id,
                    InjectItemId = item.Id,
                    PersonaId = author.Id,
                    Text = title,
                    Status = "fired",
                    ReplyToPostId = replyTo,
                    FiredPostId = run.Id,
                });
            }

            db.Add(item);
            return item;
        }

        NewItem("Reply to opening", mayor, opening.Id);
        NewItem("Reply to run", mayor, run.Id);
        NewItem("As Rosa", rosa);
        NewItem("Story", null, story: fired.Id);
        await db.SaveChangesAsync();
        return exercise;
    }

    private static Follow NewFollow(Guid exerciseId, Guid follower, Guid followee, bool setup) => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        FollowerPersonaId = follower,
        FolloweePersonaId = followee,
        CreatedScenarioTime = Before,
        CreatedWallClock = Before,
        IsSetupContent = setup,
    };
}
