namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B5: <c>note</c> rows on <c>GET /api/evaluation/timeline</c> for an evaluator: every
/// evaluator's live notes, merged in story 05's order, filtered as the story says, paged with <c>nextBefore</c> so each row
/// is returned exactly once; archived notes never appear.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TimelineNoteRowSqlTests
{
    private readonly TimelineSeeder _seed;

    public TimelineNoteRowSqlTests(MsSqlContainerFixture fixture) => _seed = new TimelineSeeder(fixture);

    [RequiresDockerFact]
    public async Task NoteRows_AreMergedFilteredAndPaged_EachExactlyOnce_AndArchivedOnesAreHidden()
    {
        var world = await _seed.WorldAsync();
        var (eveToken, eve) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)], $"Eve {world.Marker}");
        var (_, ivan) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Evaluator)], $"Ivan {world.Marker}");

        // Between the posts (pre-start by wall clock), at a busy instant, two exact (scenario, wall) ties that only the id
        // orders, one by the second evaluator, and one archived by the demo reset.
        var early = NoteKit.Seeded(world.ExerciseId, eve, "early zebra note", scenarioMinute: 1.5, wallMinute: 1.5, category: "strength");
        var tieA = NoteKit.Seeded(world.ExerciseId, eve, "tie one", scenarioMinute: 9, wallMinute: 9);
        var tieB = NoteKit.Seeded(world.ExerciseId, eve, "tie two", scenarioMinute: 9, wallMinute: 9);
        var ivans = NoteKit.Seeded(world.ExerciseId, ivan, "second evaluator", scenarioMinute: 12.5, wallMinute: 12.5, category: "improvement");
        var postAnchored = NoteKit.Seeded(world.ExerciseId, eve, "about the reply", scenarioMinute: 30, wallMinute: 30);
        postAnchored.AnchorKind = "post";
        postAnchored.AnchorPostId = world.ReplyId;
        postAnchored.AnchorScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(2);
        var archived = NoteKit.Seeded(world.ExerciseId, eve, "archived zebra", scenarioMinute: 20, wallMinute: 20);
        archived.DeletedAt = DateTimeOffset.UtcNow;
        await _seed.AddAsync(world.ExerciseId, db => db.EvaluatorNotes.AddRange(early, tieA, tieB, ivans, postAnchored, archived));

        var live = new[] { early, tieA, tieB, ivans, postAnchored }.Select(note => $"note:{note.Id:D}").ToList();

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, eveToken);

        // Merged, in story 05's order, archived hidden.
        var page = TimelinePage.Parse(await client.GetStringAsync($"{NoteKit.TimelineRoute}?limit=500"));
        page.Items.Should().HaveCount(17 + live.Count, "the world's 17 rows plus every live note, by either evaluator");
        page.Ids.Should().Contain(live);
        page.Ids.Should().Equal(NoteKit.SortedIds(page.Items), "notes merge into the (scenarioTime, wallClockTime, id) order");
        page.Body.Should().NotContain(archived.Id.ToString()).And.NotContain("archived zebra", "an archived note never appears");

        // Shape.
        var row = page.Row($"note:{early.Id:D}");
        row.GetProperty("kind").GetString().Should().Be("note");
        row.GetProperty("channel").GetString().Should().Be("system");
        row.GetProperty("origin").GetString().Should().Be("evaluator");
        row.GetProperty("actorName").GetString().Should().Be($"Eve {world.Marker}");
        row.GetProperty("personaHandle").ValueKind.Should().Be(JsonValueKind.Null);
        row.GetProperty("actingHumanName").ValueKind.Should().Be(JsonValueKind.Null);
        row.GetProperty("text").GetString().Should().Be("early zebra note");
        row.GetProperty("mediaCount").ValueKind.Should().Be(JsonValueKind.Null);
        row.TryGetProperty("takedownCategory", out _).Should().BeFalse();
        NoteKit.Instant(row.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(1.5));
        row.GetProperty("scenarioTime").GetString().Should().EndWith("-04:00", "scenario time is in the exercise zone (New York, September)");
        NoteKit.Instant(row.GetProperty("wallClockTime")).Should().Be(TimelineWorld.WallStart.AddMinutes(1.5));
        var flags = row.GetProperty("flags");
        flags.GetProperty("preStart").GetBoolean().Should().BeTrue("written before the first go-live");
        foreach (var flag in new[] { "takenDown", "retracted", "edited", "revised", "setup" })
        {
            flags.GetProperty(flag).GetBoolean().Should().BeFalse(flag);
        }

        row.GetProperty("target").GetProperty("type").GetString().Should().Be("note");
        row.GetProperty("target").GetProperty("id").GetString().Should().Be(early.Id.ToString("D"));
        row.GetProperty("note").GetProperty("category").GetString().Should().Be("strength");
        row.GetProperty("note").GetProperty("anchor").GetProperty("kind").GetString().Should().Be("moment");

        page.Row($"note:{ivans.Id:D}").GetProperty("actorName").GetString().Should().Be($"Ivan {world.Marker}", "every evaluator's notes, author shown");
        page.Row($"note:{ivans.Id:D}").GetProperty("flags").GetProperty("preStart").GetBoolean().Should().BeFalse();

        var anchor = page.Row($"note:{postAnchored.Id:D}").GetProperty("note").GetProperty("anchor");
        anchor.GetProperty("kind").GetString().Should().Be("post");
        anchor.GetProperty("postId").GetString().Should().Be(world.ReplyId.ToString("D"));
        anchor.GetProperty("postAuthorHandle").GetString().Should().Be($"h_{world.Marker}");
        anchor.GetProperty("postExcerpt").GetString().Should().Be($"reply {world.Marker}");
        NoteKit.Instant(anchor.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(2));

        // Paged: every row exactly once, notes included, across cursors that end on note rows.
        foreach (var limit in new[] { 1, 2, 3, 7 })
        {
            var (_, walked) = await NoteKit.WalkAsync(client, string.Empty, limit);
            walked.Should().Equal(page.Ids, $"paging by {limit} returns each row exactly once, in order");
        }

        // Filtered.
        Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?channel=system")).Should().Contain(live, "notes are system rows");
        Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?channel=social")).Should().NotContain(id => id.StartsWith("note:"));
        foreach (var origin in new[] { "participant", "persona", "inject", "engine", "noise" })
        {
            Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?origin={origin}&includeNoise=true"))
                .Should().NotContain(id => id.StartsWith("note:"), $"any origin filter hides notes ({origin})");
        }

        Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?q=zebra")).Should().Equal(
            [$"note:{early.Id:D}"], "q matches the body (and never an archived note)");
        Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?q={Uri.EscapeDataString($"Ivan {world.Marker}")}"))
            .Should().Equal([$"note:{ivans.Id:D}"], "q matches the author's name");

        var from = Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddMinutes(9).ToString("O"));
        var to = Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddMinutes(13).ToString("O"));
        Ids(await client.GetStringAsync($"{NoteKit.TimelineRoute}?from={from}&to={to}"))
            .Where(id => id.StartsWith("note:"))
            .Should().BeEquivalentTo([$"note:{tieA.Id:D}", $"note:{tieB.Id:D}", $"note:{ivans.Id:D}"], "from / to apply to the created scenario time");
    }

    private static System.Collections.Generic.List<string> Ids(string body) => TimelinePage.Parse(body).Ids.ToList();
}
