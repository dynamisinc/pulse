namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.SignalR;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Moq;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;

/// <summary>Shared helpers for the evaluator-note suites (evaluator-tools story 02).</summary>
internal static class NoteKit
{
    public const string NotesRoute = EvaluationEndpoints.NotesRoute;
    public const string TimelineRoute = EvaluationEndpoints.TimelineRoute;

    /// <summary>A JSON body, sent as <c>application/json</c>.</summary>
    public static StringContent Json(string raw) => new(raw, Encoding.UTF8, "application/json");

    /// <summary>A JSON body serialized from <paramref name="body"/>.</summary>
    public static StringContent Json(object body) => Json(JsonSerializer.Serialize(body));

    /// <summary>A moment note body.</summary>
    public static StringContent Moment(string text, string? category = null) =>
        Json(category is null ? new { body = text, anchorKind = "moment" } : new { category, body = text, anchorKind = "moment" });

    /// <summary>A post note body.</summary>
    public static StringContent OnPost(Guid postId, string text, string? category = null) =>
        Json(category is null
            ? new { body = text, anchorKind = "post", anchorPostId = postId.ToString() }
            : new { category, body = text, anchorKind = "post", anchorPostId = postId.ToString() });

    /// <summary>Posts a note and returns its row (fails unless the answer is 201).</summary>
    public static async Task<JsonElement> CreateAsync(HttpClient client, HttpContent content)
    {
        using var response = await client.PostAsync(NotesRoute, content);
        var body = await response.Content.ReadAsStringAsync();
        if ((int)response.StatusCode != 201)
        {
            throw new InvalidOperationException($"Expected 201 from {NotesRoute}, got {(int)response.StatusCode}: {body}");
        }

        using var json = JsonDocument.Parse(body);
        return json.RootElement.Clone();
    }

    /// <summary>The live notes of an exercise, read through its own scope.</summary>
    public static async Task<List<EvaluatorNote>> NotesAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var db = fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        return await db.EvaluatorNotes.AsNoTracking().ToListAsync();
    }

    /// <summary>Every note row in the database written by <paramref name="authorStaffUserId"/>, any exercise, archived included.</summary>
    public static async Task<int> CountByAuthorAsync(MsSqlContainerFixture fixture, Guid authorStaffUserId)
    {
        await using var db = fixture.CreateContext();
        return await db.EvaluatorNotes.IgnoreQueryFilters().CountAsync(note => note.AuthorStaffUserId == authorStaffUserId);
    }

    /// <summary>Every telemetry event of an exercise, read through its own scope.</summary>
    public static async Task<int> TelemetryCountAsync(MsSqlContainerFixture fixture, Guid exerciseId)
    {
        await using var db = fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        return await db.TelemetryEvents.CountAsync();
    }

    /// <summary>Inserts a note directly (seeding a scenario/wall position the API would not choose).</summary>
    public static EvaluatorNote Seeded(
        Guid exerciseId, Guid author, string body, double scenarioMinute, double wallMinute, string category = "observation") => new()
    {
        Id = Guid.NewGuid(),
        ExerciseId = exerciseId,
        AuthorStaffUserId = author,
        Category = category,
        Body = body,
        AnchorKind = "moment",
        AnchorScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(scenarioMinute),
        CreatedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(scenarioMinute),
        CreatedWallClock = TimelineWorld.WallStart.AddMinutes(wallMinute),
    };

    /// <summary>An ISO 8601 instant of the wire.</summary>
    public static DateTimeOffset Instant(JsonElement element) =>
        DateTimeOffset.Parse(element.GetString()!, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);

    /// <summary>The ids of <paramref name="items"/> in the documented timeline order.</summary>
    public static List<string> SortedIds(IEnumerable<JsonElement> items) => items
        .Select(item => new TimelineKey(
            Instant(item.GetProperty("scenarioTime")).UtcTicks,
            item.GetProperty("wallClockTime").ValueKind == JsonValueKind.Null ? null : Instant(item.GetProperty("wallClockTime")).UtcTicks,
            item.GetProperty("id").GetString()!))
        .OrderBy(key => key, TimelineCursor.NewestFirst)
        .Select(key => key.Id)
        .ToList();

    /// <summary>Walks every page of the timeline with <paramref name="limit"/>, returning each page's raw body and the ids in order.</summary>
    public static async Task<(List<string> Bodies, List<string> Ids)> WalkAsync(HttpClient client, string query, int limit)
    {
        var bodies = new List<string>();
        var ids = new List<string>();
        string? before = null;
        for (var guard = 0; guard < 200; guard++)
        {
            var url = $"{TimelineRoute}?limit={limit}{query}" + (before is null ? string.Empty : $"&before={Uri.EscapeDataString(before)}");
            var page = TimelinePage.Parse(await client.GetStringAsync(url));
            bodies.Add(page.Body);
            ids.AddRange(page.Ids);
            before = page.NextBefore;
            if (before is null)
            {
                return (bodies, ids);
            }
        }

        throw new InvalidOperationException("The timeline did not end within 200 pages.");
    }

    /// <summary>Replaces the app's scenario clock with one driven by <paramref name="time"/>.</summary>
    public static Action<IServiceCollection> ManualClock(ManualTimeProvider time, out ExerciseClockService clock)
    {
        var service = new ExerciseClockService(time);
        clock = service;
        return services =>
        {
            services.RemoveAll<IExerciseClock>();
            services.AddSingleton<IExerciseClock>(service);
        };
    }
}

/// <summary>
/// A recording <see cref="IHubContext{THub}"/> for <see cref="ExerciseRealtimeHub"/>: every message sent to any audience is
/// kept as its method name and JSON-serialized arguments, so a test can search all SignalR traffic for a note.
/// </summary>
internal sealed class RecordingHub
{
    public RecordingHub()
    {
        var proxy = new Mock<IClientProxy>();
        proxy
            .Setup(p => p.SendCoreAsync(It.IsAny<string>(), It.IsAny<object?[]>(), It.IsAny<CancellationToken>()))
            .Callback<string, object?[], CancellationToken>((method, args, _) => Sent.Enqueue((method, JsonSerializer.Serialize(args))))
            .Returns(Task.CompletedTask);

        var clients = new Mock<IHubClients>();
        clients.SetupGet(c => c.All).Returns(proxy.Object);
        clients.Setup(c => c.AllExcept(It.IsAny<IReadOnlyList<string>>())).Returns(proxy.Object);
        var single = new Mock<ISingleClientProxy>();
        single
            .Setup(p => p.SendCoreAsync(It.IsAny<string>(), It.IsAny<object?[]>(), It.IsAny<CancellationToken>()))
            .Callback<string, object?[], CancellationToken>((method, args, _) => Sent.Enqueue((method, JsonSerializer.Serialize(args))))
            .Returns(Task.CompletedTask);
        clients.Setup(c => c.Client(It.IsAny<string>())).Returns(single.Object);
        clients.Setup(c => c.Clients(It.IsAny<IReadOnlyList<string>>())).Returns(proxy.Object);
        clients.Setup(c => c.Group(It.IsAny<string>())).Returns(proxy.Object);
        clients.Setup(c => c.GroupExcept(It.IsAny<string>(), It.IsAny<IReadOnlyList<string>>())).Returns(proxy.Object);
        clients.Setup(c => c.Groups(It.IsAny<IReadOnlyList<string>>())).Returns(proxy.Object);
        clients.Setup(c => c.User(It.IsAny<string>())).Returns(proxy.Object);
        clients.Setup(c => c.Users(It.IsAny<IReadOnlyList<string>>())).Returns(proxy.Object);

        var hub = new Mock<IHubContext<ExerciseRealtimeHub>>();
        hub.SetupGet(h => h.Clients).Returns(clients.Object);
        hub.SetupGet(h => h.Groups).Returns(Mock.Of<IGroupManager>());
        Context = hub.Object;
    }

    public ConcurrentQueue<(string Method, string Args)> Sent { get; } = new();

    public IHubContext<ExerciseRealtimeHub> Context { get; }

    public IEnumerable<string> Methods => Sent.Select(message => message.Method);

    /// <summary>
    /// Waits until no message has arrived for <paramref name="quiet"/> (at most <paramref name="max"/>) and returns what was
    /// sent so far. The host's start-up work (the clock rehydration's <c>ScenarioClockChanged</c> for every exercise in the
    /// shared database) is queued and sent in the background, so a test settles it before it snapshots the traffic.
    /// </summary>
    public async Task<List<(string Method, string Args)>> SettledAsync(TimeSpan quiet, TimeSpan max)
    {
        var deadline = DateTimeOffset.UtcNow + max;
        var count = Sent.Count;
        var quietSince = DateTimeOffset.UtcNow;
        while (DateTimeOffset.UtcNow < deadline)
        {
            await Task.Delay(TimeSpan.FromMilliseconds(100));
            if (Sent.Count != count)
            {
                count = Sent.Count;
                quietSince = DateTimeOffset.UtcNow;
            }
            else if (DateTimeOffset.UtcNow - quietSince >= quiet)
            {
                break;
            }
        }

        return Sent.ToList();
    }

    public Action<IServiceCollection> Register => services =>
    {
        services.RemoveAll<IHubContext<ExerciseRealtimeHub>>();
        services.AddSingleton(Context);
    };
}
