namespace Pulse.WebApi.Tests.Features.Exports;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>The report covers the run, not the preparation (#1115).</summary>
[Collection(MsSqlCollection.Name)]
public sealed class ExerciseReportConductTests
{
    // Scenario time runs 13:00Z on 4 Sep 2033 onwards (PostExportSeed); the server's own time is minutes from WallStart.
    private static readonly DateTimeOffset Wall = new(2026, 12, 30, 16, 0, 0, TimeSpan.Zero);

    private readonly MsSqlContainerFixture _fixture;
    private readonly PostExportSeed _seed;
    private readonly ExerciseReportSeed _report;

    public ExerciseReportConductTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new PostExportSeed(fixture);
        _report = new ExerciseReportSeed(fixture);
    }

    [RequiresDockerFact]
    public async Task SetupPosts_AreLeftOut_AndTheDatesComeFromTheStartAndTheEnd()
    {
        var exerciseId = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, "controller")]);
        var agency = await _report.PersonaAsync(exerciseId, "cityfire", "City Fire");

        // The opening feed, dated two days back and made in build; one more made while staged, dated in the run.
        var opening = await PostAsync(exerciseId, agency, scenarioMinute: -2880, wallMinute: -90, "controller-as-persona", setup: true);
        await PostAsync(exerciseId, agency, -2879, -89, "controller-as-persona", setup: true);
        await PostAsync(exerciseId, agency, 1, -5, "controller-as-persona");
        await MoveAsync(exerciseId, "staged", "live", wallMinute: 0, scenarioMinute: 0);
        var reply = await PostAsync(exerciseId, agency, 7, 7, "participant", parent: opening);
        await PostAsync(exerciseId, agency, 21, 21, "controller-as-persona");
        await MoveAsync(exerciseId, "live", "completed", wallMinute: 60, scenarioMinute: 60);

        using var json = await ReportAsync(exerciseId, token);
        var root = json.RootElement;

        var exercise = root.GetProperty("exercise");
        exercise.GetProperty("conductedDate").GetString().Should().Be("2026-12-30", "that is the day it was started");
        exercise.GetProperty("scenarioStart").GetString().Should().Be("2033-09-04 13:00");
        exercise.GetProperty("scenarioEnd").GetString().Should().Be("2033-09-04 13:21", "no clock is held here, so the last post");

        var summary = root.GetProperty("summary");
        summary.GetProperty("posts").GetInt32().Should().Be(2);
        summary.GetProperty("bySource").GetProperty("participant").GetInt32().Should().Be(1);
        summary.GetProperty("bySource").GetProperty("controller").GetInt32().Should().Be(1);
        summary.GetProperty("busiestWindow").GetProperty("start").GetString().Should().Be("2033-09-04 13:05");
        root.GetProperty("activity").GetProperty("bins")[0].GetProperty("start").GetString().Should().Be("2033-09-04 13:05");

        root.GetProperty("omittedSetupCount").GetInt32().Should().Be(3);
        root.GetProperty("posts").GetArrayLength().Should().Be(2);
        var listedReply = root.GetProperty("posts").EnumerateArray().Single(post => post.GetProperty("id").GetString() == reply.ToString());
        listedReply.GetProperty("replyToHandle").GetString().Should().Be("@cityfire", "a reply still says what it answers");
    }

    [RequiresDockerFact]
    public async Task ARestart_CountsFromTheLatestStart_AndAReopenGoesOnWithTheSameRun()
    {
        var exerciseId = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, "controller")]);
        var persona = await _report.PersonaAsync(exerciseId, "resident", "Resident");

        await MoveAsync(exerciseId, "staged", "live", wallMinute: -2000, scenarioMinute: -2000);
        await PostAsync(exerciseId, persona, -1990, -1990, "participant");
        await MoveAsync(exerciseId, "staged", "live", wallMinute: 0, scenarioMinute: 0);
        await PostAsync(exerciseId, persona, 5, 5, "participant");
        await MoveAsync(exerciseId, "completed", "live", wallMinute: 50, scenarioMinute: 50);
        await PostAsync(exerciseId, persona, 55, 55, "participant");

        using var json = await ReportAsync(exerciseId, token);
        json.RootElement.GetProperty("summary").GetProperty("posts").GetInt32().Should().Be(2);
        json.RootElement.GetProperty("exercise").GetProperty("scenarioStart").GetString().Should().Be("2033-09-04 13:00");
    }

    [RequiresDockerFact]
    public async Task BeforeTheStart_EverythingIsSetup_AlsoAfterAReset()
    {
        var exerciseId = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, "controller")]);
        var persona = await _report.PersonaAsync(exerciseId, "resident", "Resident");
        await using (var db = _fixture.CreateContext())
        {
            await db.Exercises.Where(e => e.Id == exerciseId).ExecuteUpdateAsync(set => set
                .SetProperty(e => e.Status, "staged")
                .SetProperty(e => e.FirstLiveAt, Wall.AddDays(-3)));
        }

        await PostAsync(exerciseId, persona, 0, 0, "controller-as-persona");

        using var json = await ReportAsync(exerciseId, token);
        json.RootElement.GetProperty("summary").GetProperty("posts").GetInt32().Should().Be(0);
        json.RootElement.GetProperty("omittedSetupCount").GetInt32().Should().Be(1);
        json.RootElement.GetProperty("exercise").GetProperty("conductedDate").ValueKind.Should().Be(JsonValueKind.Null);
    }

    private Task<Guid> PostAsync(
        Guid exerciseId, Guid author, int scenarioMinute, int wallMinute, string origin, bool setup = false, Guid? parent = null) =>
        _seed.PostAsync(exerciseId, author, scenarioMinute, post =>
        {
            post.CreatedWallClock = Wall.AddMinutes(wallMinute);
            post.Origin = origin;
            post.IsSetupContent = setup;
            post.ParentPostId = parent;
        });

    private async Task MoveAsync(Guid exerciseId, string from, string to, int wallMinute, int scenarioMinute)
    {
        await using var db = _fixture.CreateContext();
        db.TelemetryEvents.Add(new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            ExerciseId = exerciseId,
            EventType = "exercise.lifecycle.transitioned",
            Channel = "system",
            Actor = new TelemetryActor { Kind = "system" },
            WallClockTime = Wall.AddMinutes(wallMinute),
            ScenarioTime = PostExportSeed.ScenarioStart.AddMinutes(scenarioMinute),
            TimeZone = "UTC",
            Payload = JsonSerializer.Serialize(new { from, to, storedStatusBefore = from }),
            EmittedAt = Wall.AddMinutes(wallMinute),
        });
        await db.SaveChangesAsync();
    }

    private async Task<JsonDocument> ReportAsync(Guid exerciseId, string token)
    {
        await using var host = await ExerciseReportTestHost.StartAsync(_seed.ConnectionString, exerciseId);
        using var response = await host.GetReportAsync(token);
        response.StatusCode.Should().Be(HttpStatusCode.OK);
        return JsonDocument.Parse(await response.Content.ReadAsStringAsync());
    }
}
