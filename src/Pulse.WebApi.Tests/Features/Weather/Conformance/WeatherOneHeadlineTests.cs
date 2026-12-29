namespace Pulse.WebApi.Tests.Features.Weather.Conformance;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Weather.Delivery;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 14 (#765), AC "One headline" (D4-010), on the REAL <c>Program</c> pipeline and real SQL. A published
/// warning's headline is ONE stored string, and every participant surface reads it over its real HTTP route:
/// <c>GET /api/alerts</c> (the bar), <c>GET /api/feed</c> (the <c>@WeatherDesk</c> post), <c>GET /api/weather/summary</c>
/// (<c>top.headline</c>) and the F06 product permalink. A headline correction moves the alert, summary and permalink and
/// leaves the post as written (story 04); a <c>delivery.post.text</c> override changes only the post.
/// </summary>
/// <remarks>
/// <para>
/// <b>Writes go through the funnel service, not HTTP.</b> Every READ is a participant HTTP call with a real session token.
/// The publish and the correction call the REAL <see cref="IContentPublishService"/> resolved from the host in a scope set
/// to the exercise (as story 04's <c>WeatherDeliveryFunnelTests.TryReviseAsync</c> does): the staff authoring routes sit
/// behind a staff session this suite does not need, and they are thin wrappers over the same funnel. The real paired poster
/// (channels-foundation 18) and the real alert source run.
/// </para>
/// <para>
/// <b>The alert sweep.</b> A correction that changes the headline replaces the alert inside the funnel's own lifecycle hook
/// (story 04), synchronously, so nothing here waits on the 15 s re-reconcile sweep. Its background loop is OFF in this host
/// (<see cref="WeatherConformanceFactory"/>). After the correction, each test steps the wall clock past the sweep's raise
/// grace and runs ONE sweep itself: it must find nothing to repair (zero), and every surface must read the same afterwards.
/// So the result holds with or without a sweep, and never depends on when one runs.
/// </para>
/// </remarks>
[Collection(MsSqlCollection.Name)]
public sealed class WeatherOneHeadlineTests
{
    private const string Zone = "kestrel-county-north";
    private const string Original = "Tornado Warning for northern Kestrel County until 3:15 PM";
    private const string Corrected = "Tornado Warning for northern Kestrel County until 3:30 PM";
    private const string PostOverride = "Take shelter in a basement or interior room now.";

    /// <summary>Inside the fixture warning's 14:20 to 15:15 window, so it is in force at publish.</summary>
    private static readonly DateTimeOffset ScenarioNow = new(2026, 12, 2, 14, 30, 0, TimeSpan.Zero);

    private static readonly ContentCaller Controller = new() { Origin = "controller", ActingHumanId = "human-forecaster" };

    private readonly MsSqlContainerFixture _fixture;
    private readonly ContentReadSeeder _seed;

    public WeatherOneHeadlineTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task ADefaultPostWarning_ShowsOneHeadlineEverywhere_AndACorrection_MovesAllButThePost()
    {
        var (exercise, token) = await _seed.ExerciseAsync();
        var outletId = await SeedWeatherDeskAsync(exercise.Id);
        using var factory = new WeatherConformanceFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(exercise.Host, token);
        StartClock(factory, exercise.Id);

        var warning = WeatherPayloads.Warning();
        warning["delivery"]!["post"]!["text"] = null; // the default post: the headline itself
        var id = await IssueAsync(factory, exercise.Id, outletId, warning, Original);

        var before = await ReadSurfacesAsync(client, id);
        before.Permalink.Should().Be(Original, "the product page shows the stored headline");
        before.Alert.Should().Be(Original, "the bar shows the same string (D4-010)");
        before.SummaryTop.Should().Be(Original, "the widget's top product shows the same string");
        before.PostFirstLine.Should().Be(Original, "the default @WeatherDesk post leads with the same string");

        await CorrectAsync(factory, exercise.Id, id, Corrected);

        var after = await ReadSurfacesAsync(client, id);
        after.Permalink.Should().Be(Corrected);
        after.Alert.Should().Be(Corrected, "a headline correction replaces the alert");
        after.SummaryTop.Should().Be(Corrected);
        after.PostFirstLine.Should().Be(Original, "a correction leaves the post as written (story 04)");
        after.PostId.Should().Be(before.PostId, "a correction makes no second post");
        after.AlertCount.Should().Be(1, "the alert is replaced, never stacked");

        await AssertSweepChangesNothingAsync(factory, exercise.Id, client, id, after);
    }

    [RequiresDockerFact]
    public async Task APostTextOverride_ChangesOnlyThePost()
    {
        var (exercise, token) = await _seed.ExerciseAsync();
        var outletId = await SeedWeatherDeskAsync(exercise.Id);
        using var factory = new WeatherConformanceFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(exercise.Host, token);
        StartClock(factory, exercise.Id);

        var warning = WeatherPayloads.Warning();
        warning["delivery"]!["post"]!["text"] = PostOverride;
        var id = await IssueAsync(factory, exercise.Id, outletId, warning, Original);

        var surfaces = await ReadSurfacesAsync(client, id);
        surfaces.PostFirstLine.Should().Be(PostOverride, "the override is the post's text");
        surfaces.Permalink.Should().Be(Original, "the override never reaches the product page");
        surfaces.Alert.Should().Be(Original, "the override never reaches the bar");
        surfaces.SummaryTop.Should().Be(Original, "the override never reaches the widget");

        await CorrectAsync(factory, exercise.Id, id, Corrected);

        var after = await ReadSurfacesAsync(client, id);
        after.PostFirstLine.Should().Be(PostOverride, "the corrected headline does not rewrite the post either");
        after.Permalink.Should().Be(Corrected);
        after.Alert.Should().Be(Corrected);
        after.SummaryTop.Should().Be(Corrected);

        await AssertSweepChangesNothingAsync(factory, exercise.Id, client, id, after);
    }

    // ---- reads (participant HTTP only) ---------------------------------------------------------------------------

    private static async Task<Surfaces> ReadSurfacesAsync(HttpClient client, Guid id)
    {
        using var permalink = await GetJsonAsync(client, $"/api/channels/weather/content/weather-desk/{await SlugAsync(client, id)}");
        var root = permalink.RootElement;
        root.GetProperty("id").GetString().Should().Be(id.ToString());
        var postId = root.GetProperty("pairedPostId").GetString();
        postId.Should().NotBeNullOrEmpty("the default delivery makes a @WeatherDesk post");

        using var alerts = await GetJsonAsync(client, "/api/alerts");
        var forItem = alerts.RootElement.GetProperty("alerts").EnumerateArray()
            .Where(a => a.GetProperty("contentId").GetString() == id.ToString())
            .ToList();
        forItem.Should().ContainSingle("one active alert for the warning");
        alerts.RootElement.GetProperty("alerts").GetArrayLength()
            .Should().Be(1, "the exercise has exactly one active alert, so none was raised under another id");

        using var summary = await GetJsonAsync(client, $"/api/weather/summary?zone={Zone}");
        var top = summary.RootElement.GetProperty("top");
        top.GetProperty("permalink").GetString().Should().Be(root.GetProperty("permalink").GetString(), "the top product is this one");

        using var feed = await GetJsonAsync(client, "/api/feed");
        var post = feed.RootElement.EnumerateArray().Should()
            .ContainSingle(p => p.GetProperty("id").GetString() == postId, "the paired post is on the participant feed").Which;
        var postText = post.GetProperty("text").GetString()!;
        postText.Should().EndWith(root.GetProperty("permalink").GetString(), "the post links the product");

        return new Surfaces(
            Permalink: root.GetProperty("headline").GetString(),
            Alert: forItem[0].GetProperty("message").GetString(),
            AlertCount: forItem.Count,
            SummaryTop: top.GetProperty("headline").GetString(),
            PostFirstLine: postText.Split('\n')[0],
            PostId: postId);
    }

    /// <summary>The product's slug, read from the participant list (the funnel stamps it; a correction keeps it).</summary>
    private static async Task<string> SlugAsync(HttpClient client, Guid id)
    {
        using var list = await GetJsonAsync(client, "/api/channels/weather/content");
        return list.RootElement.GetProperty("items").EnumerateArray()
            .Single(i => i.GetProperty("id").GetString() == id.ToString())
            .GetProperty("slug").GetString()!;
    }

    private static async Task<JsonDocument> GetJsonAsync(HttpClient client, string path)
    {
        var response = await client.GetAsync(path);
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, "{0}: {1}", path, body);
        return JsonDocument.Parse(body);
    }

    // ---- the sweep ------------------------------------------------------------------------------------------------

    private static async Task AssertSweepChangesNothingAsync(
        WeatherConformanceFactory factory, Guid exerciseId, HttpClient client, Guid id, Surfaces expected)
    {
        factory.Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1));

        (await factory.Sweeper.SweepExerciseAsync(exerciseId)).Should().Be(0, "the funnel already converged the bar");
        (await ReadSurfacesAsync(client, id)).Should().Be(expected, "a sweep never moves any surface off the stored headline");

        // Positive control: the zero above is the sweep LOOKING and finding nothing, not a skip (no scenario time, busy gate,
        // no raiser, unswept status, no candidates all return 0 too). Lose the warning's alert behind the funnel's back, and
        // the same sweep in the same setup must repair it with the same stored headline.
        await ClearActiveAlertAsync(factory, exerciseId, id);
        (await factory.Sweeper.SweepExerciseAsync(exerciseId)).Should().Be(1, "the sweep really runs here: it re-raises a lost alert");
        (await ReadSurfacesAsync(client, id)).Should().Be(expected, "the repaired alert carries the same stored headline");
    }

    /// <summary>Clears the product's active alert row directly (a raise lost outside the funnel), at scenario now.</summary>
    private static async Task ClearActiveAlertAsync(WeatherConformanceFactory factory, Guid exerciseId, Guid id)
    {
        using var scope = Scope(factory, exerciseId);
        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var active = await db.ChannelAlerts
            .Where(alert => alert.SourceContentId == id && alert.ClearedScenarioTime == null)
            .ToListAsync();
        active.Should().ContainSingle("the control starts from the one converged alert");
        active[0].ClearedScenarioTime = factory.Services.GetRequiredService<IExerciseClock>().CurrentScenarioTime(exerciseId);
        await db.SaveChangesAsync();
    }

    // ---- writes (the real funnel) ---------------------------------------------------------------------------------

    private static void StartClock(WeatherConformanceFactory factory, Guid exerciseId) =>
        factory.Services.GetRequiredService<IExerciseClock>().Start(exerciseId, ScenarioNow, TimeZoneInfo.Utc);

    private static async Task<Guid> IssueAsync(
        WeatherConformanceFactory factory, Guid exerciseId, Guid outletId, JsonObject payload, string headline)
    {
        using var scope = Scope(factory, exerciseId);
        var funnel = scope.ServiceProvider.GetRequiredService<IContentPublishService>();
        var draft = await funnel.CreateDraftAsync(Request(outletId, payload, headline), Controller);
        draft.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", draft.Errors));
        var id = Guid.Parse(draft.Item!.Id);

        var published = await funnel.PublishAsync(id, null, Controller);
        published.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", published.Errors));
        published.SideEffectWarnings.Should().BeNullOrEmpty("the alert and the post both went out");
        return id;
    }

    /// <summary>A correction of the stored product with a new headline: story 04's <c>TryReviseAsync</c>.</summary>
    private static async Task CorrectAsync(WeatherConformanceFactory factory, Guid exerciseId, Guid id, string headline)
    {
        using var scope = Scope(factory, exerciseId);
        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var item = await db.ContentItems.AsNoTracking().SingleAsync(i => i.Id == id);
        var payload = JsonNode.Parse(item.PayloadJson)!.AsObject();
        payload.Remove("supersedesPermalink");

        var result = await scope.ServiceProvider.GetRequiredService<IContentPublishService>().ReviseAsync(
            id,
            new ReviseOptions
            {
                Kind = ChannelVocabulary.RevisionCorrection,
                Note = "Corrected the expiry time.",
                Fields = Request(item.OutletId, payload, headline) with { Version = item.Version },
            },
            Controller);
        result.Outcome.Should().Be(ContentPublishOutcome.Ok, string.Join("; ", result.Errors));
    }

    private static ContentWriteRequest Request(Guid outletId, JsonObject payload, string headline) => new()
    {
        Kind = ChannelVocabulary.KindWeatherProduct,
        OutletId = outletId.ToString(),
        Headline = headline,
        BodyHtml = "Radar indicated rotation near the county line.",
        Payload = payload,
    };

    /// <summary>A background-style scope resolved to the exercise (scope set before anything resolves the context).</summary>
    private static IServiceScope Scope(WeatherConformanceFactory factory, Guid exerciseId)
    {
        var scope = factory.Services.CreateScope();
        ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = exerciseId;
        ((OrganizationContext)scope.ServiceProvider.GetRequiredService<IOrganizationContext>()).CurrentOrganizationId =
            Organization.DefaultOrganizationId;
        return scope;
    }

    // ---- seed ----------------------------------------------------------------------------------------------------

    /// <summary>A Weather Desk outlet paired with an <c>@WeatherDesk</c> persona, and the fixture's three zones.</summary>
    private async Task<Guid> SeedWeatherDeskAsync(Guid exerciseId)
    {
        await using var db = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var persona = new Persona
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            Handle = "@WeatherDesk",
            DisplayName = "The Weather Desk",
            Kind = "organization",
        };
        db.Personas.Add(persona);
        var outlet = new Outlet
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            ChannelId = ChannelVocabulary.Weather,
            Slug = "weather-desk",
            Name = "The Weather Desk",
            SkinKey = "weather-desk",
            PairedPersonaId = persona.Id,
            Enabled = true,
            SortOrder = 1,
            Version = 1,
        };
        db.Outlets.Add(outlet);
        var order = 0;
        foreach (var zone in WeatherPayloads.Zones)
        {
            order++;
            db.WeatherZones.Add(new WeatherZone
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                Slug = zone,
                Name = $"Zone {zone}",
                Kind = "county",
                SortOrder = order,
                IsDefault = order == 1,
                Version = 1,
            });
        }

        await db.SaveChangesAsync();
        return outlet.Id;
    }

    /// <summary>What each participant surface shows for the warning.</summary>
    private sealed record Surfaces(
        string? Permalink, string? Alert, int AlertCount, string? SummaryTop, string? PostFirstLine, string? PostId);
}
