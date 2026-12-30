namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Evaluator-tools story 02, B4: only an evaluator enrolled on the resolved exercise writes a note. Every other session is
/// refused before the body is read, writes nothing and returns no note data; no route updates or deletes a note.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class EvaluatorNoteRoleSqlTests
{
    private readonly MsSqlContainerFixture _fixture;
    private readonly TimelineSeeder _seed;

    public EvaluatorNoteRoleSqlTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new TimelineSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task OnlyAnEnrolledEvaluator_GetsA201_EveryOtherSessionIsRefused()
    {
        var world = await _seed.WorldAsync();
        var otherExercise = (await _seed.ExerciseAsync()).ExerciseId;
        using var factory = new TimelineApiFactory(_seed.ConnectionString);

        using (var evaluator = factory.Client(world.Host, world.EvaluatorToken))
        {
            using var created = await evaluator.PostAsync(NoteKit.NotesRoute, NoteKit.Moment($"evaluator note {world.Marker}"));
            created.StatusCode.Should().Be(HttpStatusCode.Created, "an enrolled evaluator writes notes");
        }

        var refused = new (string Who, string? Token, HttpStatusCode Status)[]
        {
            ("a controller", (await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)])).Token, HttpStatusCode.Forbidden),
            ("a planner", (await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Planner)])).Token, HttpStatusCode.Forbidden),
            ("a participant", await _seed.NonStaffSessionAsync(world.ExerciseId, "participant"), HttpStatusCode.Forbidden),
            ("a PIO", await _seed.NonStaffSessionAsync(world.ExerciseId, "participant", EnrollmentRoles.Pio), HttpStatusCode.Forbidden),
            ("a shared read-only session", await _seed.NonStaffSessionAsync(world.ExerciseId, "readonly"), HttpStatusCode.Forbidden),
            ("an evaluator of another exercise", (await _seed.StaffAsync(world.ExerciseId, [(otherExercise, EnrollmentRoles.Evaluator)])).Token, HttpStatusCode.Forbidden),
            ("an org admin with no enrollment", (await _seed.StaffAsync(world.ExerciseId, [], orgAdmin: true)).Token, HttpStatusCode.Forbidden),
            ("an org-scope staff session", (await _seed.StaffAsync(null, [(world.ExerciseId, EnrollmentRoles.Evaluator)], orgAdmin: true)).Token, HttpStatusCode.Unauthorized),
            ("no session", null, HttpStatusCode.Unauthorized),
        };

        foreach (var (who, token, status) in refused)
        {
            using var client = factory.Client(world.Host, token);
            using var response = await client.PostAsync(
                NoteKit.NotesRoute, NoteKit.OnPost(world.ParticipantPostId, $"refused note {world.Marker} {who}"));
            response.StatusCode.Should().Be(status, who);
            response.Headers.CacheControl?.NoStore.Should().BeTrue($"a refusal ({who}) is no-store too");
            var body = await response.Content.ReadAsStringAsync();
            body.Should().NotContain(world.Marker, $"a refusal ({who}) carries no note data");
            body.Should().NotContain("note:");
        }

        var notes = await NoteKit.NotesAsync(_fixture, world.ExerciseId);
        notes.Should().ContainSingle("no refusal writes a row").Which.Body.Should().Be($"evaluator note {world.Marker}");
        (await NoteKit.NotesAsync(_fixture, otherExercise)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task NoRoute_UpdatesOrDeletesANote()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var evaluator = factory.Client(world.Host, world.EvaluatorToken);
        var row = await NoteKit.CreateAsync(evaluator, NoteKit.Moment("keep me"));
        var noteId = row.GetProperty("target").GetProperty("id").GetString();

        foreach (var method in new[] { HttpMethod.Put, HttpMethod.Patch, HttpMethod.Delete })
        {
            foreach (var path in new[] { NoteKit.NotesRoute, $"{NoteKit.NotesRoute}/{noteId}" })
            {
                using var request = new HttpRequestMessage(method, path) { Content = NoteKit.Moment("changed") };
                using var response = await evaluator.SendAsync(request);
                response.StatusCode.Should().BeOneOf(
                    [HttpStatusCode.NotFound, HttpStatusCode.MethodNotAllowed],
                    $"{method} {path} is not a route");
            }
        }

        var note = (await NoteKit.NotesAsync(_fixture, world.ExerciseId)).Should().ContainSingle().Subject;
        note.Body.Should().Be("keep me");
        note.DeletedAt.Should().BeNull();
    }
}
