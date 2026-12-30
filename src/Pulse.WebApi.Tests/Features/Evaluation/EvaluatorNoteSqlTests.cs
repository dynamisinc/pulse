namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B1 to B3: <c>POST /api/evaluation/notes</c> against the REAL <c>Program</c> pipeline and real
/// SQL Server (Docker, or LocalDB through <c>PULSE_TEST_SQL_CONNECTION</c>). Creation, server stamping (including the app's
/// scenario clock while frozen and after a resume), plain-text storage and the shared 404.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EvaluatorNoteSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly TimelineSeeder _seed;

    public EvaluatorNoteSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new TimelineSeeder(fixture);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // B1: create
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AnEvaluator_CreatesAPostNoteAndAMomentNote_IncludingOnATakenDownPost()
    {
        var world = await _seed.WorldAsync();
        var (token, evaluatorId) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)], $"Eve {world.Marker}");
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, token);

        using (var response = await client.PostAsync(NoteKit.NotesRoute, NoteKit.OnPost(world.ParticipantPostId, "Good verification", "strength")))
        {
            response.StatusCode.Should().Be(HttpStatusCode.Created);
            response.Headers.CacheControl?.NoStore.Should().BeTrue("note responses are never cached");
            using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            var row = json.RootElement;
            row.GetProperty("id").GetString().Should().StartWith("note:");
            row.GetProperty("kind").GetString().Should().Be("note");
            row.GetProperty("channel").GetString().Should().Be("system");
            row.GetProperty("origin").GetString().Should().Be("evaluator");
            row.GetProperty("actorName").GetString().Should().Be($"Eve {world.Marker}", "the author, through the bounded human lookup");
            row.GetProperty("personaHandle").ValueKind.Should().Be(JsonValueKind.Null);
            row.GetProperty("actingHumanName").ValueKind.Should().Be(JsonValueKind.Null);
            row.GetProperty("text").GetString().Should().Be("Good verification");
            row.GetProperty("mediaCount").ValueKind.Should().Be(JsonValueKind.Null);
            row.GetProperty("target").GetProperty("type").GetString().Should().Be("note");
            row.GetProperty("note").GetProperty("category").GetString().Should().Be("strength");
            var anchor = row.GetProperty("note").GetProperty("anchor");
            anchor.GetProperty("kind").GetString().Should().Be("post");
            anchor.GetProperty("postId").GetString().Should().Be(world.ParticipantPostId.ToString("D"));
            anchor.GetProperty("postAuthorHandle").GetString().Should().Be($"h_{world.Marker}");
            anchor.GetProperty("postExcerpt").GetString().Should().Be($"participant post {world.Marker}");
            NoteKit.Instant(anchor.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(1), "the post's scenario time");
        }

        var takenDown = await NoteKit.CreateAsync(client, NoteKit.OnPost(world.TakenDownPostId, "Removed fast"));
        takenDown.GetProperty("note").GetProperty("category").GetString().Should().Be("observation", "an omitted category stores observation");
        takenDown.GetProperty("note").GetProperty("anchor").GetProperty("postExcerpt").GetString()
            .Should().Be($"taken down original {world.Marker}", "a taken-down post can be noted and keeps its excerpt");

        var edited = await NoteKit.CreateAsync(client, NoteKit.OnPost(world.EditedPostId, "Edited later"));
        edited.GetProperty("note").GetProperty("anchor").GetProperty("postExcerpt").GetString()
            .Should().Be($"first posted {world.Marker}", "the excerpt is the text as first posted");

        var reply = await NoteKit.CreateAsync(client, NoteKit.OnPost(world.ReplyId, "Reply noted", "improvement"));
        reply.GetProperty("note").GetProperty("anchor").GetProperty("postId").GetString().Should().Be(world.ReplyId.ToString("D"), "a reply is a post");

        var moment = await NoteKit.CreateAsync(client, NoteKit.Moment("Quiet room"));
        var momentAnchor = moment.GetProperty("note").GetProperty("anchor");
        momentAnchor.GetProperty("kind").GetString().Should().Be("moment");
        momentAnchor.GetProperty("postId").ValueKind.Should().Be(JsonValueKind.Null);
        momentAnchor.GetProperty("postAuthorHandle").ValueKind.Should().Be(JsonValueKind.Null);
        momentAnchor.GetProperty("postExcerpt").ValueKind.Should().Be(JsonValueKind.Null);

        var notes = await NoteKit.NotesAsync(_fixture, world.ExerciseId);
        notes.Should().HaveCount(5, "exactly one row per accepted request");
        notes.Should().OnlyContain(note => note.AuthorStaffUserId == evaluatorId && note.DeletedAt == null);
        notes.Select(note => note.Category).Should().BeEquivalentTo(["strength", "observation", "observation", "improvement", "observation"]);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // B2: server stamping
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AuthorExerciseAndTimes_ComeFromTheServer_AndClientSuppliedValuesAreIgnored()
    {
        var world = await _seed.WorldAsync();
        var other = await _seed.WorldAsync();
        var (token, evaluatorId) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        var time = new ManualTimeProvider(DateTimeOffset.UtcNow);
        using var factory = new TimelineApiFactory(_seed.ConnectionString, NoteKit.ManualClock(time, out var clock));
        var clockNow = TimelineWorld.ScenarioStart.AddMinutes(90);
        clock.Start(world.ExerciseId, clockNow, TimeZoneInfo.Utc);
        using var client = factory.Client(world.Host, token);

        var forgedId = Guid.NewGuid();
        var forged = new
        {
            id = forgedId,
            body = "stamped by the server",
            anchorKind = "post",
            anchorPostId = world.ParticipantPostId.ToString(),
            authorStaffUserId = other.StaffUserId,
            exerciseId = other.ExerciseId,
            createdScenarioTime = "2001-01-01T00:00:00Z",
            createdWallClock = "2001-01-01T00:00:00Z",
            anchorScenarioTime = "2001-01-01T00:00:00Z",
            deletedAt = "2001-01-01T00:00:00Z",
        };

        var before = DateTimeOffset.UtcNow;
        var row = await NoteKit.CreateAsync(client, NoteKit.Json(forged));
        var after = DateTimeOffset.UtcNow;

        var note = (await NoteKit.NotesAsync(_fixture, world.ExerciseId)).Should().ContainSingle().Subject;
        note.Id.Should().NotBe(forgedId);
        note.ExerciseId.Should().Be(world.ExerciseId, "the exercise comes from IExerciseContext only");
        note.AuthorStaffUserId.Should().Be(evaluatorId, "the author is the signed-in staff user");
        note.CreatedWallClock.Should().BeOnOrAfter(before.AddSeconds(-1)).And.BeOnOrBefore(after.AddSeconds(1));
        note.CreatedScenarioTime.Should().Be(clockNow, "the created scenario time is the app's scenario clock");
        note.AnchorScenarioTime.Should().Be(TimelineWorld.ScenarioStart.AddMinutes(1), "a post anchor carries the post's scenario time");
        note.DeletedAt.Should().BeNull();
        row.GetProperty("id").GetString().Should().Be($"note:{note.Id:D}");
        NoteKit.Instant(row.GetProperty("scenarioTime")).Should().Be(clockNow);

        (await NoteKit.NotesAsync(_fixture, other.ExerciseId)).Should().BeEmpty("a body exerciseId is never read");
    }

    [RequiresDockerFact]
    public async Task AMomentNote_WhileTheClockIsFrozen_CarriesTheFrozenScenarioTime()
    {
        var world = await _seed.WorldAsync();
        var (token, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        var time = new ManualTimeProvider(DateTimeOffset.UtcNow);
        using var factory = new TimelineApiFactory(_seed.ConnectionString, NoteKit.ManualClock(time, out var clock));
        using var client = factory.Client(world.Host, token);

        clock.Start(world.ExerciseId, TimelineWorld.ScenarioStart, TimeZoneInfo.Utc);
        time.Advance(TimeSpan.FromMinutes(10));
        clock.Freeze(world.ExerciseId);
        time.Advance(TimeSpan.FromMinutes(30));

        var moment = await NoteKit.CreateAsync(client, NoteKit.Moment("during the freeze"));
        var post = await NoteKit.CreateAsync(client, NoteKit.OnPost(world.ParticipantPostId, "post during the freeze"));

        var frozen = TimelineWorld.ScenarioStart.AddMinutes(10);
        var notes = await NoteKit.NotesAsync(_fixture, world.ExerciseId);
        var momentRow = notes.Single(note => note.AnchorKind == "moment");
        momentRow.CreatedScenarioTime.Should().Be(frozen, "COR-053: a frozen clock holds scenario time, whatever the wall clock does");
        momentRow.AnchorScenarioTime.Should().Be(frozen, "a moment is the server's current scenario time");
        notes.Single(note => note.AnchorKind == "post").CreatedScenarioTime.Should().Be(frozen);
        NoteKit.Instant(moment.GetProperty("note").GetProperty("anchor").GetProperty("scenarioTime")).Should().Be(frozen);
        NoteKit.Instant(post.GetProperty("scenarioTime")).Should().Be(frozen);
    }

    [RequiresDockerFact]
    public async Task AMomentNote_AfterAResume_ContinuesFromTheFrozenScenarioTime()
    {
        var world = await _seed.WorldAsync();
        var (token, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        var time = new ManualTimeProvider(DateTimeOffset.UtcNow);
        using var factory = new TimelineApiFactory(_seed.ConnectionString, NoteKit.ManualClock(time, out var clock));
        using var client = factory.Client(world.Host, token);

        clock.Start(world.ExerciseId, TimelineWorld.ScenarioStart, TimeZoneInfo.Utc);
        time.Advance(TimeSpan.FromMinutes(10));
        clock.Freeze(world.ExerciseId);
        time.Advance(TimeSpan.FromMinutes(30));
        await NoteKit.CreateAsync(client, NoteKit.Moment("before resume"));

        clock.Unfreeze(world.ExerciseId);
        time.Advance(TimeSpan.FromMinutes(5));
        await NoteKit.CreateAsync(client, NoteKit.Moment("after resume"));

        var notes = await NoteKit.NotesAsync(_fixture, world.ExerciseId);
        var resumed = notes.Single(note => note.Body == "after resume");
        resumed.CreatedScenarioTime.Should().Be(
            TimelineWorld.ScenarioStart.AddMinutes(15),
            "after a resume the scenario clock continues from where it froze (10 + 5), not by the 30 frozen wall minutes");
        resumed.AnchorScenarioTime.Should().Be(resumed.CreatedScenarioTime);
        notes.Single(note => note.Body == "before resume").CreatedScenarioTime.Should().Be(TimelineWorld.ScenarioStart.AddMinutes(10));
    }

    [RequiresDockerFact]
    public async Task AMomentNote_DuringAFreeze_AndBeforeGoLive_IsStampedFromTheScenarioClockRules()
    {
        // The freeze half is the two tests above; this is the fallback half. No running clock: the exercise's stored scenario
        // time, else the server time; never live, so the row is preStart (story 05's rule).
        var (exerciseId, host) = await _seed.ExerciseAsync(neverLive: true);
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var time = new ManualTimeProvider(DateTimeOffset.UtcNow);
        using var factory = new TimelineApiFactory(_seed.ConnectionString, NoteKit.ManualClock(time, out _));
        using var client = factory.Client(host, token);

        var stored = await NoteKit.CreateAsync(client, NoteKit.Moment("stored clock"));
        NoteKit.Instant(stored.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(60), "the stored scenario time");
        stored.GetProperty("flags").GetProperty("preStart").GetBoolean().Should().BeTrue("the exercise never went live");

        await using (var db = _fixture.CreateContext())
        {
            var exercise = await db.Exercises.FindAsync(exerciseId);
            exercise!.CurrentScenarioTime = null;
            await db.SaveChangesAsync();
        }

        var before = DateTimeOffset.UtcNow;
        var server = await NoteKit.CreateAsync(client, NoteKit.Moment("server clock"));
        var after = DateTimeOffset.UtcNow;
        NoteKit.Instant(server.GetProperty("scenarioTime")).Should().BeOnOrAfter(before.AddSeconds(-1)).And.BeOnOrBefore(after.AddSeconds(1));
        server.GetProperty("flags").GetProperty("preStart").GetBoolean().Should().BeTrue();

        var notes = await NoteKit.NotesAsync(_fixture, exerciseId);
        notes.Should().OnlyContain(note => note.AnchorScenarioTime == note.CreatedScenarioTime);
    }

    // ---------------------------------------------------------------------------------------------------------------
    // B3: the shared 404
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AMissingPost_AndAnotherExercisesPost_AreTheSame404_AndWriteNothing()
    {
        var a = await _seed.WorldAsync();
        var b = await _seed.WorldAsync();
        var (tokenB, evaluatorB) = await _seed.StaffAsync(b.ExerciseId, [(b.ExerciseId, EnrollmentRoles.Evaluator)]);
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(b.Host, tokenB);

        using var foreign = await client.PostAsync(NoteKit.NotesRoute, NoteKit.OnPost(a.ParticipantPostId, "cross exercise"));
        using var missing = await client.PostAsync(NoteKit.NotesRoute, NoteKit.OnPost(Guid.NewGuid(), "missing post"));

        foreign.StatusCode.Should().Be(HttpStatusCode.NotFound, "another exercise's post does not exist here (COR-001)");
        missing.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await foreign.Content.ReadAsStringAsync()).Should().Be(await missing.Content.ReadAsStringAsync(), "the two 404s are indistinguishable");
        foreign.Content.Headers.ContentType?.ToString().Should().Be(missing.Content.Headers.ContentType?.ToString());

        (await NoteKit.CountByAuthorAsync(_fixture, evaluatorB)).Should().Be(0, "no refusal writes a row, in any exercise");
        (await NoteKit.NotesAsync(_fixture, a.ExerciseId)).Should().BeEmpty();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // NFR-004: plain text, stored as written and never interpreted
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task APlainTextBody_IsStoredAsWritten_AndReturnedAsText_NeverInterpreted()
    {
        var world = await _seed.WorldAsync();
        var (token, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)]);
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, token);

        const string Raw = "  <script>alert('x')</script> <b>bold</b> &amp; \"q\"\r\nline two\tend  ";
        const string Stored = "<script>alert('x')</script> <b>bold</b> &amp; \"q\"\nline two end";

        var row = await NoteKit.CreateAsync(client, NoteKit.Moment(Raw));

        row.GetProperty("text").GetString().Should().Be(Stored, "CRLF becomes LF, a tab one space, the ends are trimmed; markup is kept as text");
        (await NoteKit.NotesAsync(_fixture, world.ExerciseId)).Single().Body.Should().Be(Stored);

        var page = TimelinePage.Parse(await client.GetStringAsync(NoteKit.TimelineRoute));
        page.Row(row.GetProperty("id").GetString()!).GetProperty("text").GetString().Should().Be(Stored);
    }
}
