namespace Pulse.WebApi.Tests.Features.Weather.Timeline;

using System;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Weather.Timeline;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Weather.Read;
using Pulse.WebApi.Tests.Features.Weather.Zones;
using Xunit;

/// <summary>
/// Weather story 05 (#756) over HTTP on real SQL, through story 02's host (<see cref="WeatherZoneTestHost"/>, via
/// <see cref="WeatherTimelineTestHost"/>, which adds the funnel's broadcaster edge: the REAL
/// <c>AddChannels()</c> + <c>AddWeather()</c>, <c>MapWeather()</c>, the SHIPPED staff and controller filters, the real funnel):
/// the staff-only gates (AC-5), the isolation suite for both routes (XC-001, always Critical: another exercise's items are never
/// listed and its product id is the unknown-id 404), and the helper's 200 / 409 on the wire (AC-3).
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class WeatherTimelineEndpointsTests
{
    private static readonly DateTimeOffset T0 = WeatherReadRows.T0;

    private readonly MsSqlContainerFixture _fixture;

    public WeatherTimelineEndpointsTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    [RequiresDockerFact]
    public async Task AC5_BothRoutes_RefuseParticipants401_UnassignedStaff403_AndReadOnlyRolesMayGetButNotPost()
    {
        await using var host = await WeatherTimelineTestHost.StartAsync(_fixture.ConnectionString!);
        var seeded = await host.SeedExerciseAsync();
        var elsewhere = await host.SeedExerciseAsync();
        var evaluator = await host.AddStaffAsync(seeded.ExerciseId, "evaluator");
        var watch = await SeedWatchAsync(host, seeded.ExerciseId);
        var issue = IssueUpdatePath(watch.Id);

        host.ActAs(seeded.ExerciseId, staffUserId: null);
        (await host.GetAsync(WeatherTimelineEndpoints.TimelineRoute)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a participant session is not staff");
        (await host.PostAsync(issue, new { action = "update" })).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        host.ActAs(seeded.ExerciseId, elsewhere.StaffUserId);
        (await host.GetAsync(WeatherTimelineEndpoints.TimelineRoute)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await host.PostAsync(issue, new { action = "update" })).StatusCode.Should().Be(HttpStatusCode.Forbidden);

        host.ActAs(seeded.ExerciseId, evaluator);
        (await host.GetAsync(WeatherTimelineEndpoints.TimelineRoute)).StatusCode.Should().Be(HttpStatusCode.OK, "any assigned staff role reads");
        (await host.PostAsync(issue, new { action = "update" })).StatusCode.Should().Be(HttpStatusCode.Forbidden, "only a controller issues a follow-up");

        await using var db = host.Db(seeded.ExerciseId);
        (await db.ContentItems.CountAsync()).Should().Be(1, "no refused call drafted anything");
    }

    [RequiresDockerFact]
    public async Task AC1_AController_ReadsTheTimeline_WithTheFixedWireShape()
    {
        await using var host = await WeatherTimelineTestHost.StartAsync(_fixture.ConnectionString!);
        var seeded = await host.SeedExerciseAsync();
        var watch = await SeedWatchAsync(host, seeded.ExerciseId);
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        using var response = await host.GetAsync($"{WeatherTimelineEndpoints.TimelineRoute}?zone=kestrel-county-north");

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        json.RootElement.EnumerateObject().Select(p => p.Name).Should().Equal("nowScenarioTime", "nowWallClock", "items", "truncated");
        var item = json.RootElement.GetProperty("items").EnumerateArray().Should().ContainSingle().Subject;
        item.GetProperty("id").GetString().Should().Be(watch.Id.ToString());
        item.GetProperty("status").GetString().Should().Be("published");
        (await host.GetAsync($"{WeatherTimelineEndpoints.TimelineRoute}?zone=Not%20A%20Slug")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [RequiresDockerFact]
    public async Task AC3_AController_IssuesAFollowUp_200WithTheDraft_And409ForAnInvalidTransition()
    {
        await using var host = await WeatherTimelineTestHost.StartAsync(_fixture.ConnectionString!);
        var seeded = await host.SeedExerciseAsync();
        var watch = await SeedWatchAsync(host, seeded.ExerciseId);
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        using var created = await host.PostAsync(IssueUpdatePath(watch.Id), new { action = "cancel" });
        created.StatusCode.Should().Be(HttpStatusCode.OK, await created.Content.ReadAsStringAsync());
        var draft = (await created.Content.ReadFromJsonAsync<ChannelContentStaffDto>())!;
        draft.Status.Should().Be(ChannelVocabulary.StatusDraft);
        draft.Payload["supersedesContentId"]!.GetValue<string>().Should().Be(watch.Id.ToString());

        await using var db = host.Db(seeded.ExerciseId);
        var warning = await SeedWatchAsync(host, seeded.ExerciseId, productType: "warning", slug: "tornado-warning");
        using var conflict = await host.PostAsync(IssueUpdatePath(warning.Id), new { action = "upgrade" });
        conflict.StatusCode.Should().Be(HttpStatusCode.Conflict);
        (await JsonDocument.ParseAsync(await conflict.Content.ReadAsStreamAsync())).RootElement.GetProperty("detail").GetString()
            .Should().Be(WeatherIssueUpdateService.UpgradeWarningMessage, "the client shows the readable detail");
        (await host.PostAsync(IssueUpdatePath(watch.Id), new { })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        (await db.ContentItems.CountAsync(c => c.Status == ChannelVocabulary.StatusPublished)).Should().Be(2, "the helper never publishes");
    }

    [RequiresDockerFact]
    public async Task AC5_Isolation_ExerciseBListsNoneOfA_AndAsProductIdIsTheUnknownId404()
    {
        await using var host = await WeatherTimelineTestHost.StartAsync(_fixture.ConnectionString!);
        var a = await host.SeedExerciseAsync();
        var b = await host.SeedExerciseAsync();
        var aWatch = await SeedWatchAsync(host, a.ExerciseId);
        var bWatch = await SeedWatchAsync(host, b.ExerciseId);
        host.ActAs(b.ExerciseId, b.StaffUserId);

        using var timeline = await host.GetAsync(WeatherTimelineEndpoints.TimelineRoute);
        var dto = (await timeline.Content.ReadFromJsonAsync<WeatherTimelineDto>())!;
        dto.Items.Select(i => i.Id).Should().Equal(bWatch.Id.ToString());

        var cross = await ProblemAsync(await host.PostAsync(IssueUpdatePath(aWatch.Id), new { action = "update" }));
        var unknown = await ProblemAsync(await host.PostAsync(IssueUpdatePath(Guid.NewGuid()), new { action = "update" }));
        cross.Should().Be(unknown, "another exercise's product answers exactly like an unknown id (XC-001)");
        cross.Status.Should().Be(404);

        await using var aDb = host.Db(a.ExerciseId);
        (await aDb.ContentItems.CountAsync()).Should().Be(1, "nothing was drafted into A");
        await using var bDb = host.Db(b.ExerciseId);
        (await bDb.ContentItems.CountAsync()).Should().Be(1, "nothing was drafted into B either");
        await using var unscoped = host.Db(null);
        (await unscoped.ContentItems.CountAsync()).Should().Be(0, "an unset scope sees zero rows (fail closed)");
    }

    private static string IssueUpdatePath(Guid id) => $"/api/weather/products/{id}/issue-update";

    private static async Task<(int Status, string? Detail)> ProblemAsync(HttpResponseMessage response)
    {
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return ((int)response.StatusCode, json.RootElement.GetProperty("detail").GetString());
    }

    private static async Task<ContentItem> SeedWatchAsync(
        WeatherZoneTestHost host, Guid exerciseId, string productType = "watch", string slug = "tornado-watch")
    {
        await using var db = host.Db(exerciseId);
        var outlet = await db.Outlets.FirstOrDefaultAsync(o => o.ChannelId == ChannelVocabulary.Weather);
        if (outlet is null)
        {
            outlet = WeatherReadRows.Outlet(exerciseId, WeatherReadHarness.OutletSlug);
            db.Outlets.Add(outlet);
            await db.SaveChangesAsync();
            await host.AddZoneAsync(exerciseId, "kestrel-county-north", isDefault: true);
        }

        var item = WeatherReadRows.Item(
            exerciseId,
            outlet.Id,
            ChannelVocabulary.KindWeatherProduct,
            WeatherReadRows.Product(productType, ["kestrel-county-north"], T0.AddHours(-1), T0.AddHours(30)),
            slug,
            T0.AddMinutes(-30));
        db.ContentItems.Add(item);
        await db.SaveChangesAsync();
        return item;
    }
}
