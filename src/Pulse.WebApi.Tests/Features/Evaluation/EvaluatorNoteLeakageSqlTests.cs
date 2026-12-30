namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Text;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Exports;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B7: nothing about a note reaches a participant (feed, threads, any participant endpoint touching
/// posts), a SignalR message (<c>PostRemoved</c> included), a telemetry event or an export; a controller's timeline is the
/// same as with no notes (raw JSON, <c>q</c> and paging included), and a planner's and a participant's are refusals that
/// carry no note data. Hiding notes in the UI is not enough: these assert the server's responses.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EvaluatorNoteLeakageSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly TimelineSeeder _seed;

    public EvaluatorNoteLeakageSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new TimelineSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task NoParticipantFeedThreadOrEndpoint_ShowsAnythingOfANote()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        var (traces, _) = await WriteNotesAsync(factory, world);

        var participant = await _seed.NonStaffSessionAsync(world.ExerciseId, "participant");
        var readOnly = await _seed.NonStaffSessionAsync(world.ExerciseId, "readonly");
        var reads = new[]
        {
            "/api/feed",
            "/api/feed?includeReplies=true",
            "/api/feed?q=participant",
            $"/api/threads/{world.ParticipantPostId}",
            $"/api/threads/{world.ReplyId}",
            $"/api/threads/{world.TakenDownPostId}",
            $"/api/personas/{world.PersonaId}/posts",
            $"/api/posts/{world.EditedPostId}/edits",
            "/api/feed/pinned",
            "/api/personas",
        };

        foreach (var token in new[] { participant, readOnly })
        {
            using var client = factory.Client(world.Host, token);
            var feed = await client.GetAsync("/api/feed");
            (await feed.Content.ReadAsStringAsync()).Should().Contain($"participant post {world.Marker}", "the participant really reads this feed");

            foreach (var path in reads)
            {
                using var response = await client.GetAsync(path);
                response.IsSuccessStatusCode.Should().BeTrue($"{path} is a participant read ({(int)response.StatusCode})");
                AssertNoTrace(await response.Content.ReadAsStringAsync(), traces, path);
            }

            // The staff routes refuse a participant, with nothing of a note in the refusal.
            using var timeline = await client.GetAsync(NoteKit.TimelineRoute);
            timeline.StatusCode.Should().Be(HttpStatusCode.Forbidden);
            AssertNoTrace(await timeline.Content.ReadAsStringAsync(), traces, "a participant's timeline refusal");
            using var write = await client.PostAsync(NoteKit.NotesRoute, NoteKit.Moment("participant note"));
            write.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        }
    }

    [RequiresDockerFact]
    public async Task SavingANote_SendsNoSignalRMessage_WritesNoTelemetry_AndPostRemovedIsUnchanged()
    {
        var world = await _seed.WorldAsync();
        var hub = new RecordingHub();
        using var factory = new TimelineApiFactory(_seed.ConnectionString, hub.Register);

        // Start the host and let its start-up work settle first (its broadcasts drain; on a fresh database the org-admin seed
        // writes a telemetry event), so what follows is only what the saves do.
        _ = factory.Services;
        var sentBefore = await hub.SettledAsync(quiet: TimeSpan.FromSeconds(2), max: TimeSpan.FromSeconds(60));
        var telemetryBefore = await NoteKit.TelemetryCountAsync(_fixture, world.ExerciseId);

        var (traces, _) = await WriteNotesAsync(factory, world);

        (await NoteKit.TelemetryCountAsync(_fixture, world.ExerciseId)).Should().Be(telemetryBefore, "saving a note writes no telemetry event");

        // The queue only grows, so what the saves could have sent is what follows the settled snapshot. A background sweep of
        // another exercise in the shared database may send to that exercise's groups; nothing may reach this one.
        var sentDuringSaves = (await hub.SettledAsync(quiet: TimeSpan.FromSeconds(2), max: TimeSpan.FromSeconds(10)))
            .Skip(sentBefore.Count)
            .ToList();
        sentDuringSaves.Where(message => RecordingHub.Reaches(message.Audience, world.ExerciseId)).Should().BeEmpty(
            "saving a note sends no SignalR message to this exercise's groups, to everyone, or to any user or connection");
        hub.Sent.Should().NotContain(
            message => traces.Any(trace => message.Args.Contains(trace, StringComparison.Ordinal)),
            "no SignalR message carries a note");

        // A takedown of the noted post sends the same PostRemoved as a takedown of a post with no note.
        var (controllerToken, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)]);
        using var controller = factory.Client(world.Host, controllerToken);
        (await controller.DeleteAsync($"/api/staff/posts/{world.ParticipantPostId}")).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await controller.DeleteAsync($"/api/staff/posts/{world.EditedPostId}")).StatusCode.Should().Be(HttpStatusCode.NoContent);

        var removedMessages = hub.Sent.Where(message => message.Method == "PostRemoved"
            && (message.Args.Contains(world.ParticipantPostId.ToString(), StringComparison.OrdinalIgnoreCase)
                || message.Args.Contains(world.EditedPostId.ToString(), StringComparison.OrdinalIgnoreCase))).ToList();
        removedMessages.Should().HaveCount(2).And.OnlyContain(
            message => RecordingHub.Reaches(message.Audience, world.ExerciseId),
            "the recorder sees this exercise's traffic and its audience, so the empty check above is not vacuous");
        var removed = removedMessages.Select(message => message.Args).ToList();
        var noted = removed.Single(args => args.Contains(world.ParticipantPostId.ToString(), StringComparison.OrdinalIgnoreCase));
        var plain = removed.Single(args => args.Contains(world.EditedPostId.ToString(), StringComparison.OrdinalIgnoreCase));
        noted.Replace(world.ParticipantPostId.ToString(), "<id>", StringComparison.OrdinalIgnoreCase)
            .Should().Be(plain.Replace(world.EditedPostId.ToString(), "<id>", StringComparison.OrdinalIgnoreCase), "PostRemoved is unchanged by a note");

        hub.Sent.Should().NotContain(
            message => traces.Any(trace => message.Args.Contains(trace, StringComparison.Ordinal)),
            "no SignalR message of the takedown carries a note");

        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = world.ExerciseId });
        var payloads = await db.TelemetryEvents.AsNoTracking().Select(e => (e.Payload ?? string.Empty) + "|" + e.EventType).ToListAsync();
        payloads.Should().NotContain(payload => traces.Any(trace => payload.Contains(trace, StringComparison.Ordinal)), "no telemetry event carries a note");
    }

    [RequiresDockerFact]
    public async Task TheTimeline_ShowsNoNoteToAController_AndRefusesAParticipant()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        var (controllerToken, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)]);
        var (plannerToken, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Planner)]);
        using var controller = factory.Client(world.Host, controllerToken);
        using var planner = factory.Client(world.Host, plannerToken);

        var queries = new[]
        {
            string.Empty,
            "&channel=system",
            "&q=Strength",
            "&q=zebra",
            "&q=Evaluator",
            "&includeNoise=true",
        };

        // The controller's timeline before any note: every page of every query, as raw JSON.
        var before = new List<(int Limit, string Query, List<string> Bodies)>();
        foreach (var query in queries)
        {
            foreach (var limit in new[] { 2, 500 })
            {
                before.Add((limit, query, (await NoteKit.WalkAsync(controller, query, limit)).Bodies));
            }
        }

        var plannerBefore = await planner.GetAsync(NoteKit.TimelineRoute);
        var plannerBeforeBody = await plannerBefore.Content.ReadAsStringAsync();

        var (traces, noteIds) = await WriteNotesAsync(factory, world);

        // The evaluator does see them (so the comparison below is not vacuous).
        using (var evaluator = factory.Client(world.Host, world.EvaluatorToken))
        {
            var seen = TimelinePage.Parse(await evaluator.GetStringAsync($"{NoteKit.TimelineRoute}?limit=500"));
            seen.Ids.Should().Contain(noteIds.Select(id => $"note:{id}"));
        }

        foreach (var (limit, query, bodies) in before)
        {
            var key = $"limit={limit}{query}";
            var after = (await NoteKit.WalkAsync(controller, query, limit)).Bodies;
            after.Should().Equal(bodies, $"a controller's timeline ({key}) is byte-for-byte the same as with no notes");
            foreach (var body in after)
            {
                AssertNoTrace(body, traces, $"the controller's timeline ({key})");
                body.Should().NotContain("\"note\"", "no note kind, target type or note object");
                body.Should().NotContain("\"evaluator\"", "no evaluator origin");
                body.Should().NotContain("strength").And.NotContain("improvement", "no category hint");
            }
        }

        // A planner is refused by the timeline gate before and after; the refusal carries no note data.
        using var plannerAfter = await planner.GetAsync($"{NoteKit.TimelineRoute}?limit=500");
        plannerBefore.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        plannerAfter.StatusCode.Should().Be(HttpStatusCode.Forbidden, "a planner has no timeline");
        var plannerBody = await plannerAfter.Content.ReadAsStringAsync();
        plannerBody.Should().Be(plannerBeforeBody);
        AssertNoTrace(plannerBody, traces, "the planner's refusal");
        plannerBody.Should().NotContain("note");

        using var participant = factory.Client(world.Host, await _seed.NonStaffSessionAsync(world.ExerciseId, "participant"));
        using var refused = await participant.GetAsync(NoteKit.TimelineRoute);
        refused.StatusCode.Should().Be(HttpStatusCode.Forbidden);
        AssertNoTrace(await refused.Content.ReadAsStringAsync(), traces, "the participant's refusal");
    }

    [RequiresDockerFact]
    public async Task ParticipantVisibleExports_ContainNoNote()
    {
        // Pulse has no participant-visible export; the exports that exist are staff ones (the posts workbook and the exercise
        // report). Neither carries a note, which is the stronger guarantee.
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        var (traces, _) = await WriteNotesAsync(factory, world);
        var (controllerToken, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)]);

        foreach (var token in new[] { controllerToken, world.EvaluatorToken })
        {
            using var client = factory.Client(world.Host, token);

            using var workbook = await client.GetAsync(PostExportEndpoints.ExportRoute);
            workbook.StatusCode.Should().Be(HttpStatusCode.OK);
            var text = Unzip(await workbook.Content.ReadAsByteArrayAsync());
            text.Should().Contain($"participant post {world.Marker}", "the workbook really holds this exercise's posts");
            AssertNoTrace(text, traces, "the posts workbook");

            using var report = await client.GetAsync(ExerciseReportEndpoints.ReportRoute);
            report.StatusCode.Should().Be(HttpStatusCode.OK);
            AssertNoTrace(await report.Content.ReadAsStringAsync(), traces, "the exercise report");
        }
    }

    /// <summary>
    /// Writes a post note, a reply note and a moment note as the world's evaluator, and returns every trace of them (bodies,
    /// ids) and their ids.
    /// </summary>
    private static async Task<(List<string> Traces, List<string> NoteIds)> WriteNotesAsync(TimelineApiFactory factory, TimelineWorld world)
    {
        using var evaluator = factory.Client(world.Host, world.EvaluatorToken);
        var bodies = new[] { $"zebra post note {world.Marker}", $"zebra reply note {world.Marker}", $"zebra moment note {world.Marker}" };
        var rows = new[]
        {
            await NoteKit.CreateAsync(evaluator, NoteKit.OnPost(world.ParticipantPostId, bodies[0], "strength")),
            await NoteKit.CreateAsync(evaluator, NoteKit.OnPost(world.ReplyId, bodies[1], "improvement")),
            await NoteKit.CreateAsync(evaluator, NoteKit.Moment(bodies[2])),
        };

        var ids = rows.Select(row => row.GetProperty("target").GetProperty("id").GetString()!).ToList();
        return ([.. bodies, "zebra", .. ids], ids);
    }

    private static void AssertNoTrace(string body, IEnumerable<string> traces, string where)
    {
        foreach (var trace in traces)
        {
            body.Should().NotContain(trace, $"{where} carries nothing of a note");
        }
    }

    private static string Unzip(byte[] bytes)
    {
        using var archive = new ZipArchive(new MemoryStream(bytes), ZipArchiveMode.Read);
        var text = new StringBuilder();
        foreach (var entry in archive.Entries)
        {
            using var reader = new StreamReader(entry.Open(), Encoding.UTF8);
            text.Append(reader.ReadToEnd());
        }

        return text.ToString();
    }
}
