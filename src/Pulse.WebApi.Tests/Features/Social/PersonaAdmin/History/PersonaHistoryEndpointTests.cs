namespace Pulse.WebApi.Tests.Features.Social.PersonaAdmin.History;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.Core.Features.Generation.Models;
using Pulse.Core.Features.Generation.Services;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Ops.OrgAdminSeed;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.Engagement;
using Pulse.WebApi.Features.Social.PersonaAdmin.History;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Social.PersonaAdmin;
using Xunit;

/// <summary>
/// Persona-management 04 (#56) over the REAL host and database: the staff history routes. Add is all or nothing through
/// the post ingest funnel (setup content, the given time, one telemetry event each); every refusal text; the time limit
/// with the clock started and not; the lifecycle rule; the gates; isolation (another exercise's persona is the bare 404
/// on every route, and nothing is written there); the staff list; removing a history post (planners too; setup posts of
/// that persona only; soft, with no live push); no live push or engine observer call for added history; AI drafts over
/// the Fake provider, the 503 without a provider or when it fails, and the per-staff-user rate limit.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class PersonaHistoryEndpointTests
{
    private const string ProbeText = "Coffee on the porch before work.";

    private readonly MsSqlContainerFixture _fixture;
    private readonly PersonaAdminSeeder _seeder;

    public PersonaHistoryEndpointTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seeder = new PersonaAdminSeeder(fixture);
    }

    // ---- Add -------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Add_WritesSetupPosts_AtTheGivenTimes_WithOnePostEventEach_AndAnswersTheStaffShape()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var staffUserId = Guid.NewGuid();
        var token = await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")], staffUserId: staffUserId);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, token);

        var older = new DateTimeOffset(2025, 11, 1, 7, 15, 0, TimeSpan.Zero);
        var newer = new DateTimeOffset(2026, 2, 14, 18, 42, 30, TimeSpan.Zero);
        var response = await AddAsync(client, persona,
            Item("<b>Back</b> from the lake<script>alert(1)</script>", older, new { like = 12, repost = 2 }),
            Item(ProbeText, newer));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        var body = await ReadArrayAsync(response);
        body.Should().HaveCount(2);
        body.Should().OnlyContain(post => post.GetProperty("origin").GetString() == "controller-as-persona");
        body.Should().OnlyContain(post => post.GetProperty("actingHumanId").GetString() == staffUserId.ToString());
        body[0].GetProperty("text").GetString().Should().Be("Back from the lake", "the funnel strips markup (NFR-004)");
        body[0].GetProperty("counts").GetProperty("like").GetInt32().Should().Be(12, "the baseline rules apply");

        var posts = await ReadPostsAsync(exercise.Id);
        posts.Should().HaveCount(2);
        posts.Should().OnlyContain(post => post.IsSetupContent, "backdated history is setup content");
        posts.Should().OnlyContain(post => post.AuthorPersonaId == persona && post.ParentPostId == null);
        posts.Select(post => post.CreatedScenarioTime).Should().BeEquivalentTo(
            [older, newer], "the given scenario time is kept verbatim");

        var events = await ReadTelemetryAsync(exercise.Id);
        events.Should().HaveCount(2, "one XC-004 post event per post, nothing else");
        events.Should().OnlyContain(e => e.EventType == "post" && e.Origin == "controller-as-persona" && e.TimeZone == "UTC");
        foreach (var post in posts)
        {
            events.Should().ContainSingle(e => e.Target!.EntityId == post.Id.ToString())
                .Which.ScenarioTime.Should().Be(post.CreatedScenarioTime, "the event carries the backdated instant");
        }
    }

    [RequiresDockerFact]
    public async Task Add_IsAllOrNothing_ABadItemRefusesTheRequest_NamingIt_AndWritesNothing()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var past = DateTimeOffset.UtcNow.AddDays(-5);

        var badBaseline = await AddAsync(client, persona,
            Item("one", past), Item("two", past.AddMinutes(5)), Item("three", past.AddMinutes(9), new { like = 2_000_000 }));
        var tooLong = await AddAsync(client, persona, Item("one", past), Item(new string('x', 2_001), past.AddMinutes(1)));
        var blank = await AddAsync(client, persona, Item("<p> </p>", past));

        badBaseline.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(badBaseline)).Should().Be("Item 3: engagementBaseline values must be between 0 and 1000000.");
        tooLong.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(tooLong)).Should().Be("Item 2: text must be at most 2000 characters.");
        blank.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(blank)).Should().Be("Item 1: text is required.");

        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty("a refused batch writes no post");
        (await ReadTelemetryAsync(exercise.Id)).Should().BeEmpty("a refused batch writes no event");
    }

    [RequiresDockerFact]
    public async Task Add_BodyRefusals_Are400_415_WithTheirTexts()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var malformed = await PostRawAsync(client, HistoryUri(persona), "{not json");
        var empty = await PostRawAsync(client, HistoryUri(persona), "{\"items\":[]}");
        var badTime = await PostRawAsync(client, HistoryUri(persona), "{\"items\":[{\"text\":\"a\",\"scenarioTime\":\"soon\"}]}");
        var text = await PostRawAsync(client, HistoryUri(persona), "{\"items\":[]}", "text/plain");

        malformed.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(malformed)).Should().Be(PersonaHistoryMessages.AddBodyInvalid);
        (await PersonaAdminHttp.ReadMessageAsync(empty)).Should().Be(PersonaHistoryMessages.ItemCountInvalid);
        (await PersonaAdminHttp.ReadMessageAsync(badTime)).Should().Be("Item 1: scenarioTime must be an ISO-8601 instant.");
        text.StatusCode.Should().Be(HttpStatusCode.UnsupportedMediaType);
        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task Add_BeforeTheClockStarts_TheLimitIsNow()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var future = await AddAsync(client, persona, Item("ok", DateTimeOffset.UtcNow.AddDays(-1)), Item("later", DateTimeOffset.UtcNow.AddMinutes(10)));
        var past = await AddAsync(client, persona, Item("ok", DateTimeOffset.UtcNow.AddMinutes(-1)));

        future.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(future)).Should()
            .StartWith("Item 2: the time must be before ").And.EndWith(" (scenario time).");
        past.StatusCode.Should().Be(HttpStatusCode.Created, "a minute ago is before now");
        (await ReadPostsAsync(exercise.Id)).Should().ContainSingle("only the accepted request wrote");
    }

    [RequiresDockerFact]
    public async Task Add_AfterTheClockStarts_TheLimitIsTheClockStart_NotNow()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var clockStart = new DateTimeOffset(2025, 3, 1, 9, 0, 0, TimeSpan.Zero);
        await SeedClockStartAsync(exercise.Id, clockStart);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var atStart = await AddAsync(client, persona, Item("at the start", clockStart));
        var afterStartBeforeNow = await AddAsync(client, persona, Item("after start", clockStart.AddDays(30)));
        var justBefore = await AddAsync(client, persona, Item("just before", clockStart.AddMinutes(-1)));

        atStart.StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await PersonaAdminHttp.ReadMessageAsync(atStart)).Should()
            .Be("Item 1: the time must be before 2025-03-01 09:00 (scenario time).", "strictly before the clock start");
        afterStartBeforeNow.StatusCode.Should().Be(HttpStatusCode.BadRequest, "the clock start, not now, is the limit");
        justBefore.StatusCode.Should().Be(HttpStatusCode.Created);

        var post = (await ReadPostsAsync(exercise.Id)).Should().ContainSingle().Subject;
        post.CreatedScenarioTime.Should().Be(clockStart.AddMinutes(-1), "a started clock never overrides a setup post's time");
    }

    [RequiresDockerFact]
    public async Task AddAndGenerate_AreOpenInBuildStagedAndLegacyScheduled_And409Otherwise()
    {
        foreach (var status in new[] { "build", "staged", "scheduled" })
        {
            var (client, persona, factory) = await ControllerOnAsync(status);
            using (factory)
            using (client)
            {
                (await AddAsync(client, persona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2)))).StatusCode
                    .Should().Be(HttpStatusCode.Created, $"history is open in {status}");
                (await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 })).StatusCode
                    .Should().Be(HttpStatusCode.OK, $"generation is open in {status}");
            }
        }

        foreach (var status in new[] { "live", "paused", "completed", "active" })
        {
            var (client, persona, factory) = await ControllerOnAsync(status);
            using (factory)
            using (client)
            {
                var add = await AddAsync(client, persona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2)));
                add.StatusCode.Should().Be(HttpStatusCode.Conflict, $"history is closed in {status}");
                (await PersonaAdminHttp.ReadMessageAsync(add)).Should().Be(PersonaHistoryMessages.LifecycleClosed);

                var generate = await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 });
                generate.StatusCode.Should().Be(HttpStatusCode.Conflict);
                (await PersonaAdminHttp.ReadMessageAsync(generate)).Should().Be(PersonaHistoryMessages.LifecycleClosed);

                (await ListAsync(client, persona)).StatusCode.Should().Be(HttpStatusCode.OK, "the list is open in every state");
            }
        }
    }

    [RequiresDockerFact]
    public async Task AnArchivedPersona_Is409_OnAddAndGenerate()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await using (var write = _fixture.CreateContext())
        {
            var row = await write.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == persona);
            row.ArchivedAt = DateTimeOffset.UtcNow;
            await write.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var add = await AddAsync(client, persona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2)));
        var generate = await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 });

        add.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(add)).Should().Be(PersonaHistoryMessages.PersonaArchived);
        generate.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await PersonaAdminHttp.ReadMessageAsync(generate)).Should().Be(PersonaHistoryMessages.PersonaArchived);
        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty();
    }

    // ---- Isolation and gates --------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AnotherExercisesPersona_IsTheBare404_OnEveryRoute_AndNothingIsWrittenThere()
    {
        var mine = await _seeder.SeedExerciseAsync("build");
        var theirs = await _seeder.SeedExerciseAsync("build");
        var theirPersona = await _seeder.SeedPersonaAsync(theirs.Id);
        await SeedPostAsync(theirs.Id, theirPersona, DateTimeOffset.UtcNow.AddDays(-9), setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(mine.Host, await _seeder.SeedControllerSessionAsync(mine.Id));

        var responses = new[]
        {
            await AddAsync(client, theirPersona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2))),
            await ListAsync(client, theirPersona),
            await GenerateAsync(client, theirPersona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 }),
            await AddAsync(client, Guid.NewGuid(), Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2))),
            await ListAsync(client, Guid.NewGuid()),
        };

        foreach (var response in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, "another exercise's persona reads exactly like an unknown id");
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare");
        }

        (await ReadPostsAsync(theirs.Id)).Should().ContainSingle("nothing was written into the other exercise");
        (await ReadPostsAsync(mine.Id)).Should().BeEmpty();
        (await ReadTelemetryAsync(theirs.Id)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task TheGates_RefuseParticipant_SharedReadOnly_ReadOnlyStaff_Evaluator_AndUnassignedStaff()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var other = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var history = await SeedPostAsync(exercise.Id, persona, DateTimeOffset.UtcNow.AddDays(-9), setup: true);
        using var factory = _seeder.CreateFactory();

        var tokens = new Dictionary<string, string>
        {
            ["participant"] = await _seeder.SeedParticipantSessionAsync(exercise.Id),
            ["shared read-only"] = await _seeder.SeedReadOnlySessionAsync(exercise.Id),
            ["evaluator"] = await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "evaluator")]),
            ["unassigned staff"] = await _seeder.SeedStaffSessionAsync(exercise.Id, [(other.Id, "controller")]),
        };
        var readOnlyStaff = await _seeder.SeedStaffSessionAsync(
            exercise.Id, [(exercise.Id, "controller")], configure: session => session.IsReadOnly = true);

        foreach (var (who, token) in tokens)
        {
            using var client = factory.CreateClientFor(exercise.Host, token);
            foreach (var response in new[]
            {
                await AddAsync(client, persona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2))),
                await ListAsync(client, persona),
                await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 }),
                await DeleteAsync(client, persona, history),
            })
            {
                response.StatusCode.Should().BeOneOf([HttpStatusCode.Unauthorized, HttpStatusCode.Forbidden], $"a {who} is refused");
            }
        }

        using (var client = factory.CreateClientFor(exercise.Host, readOnlyStaff))
        {
            (await AddAsync(client, persona, Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2)))).StatusCode
                .Should().Be(HttpStatusCode.Forbidden, "a read-only session never writes (COR-015)");
            (await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 })).StatusCode
                .Should().Be(HttpStatusCode.Forbidden);
            (await DeleteAsync(client, persona, history)).StatusCode
                .Should().Be(HttpStatusCode.Forbidden, "a read-only session never removes history");
            (await ListAsync(client, persona)).StatusCode.Should().Be(HttpStatusCode.OK, "a read-only staff session still reads");
        }

        var posts = await ReadPostsAsync(exercise.Id);
        posts.Should().ContainSingle("no refused caller wrote");
        posts[0].DeletedAt.Should().BeNull("no refused caller removed the history post");
    }

    // ---- Delete ----------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Delete_ByAPlanner_SoftDeletesTheSetupPost_AtItsOwnScenarioTime_204_WithNoPushAndNoEvent()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var at = new DateTimeOffset(2025, 9, 3, 7, 30, 0, TimeSpan.Zero);
        var history = await SeedPostAsync(exercise.Id, persona, at, setup: true);
        var kept = await SeedPostAsync(exercise.Id, persona, at.AddDays(1), setup: true);
        var broadcaster = new RecordingBroadcaster();
        using var baseFactory = _seeder.CreateFactory();
        using var factory = WithDoubles(baseFactory, broadcaster);
        using var client = ClientFor(
            factory, exercise.Host, await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]));

        var response = await DeleteAsync(client, persona, history);
        var again = await DeleteAsync(client, persona, history);

        response.StatusCode.Should().Be(HttpStatusCode.NoContent, "a planner may remove history (decision 1)");
        (await response.Content.ReadAsStringAsync()).Should().BeEmpty();
        again.StatusCode.Should().Be(HttpStatusCode.NotFound, "an already removed post is no longer live setup history");

        var posts = await ReadPostsAsync(exercise.Id);
        posts.Should().HaveCount(2, "a soft delete keeps the row (XC-010)");
        posts.Single(post => post.Id == history).DeletedAt.Should().Be(at, "stamped with the post's own scenario time, never the wall clock");
        posts.Single(post => post.Id == kept).DeletedAt.Should().BeNull("only the named post is removed");
        broadcaster.Calls.Should().BeEmpty("removing history pushes nothing live (decision 3)");
        (await ReadTelemetryAsync(exercise.Id)).Should().BeEmpty("the console emits the steering action; the server writes none");

        (await ReadArrayAsync(await ListAsync(client, persona))).Select(post => Guid.Parse(post.GetProperty("id").GetString()!))
            .Should().Equal([kept], "the removed post leaves the staff list");
    }

    [RequiresDockerFact]
    public async Task Delete_IsOnlyForALiveSetupPostOfThatPersonaInThisExercise_ElseTheBare404_AndNothingChanges()
    {
        var mine = await _seeder.SeedExerciseAsync("staged");
        var theirs = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(mine.Id);
        var otherPersona = await _seeder.SeedPersonaAsync(mine.Id);
        var theirPersona = await _seeder.SeedPersonaAsync(theirs.Id);
        var at = DateTimeOffset.UtcNow.AddDays(-9);
        var runPost = await SeedPostAsync(mine.Id, persona, at, setup: false);
        var otherPersonasHistory = await SeedPostAsync(mine.Id, otherPersona, at, setup: true);
        var removedHistory = await SeedPostAsync(mine.Id, persona, at, setup: true, deleted: true);
        var theirHistory = await SeedPostAsync(theirs.Id, theirPersona, at, setup: true);

        // A row in the other exercise that NAMES this exercise's persona: the scope, not the persona id, must refuse it.
        var theirHistoryNamingMyPersona = await SeedPostAsync(theirs.Id, persona, at, setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(mine.Host, await _seeder.SeedControllerSessionAsync(mine.Id));

        var responses = new Dictionary<string, HttpResponseMessage>
        {
            ["a live-run post"] = await DeleteAsync(client, persona, runPost),
            ["another persona's history"] = await DeleteAsync(client, persona, otherPersonasHistory),
            ["an already removed post"] = await DeleteAsync(client, persona, removedHistory),
            ["an unknown post"] = await DeleteAsync(client, persona, Guid.NewGuid()),
            ["another exercise's post under my persona"] = await DeleteAsync(client, persona, theirHistoryNamingMyPersona),
            ["another exercise's persona and post"] = await DeleteAsync(client, theirPersona, theirHistory),
            ["an unknown persona"] = await DeleteAsync(client, Guid.NewGuid(), runPost),
        };

        foreach (var (what, response) in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.NotFound, $"{what} is not this persona's live setup history");
            (await response.Content.ReadAsStringAsync()).Should().BeEmpty($"the 404 for {what} is bare");
        }

        (await ReadPostsAsync(mine.Id)).Where(post => post.Id != removedHistory)
            .Should().OnlyContain(post => post.DeletedAt == null, "nothing in this exercise was removed");
        (await ReadPostsAsync(theirs.Id)).Should().HaveCount(2)
            .And.OnlyContain(post => post.DeletedAt == null, "nothing in the other exercise was touched (COR-001)");
    }

    [RequiresDockerFact]
    public async Task Delete_IsOpenInBuildStagedAndLegacyScheduled_And409Otherwise_AndAllowedForAnArchivedPersona()
    {
        foreach (var status in new[] { "build", "staged", "scheduled", "live", "paused", "completed" })
        {
            var exercise = await _seeder.SeedExerciseAsync(status);
            var persona = await _seeder.SeedPersonaAsync(exercise.Id);
            var history = await SeedPostAsync(exercise.Id, persona, DateTimeOffset.UtcNow.AddDays(-3), setup: true);
            using var factory = _seeder.CreateFactory();
            using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

            var response = await DeleteAsync(client, persona, history);

            if (status is "build" or "staged" or "scheduled")
            {
                response.StatusCode.Should().Be(HttpStatusCode.NoContent, $"history may be removed in {status}");
            }
            else
            {
                response.StatusCode.Should().Be(HttpStatusCode.Conflict, $"history is closed in {status}");
                (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be(PersonaHistoryMessages.LifecycleClosed);
                (await ReadPostsAsync(exercise.Id)).Single().DeletedAt.Should().BeNull();
            }
        }

        var archivedExercise = await _seeder.SeedExerciseAsync("build");
        var archived = await _seeder.SeedPersonaAsync(archivedExercise.Id);
        var archivedHistory = await SeedPostAsync(archivedExercise.Id, archived, DateTimeOffset.UtcNow.AddDays(-3), setup: true);
        await using (var write = _fixture.CreateContext())
        {
            var row = await write.Personas.IgnoreQueryFilters().SingleAsync(p => p.Id == archived);
            row.ArchivedAt = DateTimeOffset.UtcNow;
            await write.SaveChangesAsync();
        }

        using (var factory = _seeder.CreateFactory())
        using (var client = factory.CreateClientFor(archivedExercise.Host, await _seeder.SeedControllerSessionAsync(archivedExercise.Id)))
        {
            (await DeleteAsync(client, archived, archivedHistory)).StatusCode
                .Should().Be(HttpStatusCode.NoContent, "an archived persona's history may still be tidied away");
        }
    }

    [RequiresDockerFact]
    public async Task Add_AsAParticipantsOwnAccount_NeedsTheConfirmation()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        await using (var seed = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exercise.Id }))
        {
            seed.Enrollments.Add(new Enrollment
            {
                Id = Guid.NewGuid(), ExerciseId = exercise.Id, Role = "participant", PersonaId = persona, CreatedAt = DateTimeOffset.UtcNow,
            });
            await seed.SaveChangesAsync();
        }

        using var factory = _seeder.CreateFactory();
        using var client = ClientFor(factory, exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var item = Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-2));

        var refused = await AddAsync(client, persona, item);

        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await refused.Content.ReadAsStringAsync()).Should().Contain("a participant's own account");
        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty();
        var body = JsonSerializer.Serialize(new { items = new[] { item }, confirmParticipantAccount = true });
        (await PostRawAsync(client, HistoryUri(persona), body)).StatusCode.Should().Be(HttpStatusCode.Created);
    }

    // ---- No live push for history (decision 3) ---------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Add_NeverBroadcastsTheHistory_AndNeverNotifiesEngineObservers()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var broadcaster = new RecordingBroadcaster();
        var observer = new RecordingObserver();
        using var baseFactory = _seeder.CreateFactory();
        using var factory = WithDoubles(baseFactory, broadcaster, observer);
        using var client = ClientFor(factory, exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await AddAsync(client, persona,
            Item("Morning run done.", DateTimeOffset.UtcNow.AddDays(-20)), Item(ProbeText, DateTimeOffset.UtcNow.AddDays(-10)));

        response.StatusCode.Should().Be(HttpStatusCode.Created);
        (await ReadPostsAsync(exercise.Id)).Should().HaveCount(2, "precondition: the history committed");
        broadcaster.Calls.Should().BeEmpty("setup posts are never pushed to connected clients; they appear on the next load");
        observer.Calls.Should().BeEmpty("setup posts never reach the engine's observers: nothing reacts to history");
    }

    // ---- Generate faults --------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Generate_WhenTheProviderFails_Is503_WithTheReadableText_AndCapsAttemptsPerChunk()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var throwing = new ThrowingProvider();
        using var baseFactory = _seeder.CreateFactory();
        using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IGenerationProvider>();
            services.AddSingleton<IGenerationProvider>(throwing);
        }));
        using var client = ClientFor(factory, exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await GenerateAsync(client, persona, new { count = 3, fromDaysAgo = 10, toDaysAgo = 1 });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        var message = await PersonaAdminHttp.ReadMessageAsync(response);
        message.Should().Be("AI generation failed. Try again in a minute.");
        message.Should().NotContain("provider exploded", "the fault itself is never echoed");
        throwing.Calls.Should().Be(1, "a throwing provider ends the request; no re-roll follows an exception");
        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty();
    }

    // ---- List ------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task List_IsThePersonasSetupPosts_NewestFirst_WithoutDeletedOrOtherPosts()
    {
        var exercise = await _seeder.SeedExerciseAsync("live");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var otherPersona = await _seeder.SeedPersonaAsync(exercise.Id);
        var baseTime = new DateTimeOffset(2025, 1, 10, 8, 0, 0, TimeSpan.Zero);
        var oldest = await SeedPostAsync(exercise.Id, persona, baseTime, setup: true);
        var newest = await SeedPostAsync(exercise.Id, persona, baseTime.AddDays(5), setup: true);
        var middle = await SeedPostAsync(exercise.Id, persona, baseTime.AddDays(2), setup: true);
        await SeedPostAsync(exercise.Id, persona, baseTime.AddDays(3), setup: true, deleted: true);
        await SeedPostAsync(exercise.Id, persona, baseTime.AddDays(4), setup: false);
        await SeedPostAsync(exercise.Id, otherPersona, baseTime.AddDays(1), setup: true);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(
            exercise.Host, await _seeder.SeedStaffSessionAsync(exercise.Id, [(exercise.Id, "planner")]));

        var response = await ListAsync(client, persona);

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await ReadArrayAsync(response)).Select(post => Guid.Parse(post.GetProperty("id").GetString()!))
            .Should().Equal([newest, middle, oldest], "the persona's live setup posts, newest scenario time first");
    }

    // ---- Generate --------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Generate_OverFake_ReturnsDrafts_SpreadInTheWindow_BeforeTheLimit_AndSavesNothing()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        var before = DateTimeOffset.UtcNow;

        var response = await GenerateAsync(client, persona, new { count = 5, fromDaysAgo = 30, toDaysAgo = 2, brief = "gardening" });
        var after = DateTimeOffset.UtcNow;

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await PersonaAdminHttp.ReadObjectAsync(response);
        body.TryGetProperty("note", out _).Should().BeFalse("every draft came back");
        var drafts = body.GetProperty("drafts").EnumerateArray().ToList();
        drafts.Should().HaveCount(5);
        drafts.Should().OnlyContain(draft => !string.IsNullOrWhiteSpace(draft.GetProperty("text").GetString()));

        var times = drafts.Select(draft => DateTimeOffset.Parse(draft.GetProperty("scenarioTime").GetString()!, System.Globalization.CultureInfo.InvariantCulture)).ToList();
        times.Should().BeInAscendingOrder("oldest first");
        times.Should().OnlyContain(t => t >= before.AddDays(-30) && t <= after.AddDays(-2), "inside the window");
        times.Zip(times.Skip(1), (a, b) => b - a).Should().NotContain(gap => gap < TimeSpan.FromMinutes(1));

        (await ReadPostsAsync(exercise.Id)).Should().BeEmpty("drafts are never saved");
        (await ReadTelemetryAsync(exercise.Id)).Should().BeEmpty("drafts write no telemetry");
    }

    [RequiresDockerFact]
    public async Task Generate_WithTheClockStarted_DraftsAreBeforeTheClockStart()
    {
        var exercise = await _seeder.SeedExerciseAsync("staged");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var clockStart = new DateTimeOffset(2025, 3, 1, 9, 0, 0, TimeSpan.Zero);
        await SeedClockStartAsync(exercise.Id, clockStart);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await GenerateAsync(client, persona, new { count = 3, fromDaysAgo = 5, toDaysAgo = 1 });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var times = (await PersonaAdminHttp.ReadObjectAsync(response)).GetProperty("drafts").EnumerateArray()
            .Select(d => DateTimeOffset.Parse(d.GetProperty("scenarioTime").GetString()!, System.Globalization.CultureInfo.InvariantCulture))
            .ToList();
        times.Should().HaveCount(3);
        times.Should().OnlyContain(t => t >= clockStart.AddDays(-5) && t <= clockStart.AddDays(-1));
    }

    [RequiresDockerFact]
    public async Task Generate_WithNoProviderConfigured_Is503_WithTheContractText()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var baseFactory = _seeder.CreateFactory();
        using var factory = baseFactory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
            services.Configure<GenerationOptions>(options => options.Provider = string.Empty)));
        using var client = factory.CreateClient(new Microsoft.AspNetCore.Mvc.Testing.WebApplicationFactoryClientOptions
        {
            BaseAddress = new Uri($"http://{exercise.Host}"),
        });
        client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue(
            "Bearer", await _seeder.SeedControllerSessionAsync(exercise.Id));

        var response = await GenerateAsync(client, persona, new { count = 2, fromDaysAgo = 10, toDaysAgo = 1 });

        response.StatusCode.Should().Be(HttpStatusCode.ServiceUnavailable);
        (await PersonaAdminHttp.ReadMessageAsync(response)).Should().Be("AI generation isn't set up for this environment.");
    }

    [RequiresDockerFact]
    public async Task Generate_IsRateLimitedPerStaffUser()
    {
        var exercise = await _seeder.SeedExerciseAsync("build");
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        using var factory = _seeder.CreateFactory();
        using var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        using var otherClient = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));

        for (var i = 0; i < PersonaHistoryGenerateRateLimiterPolicy.PermitsPerMinute; i++)
        {
            (await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 })).StatusCode
                .Should().Be(HttpStatusCode.OK, $"generation {i + 1} is within the allowance");
        }

        var limited = await GenerateAsync(client, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 });
        limited.StatusCode.Should().Be(HttpStatusCode.TooManyRequests);
        limited.Headers.RetryAfter.Should().NotBeNull();

        (await GenerateAsync(otherClient, persona, new { count = 1, fromDaysAgo = 10, toDaysAgo = 1 })).StatusCode
            .Should().Be(HttpStatusCode.OK, "each staff user has their own allowance");
    }

    // ---- Helpers ---------------------------------------------------------------------------------------------------

    internal static object Item(string text, DateTimeOffset scenarioTime, object? engagementBaseline = null) =>
        engagementBaseline is null
            ? new { text, scenarioTime = scenarioTime.ToString("O") }
            : new { text, scenarioTime = scenarioTime.ToString("O"), engagementBaseline };

    internal static Uri HistoryUri(Guid personaId) => new($"/api/staff/personas/{personaId}/history", UriKind.Relative);

    internal static Task<HttpResponseMessage> AddAsync(HttpClient client, Guid personaId, params object[] items) =>
        PostRawAsync(client, HistoryUri(personaId), JsonSerializer.Serialize(new { items }));

    private static Task<HttpResponseMessage> ListAsync(HttpClient client, Guid personaId) => client.GetAsync(HistoryUri(personaId));

    private static Task<HttpResponseMessage> DeleteAsync(HttpClient client, Guid personaId, Guid postId) =>
        client.DeleteAsync(new Uri($"/api/staff/personas/{personaId}/history/{postId}", UriKind.Relative));

    private static WebApplicationFactory<Program> WithDoubles(
        WebApplicationFactory<Program> factory, RecordingBroadcaster broadcaster, RecordingObserver? observer = null) =>
        factory.WithWebHostBuilder(builder => builder.ConfigureTestServices(services =>
        {
            services.RemoveAll<IFeedBroadcaster>();
            services.AddSingleton<IFeedBroadcaster>(broadcaster);
            if (observer is not null)
            {
                services.AddSingleton<IPostPublishedObserver>(observer);
            }
        }));

    private static HttpClient ClientFor(WebApplicationFactory<Program> factory, string host, string token)
    {
        var client = factory.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{host}") });
        client.DefaultRequestHeaders.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    private static Task<HttpResponseMessage> GenerateAsync(HttpClient client, Guid personaId, object body) =>
        PostRawAsync(client, new Uri($"/api/staff/personas/{personaId}/history/generate", UriKind.Relative), JsonSerializer.Serialize(body));

    private static Task<HttpResponseMessage> PostRawAsync(HttpClient client, Uri uri, string json, string contentType = "application/json") =>
        client.PostAsync(uri, new StringContent(json, Encoding.UTF8, contentType));

    private static async Task<List<JsonElement>> ReadArrayAsync(HttpResponseMessage response)
    {
        using var document = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return document.RootElement.EnumerateArray().Select(element => element.Clone()).ToList();
    }

    private async Task<(HttpClient Client, Guid Persona, PersonaAdminWebApplicationFactory Factory)> ControllerOnAsync(string status)
    {
        var exercise = await _seeder.SeedExerciseAsync(status);
        var persona = await _seeder.SeedPersonaAsync(exercise.Id);
        var factory = _seeder.CreateFactory();
        var client = factory.CreateClientFor(exercise.Host, await _seeder.SeedControllerSessionAsync(exercise.Id));
        return (client, persona, factory);
    }

    private async Task<List<Post>> ReadPostsAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        return await read.Posts.IgnoreQueryFilters().AsNoTracking().Where(p => p.ExerciseId == exerciseId).ToListAsync();
    }

    private async Task<List<TelemetryEvent>> ReadTelemetryAsync(Guid exerciseId)
    {
        await using var read = _fixture.CreateContext();
        // The first host start of a test run seeds a development org admin, with an event in each existing exercise.
        return await read.TelemetryEvents.IgnoreQueryFilters().AsNoTracking()
            .Where(e => e.ExerciseId == exerciseId && e.EventType != OrgAdminSeedService.SeededEventType)
            .ToListAsync();
    }

    private async Task<Guid> SeedPostAsync(Guid exerciseId, Guid personaId, DateTimeOffset scenarioTime, bool setup, bool deleted = false)
    {
        var id = Guid.NewGuid();
        await using var seed = _fixture.CreateContext();
        seed.Posts.Add(new Post
        {
            Id = id,
            ExerciseId = exerciseId,
            AuthorPersonaId = personaId,
            Body = $"Seeded {id:N}",
            CreatedScenarioTime = scenarioTime,
            CreatedWallClock = DateTimeOffset.UtcNow,
            Origin = "controller-as-persona",
            ActingHumanId = "human-history-test",
            IsSetupContent = setup,
            DeletedAt = deleted ? DateTimeOffset.UtcNow : null,
        });
        await seed.SaveChangesAsync();
        return id;
    }

    private async Task SeedClockStartAsync(Guid exerciseId, DateTimeOffset scenarioStart)
    {
        await using var seed = _fixture.CreateContext();
        seed.ExerciseRuntimeStates.Add(new ExerciseRuntimeState
        {
            ExerciseId = exerciseId,
            ClockScenarioStart = scenarioStart,
            ClockTimeZone = "UTC",
            ClockElapsedAtAnchorTicks = 0,
            ClockWallAnchorUtc = DateTimeOffset.UtcNow,
            ClockFrozen = true,
            UpdatedAt = DateTimeOffset.UtcNow,
        });
        await seed.SaveChangesAsync();
    }

    /// <summary>Records every post-related push (new post, removal, engagement change).</summary>
    private sealed class RecordingBroadcaster : IFeedBroadcaster
    {
        public List<string> Calls { get; } = [];

        public Task BroadcastPostAsync(Guid exerciseId, ParticipantPostDto post, System.Threading.CancellationToken cancellationToken = default)
        {
            lock (Calls)
            {
                Calls.Add($"PostReceived {post.Id}");
            }

            return Task.CompletedTask;
        }

        public Task BroadcastPostRemovedAsync(Guid exerciseId, Guid postId, System.Threading.CancellationToken cancellationToken = default)
        {
            lock (Calls)
            {
                Calls.Add($"PostRemoved {postId}");
            }

            return Task.CompletedTask;
        }

        public Task BroadcastPostEngagementChangedAsync(
            Guid exerciseId, PostEngagementChangedDto change, System.Threading.CancellationToken cancellationToken = default)
        {
            lock (Calls)
            {
                Calls.Add("PostEngagementChanged");
            }

            return Task.CompletedTask;
        }
    }

    /// <summary>Records every engine observer notification.</summary>
    private sealed class RecordingObserver : IPostPublishedObserver
    {
        public List<Guid> Calls { get; } = [];

        public void OnPostPublished(Guid exerciseId, Post post)
        {
            lock (Calls)
            {
                Calls.Add(post.Id);
            }
        }
    }

    /// <summary>A provider whose every call throws (an outage).</summary>
    private sealed class ThrowingProvider : IGenerationProvider
    {
        private int _calls;

        public int Calls => _calls;

        public string Name => "Throwing";

        public GenerationGovernance Governance => GenerationGovernance.InProcess;

        public Task<GenerationResult> GenerateAsync(GenerationRequest request, System.Threading.CancellationToken cancellationToken = default)
        {
            System.Threading.Interlocked.Increment(ref _calls);
            throw new InvalidOperationException("provider exploded");
        }
    }
}
