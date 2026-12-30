namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B6 (XC-001/002, COR-001/002/007): exercise B's evaluator never sees anything of exercise A's
/// notes, under any parameters, including a cursor taken from A; anchor and author lookups resolve only inside B and its
/// tenant. Extends the standing isolation suite for the new table.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EvaluatorNoteIsolationSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly TimelineSeeder _seed;

    public EvaluatorNoteIsolationSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new TimelineSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task ExerciseBsEvaluator_SeesNoNoteOfExerciseA_IncludingWithACursorFromA()
    {
        var a = await _seed.WorldAsync();
        var b = await _seed.WorldAsync();
        var (tokenA, evaluatorA) = await _seed.StaffAsync(a.ExerciseId, [(a.ExerciseId, EnrollmentRoles.Evaluator)], $"Alice {a.Marker}");
        var (tokenB, _) = await _seed.StaffAsync(b.ExerciseId, [(b.ExerciseId, EnrollmentRoles.Evaluator)], $"Bob {b.Marker}");

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var clientA = factory.Client(a.Host, tokenA);
        using var clientB = factory.Client(b.Host, tokenB);

        var noteBody = $"secret note {a.Marker}";
        var postNote = await NoteKit.CreateAsync(clientA, NoteKit.OnPost(a.ParticipantPostId, noteBody, "improvement"));
        var momentNote = await NoteKit.CreateAsync(clientA, NoteKit.Moment(noteBody));
        var aNoteIds = new[] { postNote, momentNote }.Select(row => row.GetProperty("target").GetProperty("id").GetString()!).ToList();

        // Bad data in B, seeded directly: a note whose anchor is A's post and one whose author is A's evaluator. Lookups bounded
        // to B and its tenant resolve neither.
        var foreignAnchor = NoteKit.Seeded(b.ExerciseId, evaluatorA, "b note pointing at a", scenarioMinute: 40, wallMinute: 40);
        foreignAnchor.AnchorKind = "post";
        foreignAnchor.AnchorPostId = a.ParticipantPostId;
        await _seed.AddAsync(b.ExerciseId, db => db.EvaluatorNotes.Add(foreignAnchor));

        // A's own cursors: the real nextBefore after its newest note, and one built on A's note row (what A's client holds).
        var aNewest = TimelinePage.Parse(await clientA.GetStringAsync($"{NoteKit.TimelineRoute}?limit=1"));
        aNewest.Ids.Single().Should().StartWith("note:", "A's newest row is its newest note");
        var aRow = aNewest.Items.Single();
        var builtCursor = TimelineCursor.Encode(new TimelineKey(
            NoteKit.Instant(aRow.GetProperty("scenarioTime")).UtcTicks,
            NoteKit.Instant(aRow.GetProperty("wallClockTime")).UtcTicks,
            aRow.GetProperty("id").GetString()!));

        var queries = new List<string>
        {
            string.Empty,
            "?limit=1",
            "?limit=500&includeNoise=true",
            "?channel=system",
            $"?q={Uri.EscapeDataString(noteBody)}",
            $"?q={Uri.EscapeDataString($"Alice {a.Marker}")}",
            $"?q={Uri.EscapeDataString(a.Marker)}",
            $"?before={Uri.EscapeDataString(aNewest.NextBefore!)}",
            $"?before={Uri.EscapeDataString(builtCursor)}",
        };

        foreach (var query in queries)
        {
            using var response = await clientB.GetAsync($"{NoteKit.TimelineRoute}{query}");
            response.StatusCode.Should().Be(HttpStatusCode.OK, query);
            var body = await response.Content.ReadAsStringAsync();
            body.Should().NotContain(noteBody, $"B ({query}) never sees A's note text");
            body.Should().NotContain(a.Marker, $"B ({query}) sees nothing of A");
            body.Should().NotContain($"Alice {a.Marker}");
            body.Should().NotContain(a.ParticipantPostId.ToString());
            body.Should().NotContain(evaluatorA.ToString());
            foreach (var id in aNoteIds)
            {
                body.Should().NotContain(id, $"B ({query}) never sees A's note ids");
            }

            TimelinePage.Parse(body).Items
                .Where(item => item.GetProperty("kind").GetString() == "note")
                .Select(item => item.GetProperty("id").GetString())
                .Where(id => id != $"note:{foreignAnchor.Id:D}")
                .Should().BeEmpty($"B ({query}) lists only B's own notes");
        }

        // A search by A's evaluator's name finds no note written by A's evaluator, not even the one stored in B: the author
        // match is bounded to B's own enrollments, and A's evaluator holds none in B (W-002). Without that bound, the B
        // note seeded with A's evaluator as its author would match.
        foreach (var nameQuery in new[] { $"Alice {a.Marker}", a.Marker })
        {
            var byName = TimelinePage.Parse(await clientB.GetStringAsync($"{NoteKit.TimelineRoute}?q={Uri.EscapeDataString(nameQuery)}"));
            byName.Items.Where(item => item.GetProperty("kind").GetString() == "note")
                .Should().BeEmpty($"B's q={nameQuery} matches no note by A's evaluator, including note:{foreignAnchor.Id:D}");
        }

        // The seeded B note resolves neither A's post nor A's evaluator.
        var page = TimelinePage.Parse(await clientB.GetStringAsync(NoteKit.TimelineRoute));
        var row = page.Row($"note:{foreignAnchor.Id:D}"); // precondition for the name search: B does list this note
        row.GetProperty("actorName").ValueKind.Should().Be(JsonValueKind.Null, "A's evaluator holds no enrollment in B");
        var anchor = row.GetProperty("note").GetProperty("anchor");
        anchor.GetProperty("postId").ValueKind.Should().Be(JsonValueKind.Null, "A's post does not resolve in B, so its id is not echoed");
        anchor.GetProperty("postAuthorHandle").ValueKind.Should().Be(JsonValueKind.Null);
        anchor.GetProperty("postExcerpt").ValueKind.Should().Be(JsonValueKind.Null);

        // And A sees only A's notes.
        var pageA = TimelinePage.Parse(await clientA.GetStringAsync($"{NoteKit.TimelineRoute}?limit=500"));
        pageA.Ids.Where(id => id.StartsWith("note:")).Should().BeEquivalentTo(aNoteIds.Select(id => $"note:{id}"));
        pageA.Body.Should().NotContain(foreignAnchor.Id.ToString());
    }

    [RequiresDockerFact]
    public async Task TheNotesTable_IsConfinedByTheCentralFilter_AndAnUnsetScopeSeesNone()
    {
        var a = await _seed.ExerciseAsync();
        var b = await _seed.ExerciseAsync();
        var author = Guid.NewGuid();
        var noteA = NoteKit.Seeded(a.ExerciseId, author, "a", 1, 1);
        var noteB = NoteKit.Seeded(b.ExerciseId, author, "b", 1, 1);
        await _seed.AddAsync(a.ExerciseId, db => db.EvaluatorNotes.Add(noteA));
        await _seed.AddAsync(b.ExerciseId, db => db.EvaluatorNotes.Add(noteB));

        (await NoteKit.NotesAsync(_fixture, a.ExerciseId)).Select(note => note.Id).Should().Equal([noteA.Id], "A sees only A's note");

        await using (var unset = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = null }))
        {
            unset.EvaluatorNotes.Should().BeEmpty("an unresolved scope fails closed to zero rows");
            unset.EvaluatorNotes.IgnoreQueryFilters().Count(note => note.AuthorStaffUserId == author).Should().Be(2, "the rows exist: the zero is the filter closing the door");
        }

        await using (var scopedB = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = b.ExerciseId }))
        {
            (await scopedB.EvaluatorNotes.FindAsync(noteA.Id)).Should().BeNull("a known cross-exercise id (IDOR) resolves to nothing");
            scopedB.EvaluatorNotes.Count().Should().Be(1, "a count never includes another exercise's notes");
        }
    }
}

