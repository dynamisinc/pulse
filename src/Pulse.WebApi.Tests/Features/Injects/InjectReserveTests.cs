namespace Pulse.WebApi.Tests.Features.Injects;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// Post-demo-feedback PDF-13: injects held in Reserve. Creating one, moving it, firing it, who may do so, what is
/// recorded, and that another exercise's item is out of reach. Real SQL.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class InjectReserveTests
{
    private readonly MsSqlContainerFixture _fixture;

    public InjectReserveTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task ANewItem_IsOnTheTimeline_UnlessItIsMarkedReserve()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);

        (await host.CreateOkAsync(InjectTestHost.PostItem(seeded.PersonaIds[0]))).IsReserve.Should().BeFalse();
        var reserve = await host.CreateOkAsync(ReserveItem(seeded.PersonaIds[0]));

        reserve.IsReserve.Should().BeTrue();
        reserve.Status.Should().Be("pending", "Reserve is a flag, not a status (PDF-D8)");
        (await host.GetQueueAsync()).Items.Single(item => item.Id == reserve.Id).IsReserve.Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task Moving_ChangesOnlyTheFlag_AndRecordsWhoMovedIt()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(InjectTestHost.PostItem(seeded.PersonaIds[0]));

        var moved = await MoveOkAsync(host, item, isReserve: true);
        var again = await MoveOkAsync(host, moved, isReserve: true);
        var back = await MoveOkAsync(host, again, isReserve: false);

        moved.Should().BeEquivalentTo(item, options => options
            .Excluding(wire => wire.IsReserve).Excluding(wire => wire.Version).Excluding(wire => wire.UpdatedAt));
        (moved.IsReserve, back.IsReserve).Should().Be((true, false));
        again.Version.Should().Be(moved.Version, "it was already there");
        var events = await EventsAsync(host, seeded.ExerciseId, InjectTelemetry.ReserveChangedEventType);
        events.Select(evt => Payload(evt, "isReserve")?.GetBoolean()).Should().BeEquivalentTo(new bool?[] { true, false });
        events.Should().OnlyContain(evt =>
            evt.InjectId == item.Id && evt.Actor.ActingHumanId == seeded.StaffUserId.ToString());
    }

    [RequiresDockerFact]
    public async Task Editing_WithoutTheFlag_LeavesTheItemInReserve_AndWithIt_MovesIt()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(ReserveItem(seeded.PersonaIds[0]));

        var kept = await PutOkAsync(host, item, isReserve: null);
        kept.IsReserve.Should().BeTrue();
        (await EventsAsync(host, seeded.ExerciseId, InjectTelemetry.ReserveChangedEventType)).Should().BeEmpty();

        (await PutOkAsync(host, kept, isReserve: false)).IsReserve.Should().BeFalse();
        (await EventsAsync(host, seeded.ExerciseId, InjectTelemetry.ReserveChangedEventType)).Should().ContainSingle();
    }

    [RequiresDockerFact]
    public async Task Firing_FromReserve_PublishesOnce_SaysSo_AndThenItCannotMove()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var reserve = await host.CreateOkAsync(ReserveItem(seeded.PersonaIds[0]));
        var timeline = await host.CreateOkAsync(InjectTestHost.PostItem(seeded.PersonaIds[1]));

        var fired = await host.ActionOkAsync(reserve.Guid, "fire");
        await host.ActionOkAsync(timeline.Guid, "fire");

        fired.Status.Should().Be("fired");
        fired.IsReserve.Should().BeTrue("the flag stays, so the report can say where it came from");
        fired.FiredByHumanId.Should().Be(seeded.StaffUserId.ToString());
        await using (var db = host.Db(seeded.ExerciseId))
        {
            (await db.Posts.CountAsync(post => post.InjectId == reserve.Id)).Should().Be(1);
        }

        var actions = (await EventsAsync(host, seeded.ExerciseId, InjectTelemetry.EventType))
            .Where(evt => Payload(evt, "action")?.GetString() == "fire").ToDictionary(evt => evt.InjectId!);
        Payload(actions[reserve.Id], "fromReserve")?.GetBoolean().Should().BeTrue();
        Payload(actions[timeline.Id], "fromReserve").Should().BeNull("a timeline item's event is unchanged");

        var refused = await MoveAsync(host, fired.Guid, isReserve: false, fired.Version);
        refused.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await InjectTestHost.ReadProblemAsync(refused)).Item!.IsReserve.Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task MarkingFired_FromReserve_SaysSo()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(ReserveItem(seeded.PersonaIds[0]));

        var response = await host.Client.PostAsJsonAsync(
            new Uri($"/api/injects/{item.Id}/mark-fired", UriKind.Relative), new { expectedVersion = item.Version });

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        var evt = (await EventsAsync(host, seeded.ExerciseId, InjectTelemetry.MarkedFiredEventType)).Single();
        Payload(evt, "fromReserve")?.GetBoolean().Should().BeTrue();
    }

    [RequiresDockerFact]
    public async Task Moving_NeedsBothFields_AndTheCurrentVersion()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(InjectTestHost.PostItem(seeded.PersonaIds[0]));
        var route = new Uri($"/api/injects/{item.Id}/reserve", UriKind.Relative);

        (await host.Client.PostAsJsonAsync(route, new { expectedVersion = 1 })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await host.Client.PostAsJsonAsync(route, new { isReserve = true })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await MoveAsync(host, item.Guid, true, item.Version + 1)).StatusCode.Should().Be(HttpStatusCode.Conflict);

        (await host.GetQueueAsync()).Items.Single().IsReserve.Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task AnEvaluator_SeesReserve_ButCannotMoveIt_AndAPlannerCan()
    {
        await using var host = await StartAsync();
        var seeded = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(ReserveItem(seeded.PersonaIds[0]));

        host.ActAs(seeded.ExerciseId, await host.AddStaffAsync(seeded.ExerciseId, "evaluator", "Eve Evaluator"));
        (await host.GetQueueAsync()).Items.Single().IsReserve.Should().BeTrue();
        (await MoveAsync(host, item.Guid, false, item.Version)).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        host.ActAs(seeded.ExerciseId, await host.AddStaffAsync(seeded.ExerciseId, "planner", "Pat Planner"));
        (await MoveOkAsync(host, item, isReserve: false)).IsReserve.Should().BeFalse();
    }

    [RequiresDockerFact]
    public async Task AnotherExercisesItem_Is404_AndStaysWhereItIs()
    {
        await using var host = await StartAsync();
        var theirs = await ActAsControllerAsync(host);
        var item = await host.CreateOkAsync(ReserveItem(theirs.PersonaIds[0]));
        var mine = await ActAsControllerAsync(host);

        (await MoveAsync(host, item.Guid, false, item.Version)).StatusCode.Should().Be(HttpStatusCode.NotFound);

        await using var db = host.Db(theirs.ExerciseId);
        (await db.InjectItems.SingleAsync(row => row.Id == item.Guid)).IsReserve.Should().BeTrue();
        (await EventsAsync(host, mine.ExerciseId, InjectTelemetry.ReserveChangedEventType)).Should().BeEmpty();
    }

    private async Task<InjectTestHost> StartAsync()
    {
        _fixture.ConnectionString.Should().NotBeNull();
        return await InjectTestHost.StartAsync(_fixture.ConnectionString!);
    }

    private static async Task<SeededExercise> ActAsControllerAsync(InjectTestHost host)
    {
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        return seeded;
    }

    private static object ReserveItem(Guid personaId) => new
    {
        kind = "post",
        title = "Held back",
        isReserve = true,
        posts = new[] { new { personaId = personaId.ToString(), text = "Second main has burst #WaterIssues" } },
    };

    private static Task<HttpResponseMessage> MoveAsync(InjectTestHost host, Guid itemId, bool isReserve, int expectedVersion)
    {
        host.Time.Advance(host.StepPerRequest);
        return host.Client.PostAsJsonAsync(
            new Uri($"/api/injects/{itemId}/reserve", UriKind.Relative), new { isReserve, expectedVersion });
    }

    private static async Task<WireItem> MoveOkAsync(InjectTestHost host, WireItem item, bool isReserve)
    {
        var response = await MoveAsync(host, item.Guid, isReserve, item.Version);
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await InjectTestHost.ReadItemAsync(response))!;
    }

    private static async Task<WireItem> PutOkAsync(InjectTestHost host, WireItem item, bool? isReserve)
    {
        var response = await host.PutAsync(item.Id, new
        {
            kind = item.Kind,
            title = item.Title + " again",
            isReserve,
            version = item.Version,
            posts = item.Posts.Select(post => new { id = post.Id, personaId = post.PersonaId, text = post.Text }).ToArray(),
        });
        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        return (await InjectTestHost.ReadItemAsync(response))!;
    }

    private static async Task<List<TelemetryEvent>> EventsAsync(InjectTestHost host, Guid exerciseId, string eventType)
    {
        await using var db = host.Db(exerciseId);
        return await db.TelemetryEvents.Where(evt => evt.EventType == eventType).ToListAsync();
    }

    private static JsonElement? Payload(TelemetryEvent evt, string name) =>
        JsonDocument.Parse(evt.Payload!).RootElement.TryGetProperty(name, out var value) ? value.Clone() : null;
}
