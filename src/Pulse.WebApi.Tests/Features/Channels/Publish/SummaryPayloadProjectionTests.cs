namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.News;
using Pulse.WebApi.Features.Press.Kind;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Press;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// The participant-safe <c>payload</c> on the list row (<see cref="ChannelContentSummaryDto"/>), the <c>ContentPublished</c>
/// frame (the same type) and the <c>ContentRevised</c> frame (<see cref="ContentRevisedDto"/>): every one carries the
/// kind's <see cref="IContentKindDescriptor.ProjectPayload"/>, the SAME value the full read carries, never the stored
/// payload (XC-002), a fresh <see cref="JsonObject"/> per DTO, and <c>{}</c> for a kind with no descriptor. EF in-memory,
/// Docker-free, through the real funnel with the REAL article descriptor (<c>AddNewsChannel()</c>).
/// </summary>
public sealed class SummaryPayloadProjectionTests
{
    private const string StaffOnlyArticleKey = "storyType";

    [Fact]
    public async Task TheContentPublishedFrame_CarriesTheProjectedArticlePayload_WithoutStaffKeys()
    {
        using var harness = NewsHarness();
        var created = await CreateArticleAsync(harness, BreakingPayload("Bridge closed"));

        ContentPublishResult published;
        using (var scope = harness.InA())
        {
            published = await scope.Funnel.PublishAsync(Guid.Parse(created.Id), null, FunnelHarness.Controller);
        }

        published.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", published.Errors));
        var frame = harness.Broadcaster.Published.Should().ContainSingle().Subject;
        frame.Payload.ToJsonString().Should().Be(
            """{"breaking":{"text":"Bridge closed"},"dateline":{"place":"RIVERTON"},"slugCode":null}""",
            "the frame carries the article projection (breaking, dateline, slugCode) and nothing else");
        Serialized(frame).Should().NotContain(StaffOnlyArticleKey, "storyType is staff-only (XC-002)");

        // The publish produced both a frame and a response: each holds its OWN object, and both serialize.
        ReferenceEquals(frame.Payload, published.Item!.Payload).Should().BeFalse("a JsonNode can have only one parent");
        var act = () => (Serialized(frame), Serialized(published.Item));
        act.Should().NotThrow();
    }

    [Fact]
    public async Task TheContentRevisedFrame_CarriesThePostReviseProjection_AndAClearedBreakingIsNull()
    {
        using var harness = NewsHarness();
        var created = await CreateArticleAsync(harness, new JsonObject { [StaffOnlyArticleKey] = "breaking_hard_news" });
        var published = await PublishAsync(harness, created.Id);
        published.Payload["breaking"].Should().BeNull("no banner before the revise");

        // Set breaking (an update that moves the stamp).
        var set = await ReviseAsync(harness, published, BreakingPayload("Route 9 reopens at noon"), touchStamp: true);
        var setFrame = harness.Broadcaster.Revised.Should().ContainSingle().Subject;
        setFrame.Payload["breaking"]!["text"]!.GetValue<string>().Should().Be("Route 9 reopens at noon");
        Serialized(setFrame).Should().NotContain(StaffOnlyArticleKey, "storyType is staff-only (XC-002)");

        // Clear it again (a payload-only revise, news FU-2): the frame says so, without a refetch.
        await ReviseAsync(harness, set, new JsonObject { [StaffOnlyArticleKey] = "breaking_hard_news" }, touchStamp: false);
        harness.Broadcaster.Revised.Should().HaveCount(2);
        var clearFrame = harness.Broadcaster.Revised[1];
        clearFrame.Payload.ToJsonString().Should().Be(
            """{"breaking":null,"dateline":null,"slugCode":null}""",
            "a cleared banner reaches a mounted home as breaking: null");
        Serialized(clearFrame).Should().NotContain(StaffOnlyArticleKey);
        ReferenceEquals(setFrame.Payload, clearFrame.Payload).Should().BeFalse();
    }

    [Fact]
    public async Task ListRows_CarryTheSameProjectionAsTheFullRead_EachInItsOwnObject()
    {
        using var harness = NewsHarness();
        var first = await PublishAsync(harness, (await CreateArticleAsync(harness, BreakingPayload("Bridge closed"))).Id);
        var second = await PublishAsync(harness, (await CreateArticleAsync(harness, BreakingPayload("Bridge closed"), "Second story")).Id);

        using var scope = harness.InA();
        var projector = new ParticipantContentProjector(scope.Db, scope.Services.GetServices<IContentKindDescriptor>());
        var items = await scope.Db.ContentItems.AsNoTracking().OrderBy(item => item.Headline).ToListAsync();
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);

        var rows = await projector.ToSummariesAsync(items, outlets);

        rows.Should().HaveCount(2);
        var full = await projector.ToContentAsync(items[0], outlets[items[0].OutletId]);
        foreach (var row in rows)
        {
            row.Payload.ToJsonString().Should().Be(full.Payload.ToJsonString(), "a row carries exactly the full read's payload");
            row.Payload["breaking"]!["text"]!.GetValue<string>().Should().Be("Bridge closed");
        }

        ReferenceEquals(rows[0].Payload, rows[1].Payload).Should().BeFalse("two rows of the same kind never share one object");
        var list = Serialized(new ChannelContentListDto { Items = rows });
        list.Should().NotContain(StaffOnlyArticleKey, "storyType is staff-only (XC-002)");
        new[] { first.Id, second.Id }.Should().BeEquivalentTo(rows.Select(row => row.Id));
    }

    [Fact]
    public async Task AKindWithNoDescriptor_ProjectsToAnEmptyObject_OnTheRowAndBothFrames()
    {
        using var harness = FunnelHarness.Create();
        var item = await SeedPublishedAsync(harness, harness.OutletId, "news", "article", """{"secret":"staff only"}""");

        using var scope = harness.InA();
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
        var frames = new ContentProjector(scope.Db, []);
        var reads = new ParticipantContentProjector(scope.Db, []);

        (await frames.ToSummaryAsync(item)).Payload.ToJsonString().Should().Be("{}");
        (await frames.ToRevisedAsync(item)).Payload.ToJsonString().Should().Be("{}");
        (await reads.ToSummariesAsync([item], outlets)).Single().Payload.ToJsonString().Should().Be("{}", "fail closed, as the full read does");
    }

    [Fact]
    public async Task AnEmptyStoredPayload_ProjectsToAnEmptyObject()
    {
        using var harness = FunnelHarness.Create();
        var item = await SeedPublishedAsync(harness, harness.OutletId, "news", "article", "{}");

        using var scope = harness.InA();
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
        var descriptors = scope.Services.GetServices<IContentKindDescriptor>().ToList();

        (await new ContentProjector(scope.Db, descriptors).ToSummaryAsync(item)).Payload.ToJsonString().Should().Be("{}");
        (await new ParticipantContentProjector(scope.Db, descriptors).ToSummariesAsync([item], outlets))
            .Single().Payload.ToJsonString().Should().Be("{}");
    }

    public static TheoryData<string> WeatherKinds() => new() { "weather_product", "forecast" };

    [Theory]
    [MemberData(nameof(WeatherKinds))]
    public async Task AWeatherItem_RowAndFrames_CarryTheCleanedProjection_NotTheStoredDeliveryBlock(string kind)
    {
        using var harness = FunnelHarness.Create();
        var outletId = await SeedOutletAsync(harness, "weather-desk", "weather");
        var stored = kind == "forecast" ? WeatherPayloads.Forecast() : WeatherPayloads.Watch();
        stored["delivery"] = new JsonObject { ["raiseAlert"] = true, ["post"] = new JsonObject { ["enabled"] = true, ["text"] = "STAFF" } };
        var item = await SeedPublishedAsync(harness, outletId, "weather", kind, stored.ToJsonString());

        using var scope = harness.InA();
        IContentKindDescriptor[] descriptors = [new WeatherProductDescriptor(), new ForecastDescriptor()];
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
        var reads = new ParticipantContentProjector(scope.Db, descriptors);
        var frames = new ContentProjector(scope.Db, descriptors);

        var full = (await reads.ToContentAsync(item, outlets[outletId])).Payload.ToJsonString();
        var row = (await reads.ToSummariesAsync([item], outlets)).Single().Payload.ToJsonString();
        var published = (await frames.ToSummaryAsync(item)).Payload.ToJsonString();
        var revised = (await frames.ToRevisedAsync(item)).Payload.ToJsonString();

        full.Should().NotBe("{}", "the fixture is a valid stored payload, so the projection is not trivially empty");
        new[] { row, published, revised }.Should().AllBeEquivalentTo(full, "every participant payload is the full read's projection");
        full.Should().NotContain("delivery").And.NotContain("STAFF", "the delivery block is staff-only (XC-002)");
    }

    [Fact]
    public async Task APressRelease_RowAndFrames_CarryTheReleaseProjection_WithoutItsStaffOnlyKeys()
    {
        using var harness = FunnelHarness.Create();
        var stored = PressHarness.Payload(Guid.NewGuid());
        stored["org"] = new JsonObject { ["name"] = "Fulton County EM", ["outletId"] = harness.PressOutletId.ToString() };
        var item = await SeedPublishedAsync(harness, harness.PressOutletId, "press", "release", stored.ToJsonString());

        using var scope = harness.InA();
        IContentKindDescriptor[] descriptors = [new ReleaseKindDescriptor()];
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
        var reads = new ParticipantContentProjector(scope.Db, descriptors);
        var frames = new ContentProjector(scope.Db, descriptors);

        var full = (await reads.ToContentAsync(item, outlets[harness.PressOutletId])).Payload;
        var row = (await reads.ToSummariesAsync([item], outlets)).Single().Payload;
        var published = (await frames.ToSummaryAsync(item)).Payload;
        var revised = (await frames.ToRevisedAsync(item)).Payload;

        full.Select(p => p.Key).Should().BeEquivalentTo(["org", "contact", "dateline", "document"], "the release projection's key set");
        foreach (var payload in new[] { row, published, revised })
        {
            payload.ToJsonString().Should().Be(full.ToJsonString(), "every participant payload is the full read's projection");
            payload.Select(p => p.Key).Should().NotContain(
                ["approval", "inputPath", "orgPersonaId", "boilerplate", "crossPost"], "they are staff-only (XC-002)");
            payload.ToJsonString().Should().NotContain("Shelters are open.", "the cross-post text never leaves the store");
        }
    }

    [Fact]
    public async Task AThrowingProjection_FailsClosedToEmpty_ForThatRowOnly_AndThePublishFrameIsStillSent()
    {
        using var harness = FunnelHarness.Create();
        harness.Article.Project = _ => throw new InvalidOperationException("projection broke");
        var bad = await SeedPublishedAsync(harness, harness.OutletId, "news", "article", """{"breaking":{"text":"x"}}""");
        var good = await SeedPublishedAsync(harness, harness.PressOutletId, "press", "release", """{"dateline":"ATLANTA"}""");

        using (var scope = harness.InA())
        {
            var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
            var rows = await new ParticipantContentProjector(scope.Db, scope.Services.GetServices<IContentKindDescriptor>())
                .ToSummariesAsync([bad, good], outlets);

            rows.Should().HaveCount(2, "one bad projection never fails the whole page");
            rows[0].Payload.ToJsonString().Should().Be("{}", "a throwing projection fails closed, never the stored payload");
            rows[1].Payload.ToJsonString().Should().Be("""{"dateline":"ATLANTA"}""");
        }

        await harness.CreatePublishedAsync();

        harness.Broadcaster.Published.Should().ContainSingle("the post-commit frame is not lost to the projection fault")
            .Which.Payload.ToJsonString().Should().Be("{}");
    }

    [Fact]
    public async Task AThrowingProjection_FailsClosedOnTheFullReadAndBothFrames_AndLogsOneWarningWithoutPayloadContent()
    {
        const string Secret = "SECRET-7731";
        using var harness = FunnelHarness.Create();
        // The test descriptor's exception carries no payload content, as every descriptor's must (see the helper).
        harness.Article.Project = _ => throw new InvalidOperationException("projection broke");
        var item = await SeedPublishedAsync(
            harness, harness.OutletId, "news", "article",
            $$"""{"breaking":{"text":"{{Secret}}-banner"},"storyType":"{{Secret}}-staff"}""");

        using var scope = harness.InA();
        var descriptors = scope.Services.GetServices<IContentKindDescriptor>().ToList();
        var outlets = await scope.Db.Outlets.AsNoTracking().ToDictionaryAsync(outlet => outlet.Id);
        var readLog = new SpyLogger<ParticipantContentProjector>();
        var frameLog = new SpyLogger<ContentProjector>();
        var reads = new ParticipantContentProjector(scope.Db, descriptors, logger: readLog);
        var frames = new ContentProjector(scope.Db, descriptors, logger: frameLog);

        var full = await reads.ToContentAsync(item, outlets[harness.OutletId]);
        full.Id.Should().Be(item.Id.ToString(), "the permalink read still returns the item");
        full.Payload.ToJsonString().Should().Be("{}", "the full read fails closed too");
        readLog.Entries.Should().ContainSingle("one warning per failed projection");

        var revised = await frames.ToRevisedAsync(item);
        revised.Payload.ToJsonString().Should().Be("{}", "the revise frame fails closed and is still built");
        frameLog.Entries.Should().ContainSingle("one warning per failed projection");

        foreach (var entry in readLog.Entries.Concat(frameLog.Entries))
        {
            entry.Level.Should().Be(LogLevel.Warning);
            entry.Message.Should().Contain(item.Id.ToString()).And.Contain("article");
            entry.Properties.Should().Contain(new KeyValuePair<string, object?>("ItemId", item.Id));
            entry.Properties.Should().Contain(new KeyValuePair<string, object?>("Kind", "article"));
            entry.Rendered.Should().NotContain(Secret, "nothing from the stored payload reaches the log (message, properties, exception)");
        }
    }

    private static FunnelHarness NewsHarness() => FunnelHarness.Create(services =>
    {
        // The real article kind replaces the harness's test kinds.
        services.RemoveAll<IContentKindDescriptor>();
        services.AddNewsChannel();
    });

    private static JsonObject BreakingPayload(string text) => new()
    {
        ["breaking"] = new JsonObject { ["text"] = text },
        ["dateline"] = new JsonObject { ["place"] = "RIVERTON" },
        [StaffOnlyArticleKey] = "breaking_hard_news",
    };

    private static ContentWriteRequest Article(FunnelHarness harness, JsonObject payload, string headline) => new()
    {
        Kind = "article",
        OutletId = harness.OutletId.ToString(),
        Headline = headline,
        BodyHtml = "<p>The <strong>Route 9</strong> bridge is closed.</p>",
        Payload = payload,
    };

    private static async Task<ChannelContentStaffDto> CreateArticleAsync(
        FunnelHarness harness, JsonObject payload, string headline = "Route 9 bridge closed after overnight flooding")
    {
        using var scope = harness.InA();
        var result = await scope.Funnel.CreateDraftAsync(Article(harness, payload, headline), FunnelHarness.Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Item!;
    }

    private static async Task<ChannelContentStaffDto> PublishAsync(FunnelHarness harness, string id)
    {
        using var scope = harness.InA();
        var result = await scope.Funnel.PublishAsync(Guid.Parse(id), null, FunnelHarness.Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Item!;
    }

    private static async Task<ChannelContentStaffDto> ReviseAsync(
        FunnelHarness harness, ChannelContentStaffDto current, JsonObject payload, bool touchStamp)
    {
        using var scope = harness.InA();
        var result = await scope.Funnel.ReviseAsync(
            Guid.Parse(current.Id),
            new ReviseOptions
            {
                Kind = touchStamp ? "update" : "silent_rewrite",
                Note = touchStamp ? "Updated with the reopening time." : null,
                Fields = Article(harness, payload, current.Headline) with { Version = current.Version },
                TouchUpdatedStamp = touchStamp,
            },
            FunnelHarness.Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
        return result.Item!;
    }

    private static async Task<Guid> SeedOutletAsync(FunnelHarness harness, string slug, string channelId)
    {
        using var scope = harness.InA();
        var outlet = ChannelRows.Outlet(harness.ExerciseId, slug, channelId);
        scope.Db.Outlets.Add(outlet);
        await scope.Db.SaveChangesAsync();
        return outlet.Id;
    }

    private static async Task<ContentItem> SeedPublishedAsync(
        FunnelHarness harness, Guid outletId, string channelId, string kind, string payloadJson)
    {
        using var scope = harness.InA();
        var item = ChannelRows.ContentItem(harness.ExerciseId, outletId, $"item-{Guid.NewGuid():N}");
        item.ChannelId = channelId;
        item.Kind = kind;
        item.Status = ChannelVocabulary.StatusPublished;
        item.PublishedScenarioTime = ChannelRows.ScenarioTime;
        item.PayloadJson = payloadJson;
        scope.Db.ContentItems.Add(item);
        await scope.Db.SaveChangesAsync();
        return item;
    }

    private static string Serialized(object value) => JsonSerializer.Serialize(value, value.GetType());
}

/// <summary>Records every log entry: level, rendered message, structured properties and the exception text.</summary>
internal sealed class SpyLogger<T> : ILogger<T>
{
    public List<SpyLogEntry> Entries { get; } = [];

    public IDisposable? BeginScope<TState>(TState state)
        where TState : notnull => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        var properties = state as IEnumerable<KeyValuePair<string, object?>> ?? [];
        Entries.Add(new SpyLogEntry(logLevel, formatter(state, exception), properties.ToList(), exception?.ToString()));
    }
}

/// <summary>One recorded log entry.</summary>
internal sealed record SpyLogEntry(LogLevel Level, string Message, IReadOnlyList<KeyValuePair<string, object?>> Properties, string? Exception)
{
    /// <summary>Everything the entry would write anywhere: message, every property value and the exception text.</summary>
    public string Rendered => string.Join(
        "\n", [Message, .. Properties.Select(p => $"{p.Key}={p.Value}"), Exception ?? string.Empty]);
}
