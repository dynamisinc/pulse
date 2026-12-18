namespace Pulse.WebApi.Tests.Features.Weather.Read;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Kinds;
using Pulse.WebApi.Features.Weather.Read;
using Xunit;

/// <summary>
/// Weather story 03 (#754), cold-review folds, all runnable without Docker: a superseder retires its target only when it is
/// NEWER than the target (publish instant, then creation instant, then slug, then id), so no cycle, self-link or out-of-order
/// link can hide a product in force (M-1); what a superseder does regardless of zone, type and its own expiry (M-2,
/// decisions D-03-8..10); the bounded superseder load never leaves an in-force product current when its superseder exists
/// (M-3); a dropped row is logged by id and kind only (L-2).
/// </summary>
public sealed class WeatherReadOrderingTests : IDisposable
{
    private const string Desk = "/weather/weather-desk/";
    private const string Product = ChannelVocabulary.KindWeatherProduct;

    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    private readonly WeatherReadHarness _harness = new();

    public void Dispose() => _harness.Dispose();

    // ---- M-1: ordering ------------------------------------------------------------------------------

    [Fact]
    public async Task ATwoCycle_TheNewerRetiresTheOlder_AndOneWarningStaysInForce()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "a", T0.AddMinutes(-20), action: "update", supersedes: "b");
        Add(exercise, "warning", "b", T0.AddMinutes(-10), action: "update", supersedes: "a");

        var rows = await RowsAsync(exercise);
        var summary = await SummaryAsync(exercise);

        rows.Should().Equal(new Row("b", "active", null), new Row("a", "active", (Desk + "b", "update")));
        summary.GetProperty("activeWarningCount").GetInt32().Should().Be(1, "two items can never retire each other");
        summary.GetProperty("top").GetProperty("permalink").GetString().Should().Be(Desk + "b");
    }

    [Fact]
    public async Task AThreeCycle_OnlyTheLinkFromNewerToOlderCounts()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "a", T0.AddMinutes(-30), action: "update", supersedes: "b");
        Add(exercise, "warning", "b", T0.AddMinutes(-20), action: "update", supersedes: "c");
        Add(exercise, "warning", "c", T0.AddMinutes(-10), action: "update", supersedes: "a");

        var rows = await RowsAsync(exercise);

        rows.Should().Equal(
            new Row("c", "active", null), new Row("b", "active", null), new Row("a", "active", (Desk + "c", "update")));
        (await SummaryAsync(exercise)).GetProperty("activeAlertCount").GetInt32().Should().Be(2);
    }

    [Fact]
    public async Task ASelfLink_SupersedesNothing()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "a", T0.AddMinutes(-10), action: "update", supersedes: "a");

        (await RowsAsync(exercise)).Should().Equal(new Row("a", "active", null));
        (await SummaryAsync(exercise)).GetProperty("activeAlertCount").GetInt32().Should().Be(1);
    }

    [Fact]
    public async Task ASupersederPublishedBeforeItsTarget_RetiresNothing()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "older-update", T0.AddMinutes(-30), action: "update", supersedes: "target");
        Add(exercise, "warning", "target", T0.AddMinutes(-10));

        (await RowsAsync(exercise)).Should().Equal(new Row("target", "active", null), new Row("older-update", "active", null));
        (await SummaryAsync(exercise)).GetProperty("activeWarningCount").GetInt32().Should().Be(2);
    }

    [Theory]
    [InlineData(1, true)] // the superseder was authored later: it is newer, so it retires the target
    [InlineData(-1, false)] // authored earlier: it is older, so it retires nothing
    public async Task AtAnIdenticalPublishInstant_TheCreationInstantDecides(int supersederCreatedOffsetMinutes, bool retires)
    {
        var exercise = NorthExercise();
        var published = T0.AddMinutes(-10);
        Add(exercise, "warning", "target", published, created: published.AddHours(-1));
        Add(
            exercise, "warning", "same-instant", published, action: "update", supersedes: "target",
            created: published.AddHours(-1).AddMinutes(supersederCreatedOffsetMinutes));

        var target = (await RowsAsync(exercise)).Single(row => row.Slug == "target");

        target.SupersededBy.Should().Be(retires ? (Desk + "same-instant", "update") : null);
        (await SummaryAsync(exercise)).GetProperty("activeWarningCount").GetInt32().Should().Be(retires ? 1 : 2);
    }

    // ---- M-2: decisions D-03-8..10 ------------------------------------------------------------------

    [Fact]
    public async Task D03_8_AnUpdateNamingOnlyOneZone_RetiresTheWholeMultiZoneProduct()
    {
        var exercise = NorthExercise();
        _harness.AddZone(exercise, "south", sortOrder: 2);
        Add(exercise, "warning", "wide", T0.AddMinutes(-30), zones: ["north", "south"]);
        Add(exercise, "warning", "south-update", T0.AddMinutes(-10), zones: ["south"], action: "update", supersedes: "wide");

        (await RowsAsync(exercise)).Should().Equal(new Row("wide", "active", (Desk + "south-update", "update")));
        (await SummaryAsync(exercise)).GetProperty("activeAlertCount").GetInt32().Should().Be(
            0, "the product is one item with one state; a partial-area change is authored as a new product for the rest");
    }

    [Fact]
    public async Task D03_9_TheProductTypeIsNotCompared_AnUpdateToAnAdvisoryRetiresTheWarning()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "warning", T0.AddMinutes(-30));
        Add(exercise, "advisory", "downgrade", T0.AddMinutes(-10), action: "update", supersedes: "warning");

        var summary = await SummaryAsync(exercise);

        summary.GetProperty("activeWarningCount").GetInt32().Should().Be(0);
        summary.GetProperty("activeAlertCount").GetInt32().Should().Be(1);
        summary.GetProperty("top").GetProperty("productType").GetString().Should().Be("advisory");
    }

    [Fact]
    public async Task D03_10_AnExpiredSuperseder_StillRetiresItsTarget()
    {
        // A watch valid until 6 PM updated by a product expiring at 3 PM stops showing at 3 PM.
        var exercise = NorthExercise();
        var noon = T0.AddHours(-2);
        Add(exercise, "watch", "watch", noon, effective: noon, expires: noon.AddHours(6));
        Add(exercise, "watch", "short-update", noon.AddMinutes(30), effective: noon, expires: noon.AddHours(3), action: "update", supersedes: "watch");
        var at4pm = noon.AddHours(4);

        var summary = (await _harness.Service(exercise, at4pm).GetSummaryAsync("north")).Value!;
        var rows = Rows(WeatherReadRows.Wire((await _harness.Service(exercise, at4pm).GetSiteAsync("north")).Value!));

        summary.ActiveAlertCount.Should().Be(0);
        rows.Should().Equal(
            new Row("short-update", "expired", null), new Row("watch", "active", (Desk + "short-update", "update")));
    }

    // ---- M-3: the bounded superseder load -----------------------------------------------------------

    [Fact]
    public async Task AtTheHistoryBound_AnInForceProductsOldExpiredSuperseder_IsStillLoaded_SoItIsNeverCurrent()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "target", T0.AddDays(-3), effective: T0.AddDays(-3), expires: T0.AddDays(1));
        Add(exercise, "advisory", "old-cancel", T0.AddDays(-2), effective: T0.AddDays(-2), expires: T0.AddDays(-1), action: "cancel", supersedes: "target");
        for (var i = 0; i < WeatherReadService.MaxRecentProducts; i++)
        {
            Add(exercise, "advisory", $"recent-{i}", T0.AddMinutes(-i - 1), effective: T0.AddHours(-3), expires: T0.AddHours(-2));
        }

        var summary = await SummaryAsync(exercise);
        var rows = await RowsAsync(exercise);

        summary.GetProperty("activeWarningCount").GetInt32().Should().Be(
            0, "the cancel is expired and outside every window, yet it is loaded because its target is in force");
        rows.Select(row => row.Slug).Should().NotContain(
            "target", "retired, it is historic, and the 10 newest historic rows are the recent advisories");
        rows.Should().HaveCount(WeatherReadService.MaxHistoricProducts).And.OnlyContain(row => row.State == "expired");
    }

    [Fact]
    public void TheSupersederRowRule_KeepsOnlySupersedersOfALoadedPermalink()
    {
        var loaded = new HashSet<string>(StringComparer.Ordinal) { Desk + "target" };

        WeatherCandidateQueries.IsSupersederOf(Payload("update", Desk + "target"), loaded).Should().BeTrue();
        WeatherCandidateQueries.IsSupersederOf(Payload("cancel", Desk + "target"), loaded).Should().BeTrue();
        WeatherCandidateQueries.IsSupersederOf(Payload("update", Desk + "other"), loaded).Should().BeFalse();
        WeatherCandidateQueries.IsSupersederOf(Payload("update", Desk + "TARGET"), loaded).Should().BeFalse();
        WeatherCandidateQueries.IsSupersederOf(Payload("new", null), loaded).Should().BeFalse();
        WeatherCandidateQueries.IsSupersederOf("not json", loaded).Should().BeFalse();

        static string Payload(string action, string? permalink) =>
            new JsonObject { ["action"] = action, ["supersedesPermalink"] = permalink }.ToJsonString();
    }

    // ---- L-2: a dropped row is logged by id and kind only -------------------------------------------

    [Fact]
    public async Task AProductWhoseProjectionIsEmpty_IsDropped_AndLoggedOnceByIdAndKindOnly()
    {
        var exercise = NorthExercise();
        Add(exercise, "warning", "good", T0.AddMinutes(-20));
        var poisoned = WeatherReadRows.Product("watch", ["north"], T0.AddMinutes(-20), T0.AddHours(1));
        poisoned["hazard"] = "other";
        var bad = _harness.AddItem(exercise, Product, poisoned, "empty-projection", T0.AddMinutes(-10));
        var logger = new ListLogger();
        var kinds = new IContentKindDescriptor[] { new EmptyOnHazardOther(new WeatherProductDescriptor()), new ForecastDescriptor() };

        var site = await _harness.Service(exercise, T0, kinds, logger).GetSiteAsync("north");

        Rows(WeatherReadRows.Wire(site.Value!)).Select(r => r.Slug).Should().Equal(["good"]);
        var warning = logger.Entries.Should().ContainSingle(entry => entry.Level == LogLevel.Warning).Which;
        warning.Message.Should().Contain(bad.Id.ToString()).And.Contain(Product);
        warning.Message.Should().NotContain(WeatherReadRows.Sentinel).And.NotContain("hazard");
    }

    // ---- helpers ------------------------------------------------------------------------------------

    private Guid NorthExercise()
    {
        var exercise = _harness.NewExercise();
        _harness.AddZone(exercise, "north", isDefault: true);
        return exercise;
    }

    private void Add(
        Guid exercise,
        string type,
        string slug,
        DateTimeOffset published,
        string[]? zones = null,
        string action = "new",
        string? supersedes = null,
        DateTimeOffset? effective = null,
        DateTimeOffset? expires = null,
        DateTimeOffset? created = null) =>
        _harness.AddItem(
            exercise,
            Product,
            WeatherReadRows.Product(
                type,
                zones ?? ["north"],
                effective ?? published,
                expires ?? T0.AddHours(2),
                action,
                supersedes is null ? null : Desk + supersedes),
            slug,
            published,
            configure: created is { } at ? item => item.CreatedScenarioTime = at : null);

    private async Task<JsonElement> SummaryAsync(Guid exercise)
    {
        var result = await _harness.Service(exercise, T0).GetSummaryAsync("north");
        result.Outcome.Should().Be(ContentReadOutcome.Ok);
        return JsonDocument.Parse(WeatherReadRows.Wire(result.Value!)).RootElement.Clone();
    }

    private async Task<List<Row>> RowsAsync(Guid exercise)
    {
        var result = await _harness.Service(exercise, T0).GetSiteAsync("north");
        result.Outcome.Should().Be(ContentReadOutcome.Ok);
        return Rows(WeatherReadRows.Wire(result.Value!));
    }

    private static List<Row> Rows(string siteJson)
    {
        using var document = JsonDocument.Parse(siteJson);
        return [.. document.RootElement.GetProperty("products").EnumerateArray().Select(row =>
        {
            (string, string)? by = null;
            if (row.GetProperty("supersededBy") is { ValueKind: JsonValueKind.Object } s)
            {
                by = (s.GetProperty("permalink").GetString()!, s.GetProperty("action").GetString()!);
            }

            return new Row(row.GetProperty("summary").GetProperty("slug").GetString()!, row.GetProperty("state").GetString()!, by);
        })];
    }

    private sealed record Row(string Slug, string State, (string Permalink, string Action)? SupersededBy);

    private sealed class ListLogger : ILogger<WeatherReadService>
    {
        public List<(LogLevel Level, string Message)> Entries { get; } = [];

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Entries.Add((logLevel, formatter(state, exception)));
    }

    /// <summary>The real product kind, except that it projects <c>{}</c> for a payload whose hazard is <c>other</c>.</summary>
    private sealed class EmptyOnHazardOther(IContentKindDescriptor inner) : IContentKindDescriptor
    {
        public string Kind => inner.Kind;

        public string ChannelId => inner.ChannelId;

        public string BodyPolicy => inner.BodyPolicy;

        public IReadOnlySet<string> AllowedMediaKinds => inner.AllowedMediaKinds;

        public PublishAlertOptions? DefaultAlertMapping => inner.DefaultAlertMapping;

        public Task<PayloadValidationResult> ValidatePayloadAsync(
            JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default) =>
            inner.ValidatePayloadAsync(payload, context, cancellationToken);

        public JsonObject ProjectPayload(JsonObject payload) =>
            payload["hazard"]?.GetValue<string>() == "other" ? [] : inner.ProjectPayload(payload);
    }
}
