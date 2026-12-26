namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.Social.Moderation;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluation-timeline story 07 on the read side: a <c>takedown</c> row names the acting staff user and the category from
/// the server's <c>post_taken_down</c> record, only when that record's target and scenario time match the post's
/// <c>DeletedAt</c> and it belongs to this exercise; older takedowns stay unnamed. Real <c>Program</c> pipeline (the
/// takedown goes through <c>DELETE /api/staff/posts/{id}</c>, the read through <c>GET /api/evaluation/timeline</c>) over
/// real SQL Server (Docker, or LocalDB through <c>PULSE_TEST_SQL_CONNECTION</c>).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TimelineTakedownRecordSqlTests
{
    private const string Route = EvaluationEndpoints.TimelineRoute;

    private readonly TimelineSeeder _seed;

    public TimelineTakedownRecordSqlTests(MsSqlContainerFixture fixture) => _seed = new TimelineSeeder(fixture);

    [RequiresDockerFact]
    public async Task ATakedownRow_NamesTheControllerAndCategory_FromTheServerRecord_WhileAnOlderTakedownStaysUnnamed()
    {
        var world = await _seed.WorldAsync();
        var (controllerToken, _) = await _seed.StaffAsync(
            world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)], $"Takedown Controller {world.Marker}");
        var participantPost = TimelineSeeder.Post(world.ExerciseId, world.PersonaId, 30, $"to take down {world.Marker}", "participant", $"human-{world.Marker}");
        var enginePost = TimelineSeeder.Post(world.ExerciseId, world.PersonaId, 31, $"engine to take down {world.Marker}", "engine", string.Empty);
        await _seed.AddAsync(world.ExerciseId, db => db.Posts.AddRange(participantPost, enginePost));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using (var controller = factory.Client(world.Host, controllerToken))
        {
            (await controller.DeleteAsync(new Uri($"/api/staff/posts/{participantPost.Id}?category=pii", UriKind.Relative)))
                .StatusCode.Should().Be(HttpStatusCode.NoContent);
            (await controller.DeleteAsync(new Uri($"/api/staff/posts/{enginePost.Id}?category=inappropriate", UriKind.Relative)))
                .StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        using var evaluator = factory.Client(world.Host, world.EvaluatorToken);
        var page = TimelinePage.Parse(await evaluator.GetStringAsync(Route));

        var takedown = page.Row($"takedown:{participantPost.Id:D}");
        takedown.GetProperty("actingHumanName").GetString().Should().Be(
            $"Takedown Controller {world.Marker}", "the server's record names who took the post down (COR-018)");
        takedown.GetProperty("takedownCategory").GetString().Should().Be("pii");
        Instant(takedown.GetProperty("scenarioTime")).Should().Be(
            TimelineWorld.ScenarioStart.AddMinutes(60), "the row stays at DeletedAt (the stored scenario time, no clock running)");
        takedown.GetProperty("origin").GetString().Should().Be("participant", "the row keeps the post's own origin");

        var engineTakedown = page.Row($"takedown:{enginePost.Id:D}");
        engineTakedown.GetProperty("actingHumanName").GetString().Should().Be(
            $"Takedown Controller {world.Marker}", "a takedown is a staff action, so it names the human even on engine content");
        engineTakedown.GetProperty("takedownCategory").GetString().Should().Be("inappropriate");
        page.Row($"post:{enginePost.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "the engine post itself still names nobody");

        var older = page.Row($"takedown:{world.TakenDownPostId:D}");
        older.GetProperty("actingHumanName").ValueKind.Should().Be(JsonValueKind.Null, "a takedown with no server record keeps a null name");
        older.TryGetProperty("takedownCategory", out _).Should().BeFalse("and carries no category (the field is omitted)");

        page.Items
            .Where(item => item.GetProperty("kind").GetString() != TimelineVocabulary.KindTakedown)
            .Where(item => item.TryGetProperty("takedownCategory", out var _))
            .Should().BeEmpty("the field exists only on takedown rows");
    }

    [RequiresDockerFact]
    public async Task ATakedownRecord_IsUsedOnlyWhenItsTargetAndScenarioTimeMatch_AndOnlyFromThisExercise_WithNamesBoundedToIt()
    {
        var a = await _seed.WorldAsync();
        var b = await _seed.WorldAsync();
        var staffOfA = a.StaffUserId.ToString();

        var wrongTime = TakenDown(a, 40);
        var wrongEntityType = TakenDown(a, 41);
        var otherExercise = TakenDown(a, 42);
        var matched = TakenDown(a, 43);
        var foreignHuman = TakenDown(a, 44);
        var badCategory = TakenDown(a, 45);
        var clientSteering = TakenDown(a, 46);

        // Gate 1 S-003: the console's client-writable steering_action, shaped as the console sends it (channel system,
        // payload { action: takedown, category }), aimed at the same post at the same instant as DeletedAt.
        var steering = Record(a.ExerciseId, clientSteering.Id, clientSteering.DeletedAt!.Value, staffOfA, "pii", eventType: "steering_action");
        steering.Channel = "system";
        steering.Payload = "{\"action\":\"takedown\",\"category\":\"pii\"}";
        await _seed.AddAsync(a.ExerciseId, db =>
        {
            db.Posts.AddRange(wrongTime, wrongEntityType, otherExercise, matched, foreignHuman, badCategory, clientSteering);
            db.TelemetryEvents.AddRange(
                Record(a.ExerciseId, wrongTime.Id, wrongTime.DeletedAt!.Value.AddMinutes(-1), staffOfA, "pii"),
                Record(a.ExerciseId, wrongEntityType.Id, wrongEntityType.DeletedAt!.Value, staffOfA, "pii", entityType: "contentItem"),
                Record(a.ExerciseId, matched.Id, matched.DeletedAt!.Value, staffOfA, "other"),
                Record(a.ExerciseId, foreignHuman.Id, foreignHuman.DeletedAt!.Value, b.StaffUserId.ToString(), "pii"),
                Record(a.ExerciseId, badCategory.Id, badCategory.DeletedAt!.Value, staffOfA, "<b>spam</b>"),
                steering);
        });

        // Exercise B holds a record naming A's post at A's exact DeletedAt: A's read never sees it (XC-001).
        await _seed.AddAsync(b.ExerciseId, db => db.TelemetryEvents.Add(
            Record(b.ExerciseId, otherExercise.Id, otherExercise.DeletedAt!.Value, staffOfA, "pii")));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var evaluatorA = factory.Client(a.Host, a.EvaluatorToken);
        var page = TimelinePage.Parse(await evaluatorA.GetStringAsync(Route));

        Name(page, matched).Should().Be($"Staff {a.Marker}", "non-vacuous: a matching record of this exercise names its human");
        Category(page, matched).Should().Be("other");

        Name(page, wrongTime).Should().BeNull("a record whose scenario time is not the post's DeletedAt is not this takedown's");
        Category(page, wrongTime).Should().BeNull();
        Name(page, wrongEntityType).Should().BeNull("a record whose target entity type is not a post is not this takedown's");
        Category(page, wrongEntityType).Should().BeNull();
        Name(page, clientSteering).Should().BeNull(
            "a client-writable steering_action proves nothing, even with the same post target and scenario time");
        Category(page, clientSteering).Should().BeNull("and gives no category");
        Name(page, otherExercise).Should().BeNull("another exercise's record is never read (central exercise filter)");
        Category(page, otherExercise).Should().BeNull();
        Name(page, foreignHuman).Should().BeNull("a human with no staff enrollment on this exercise is never named");
        Category(page, foreignHuman).Should().Be("pii", "the record still matches; only the name is bounded");
        Name(page, badCategory).Should().Be($"Staff {a.Marker}");
        Category(page, badCategory).Should().BeNull("a category outside the takedown vocabulary is never passed on");
        page.Body.Should().NotContain("spam");

        // And B's evaluator sees no trace of A's takedowns or A's staff through the record B holds.
        using var evaluatorB = factory.Client(b.Host, b.EvaluatorToken);
        var bodyB = await evaluatorB.GetStringAsync(Route + "?includeNoise=true");
        bodyB.Should().NotContain(otherExercise.Id.ToString()).And.NotContain($"Staff {a.Marker}").And.NotContain(a.Marker);
    }

    private static Post TakenDown(TimelineWorld world, double minute)
    {
        var post = TimelineSeeder.Post(world.ExerciseId, world.PersonaId, minute, $"taken down at {minute} {world.Marker}", "participant", $"human-{world.Marker}");
        post.DeletedAt = TimelineWorld.ScenarioStart.AddMinutes(minute + 0.5);
        return post;
    }

    /// <summary>A <c>post_taken_down</c> row shaped exactly as <see cref="PostTakedownService"/> writes one (or, with
    /// <paramref name="eventType"/>, the same shape under another type).</summary>
    private static TelemetryEvent Record(
        Guid exerciseId,
        Guid postId,
        DateTimeOffset scenarioTime,
        string? actingHumanId,
        string category,
        string entityType = "post",
        string eventType = PostTakedownService.TakenDownEventType) => new()
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = exerciseId,
            EventType = eventType,
            Channel = PostTakedownService.TakenDownChannel,
            Actor = new TelemetryActor { Kind = "system", ActingHumanId = actingHumanId },
            WallClockTime = TimelineWorld.WallStart.AddMinutes(50),
            ScenarioTime = scenarioTime,
            TimeZone = "America/New_York",
            Target = new TelemetryTarget { EntityType = entityType, EntityId = postId.ToString() },
            Payload = JsonSerializer.Serialize(new { category }),
            EmittedAt = TimelineWorld.WallStart.AddMinutes(50),
        };

    private static string? Name(TimelinePage page, Post post)
    {
        var name = page.Row($"takedown:{post.Id:D}").GetProperty("actingHumanName");
        return name.ValueKind == JsonValueKind.Null ? null : name.GetString();
    }

    private static string? Category(TimelinePage page, Post post) =>
        page.Row($"takedown:{post.Id:D}").TryGetProperty("takedownCategory", out var category) ? category.GetString() : null;

    private static DateTimeOffset Instant(JsonElement value) =>
        DateTimeOffset.Parse(value.GetString()!, CultureInfo.InvariantCulture);
}
