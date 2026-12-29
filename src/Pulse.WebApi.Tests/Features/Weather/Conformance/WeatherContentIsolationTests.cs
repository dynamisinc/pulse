namespace Pulse.WebApi.Tests.Features.Weather.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Read;
using Pulse.WebApi.Tests.Features.Weather.Kinds;
using Xunit;

/// <summary>
/// Weather story 14 (#765), AC "Weather content isolation and gate" (XC-001/002), on the REAL <c>Program</c> pipeline and
/// real SQL: exercises A and B each have a Weather Desk outlet (the same <c>weather-desk</c> slug) carrying a real warning
/// and a real forecast payload (story 01's fixtures). B asking for A's permalinks gets the unknown-slug answer byte for
/// byte, B's weather list carries nothing of A's, and with <c>weather</c> disabled the list and permalink routes are the
/// same 404. Seeds through F06's <see cref="ContentReadSeeder"/>; hosts on <see cref="WeatherConformanceFactory"/> so
/// the SHIPPED weather kinds project the payloads.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class WeatherContentIsolationTests
{
    private const string Outlet = "weather-desk";
    private const string ListRoute = "/api/channels/weather/content";

    private readonly ContentReadSeeder _seed;

    public WeatherContentIsolationTests(MsSqlContainerFixture fixture)
    {
        _seed = new ContentReadSeeder(fixture);
    }

    [RequiresDockerFact]
    public async Task BAskingForAsWeatherPermalinks_GetsExactlyTheUnknownSlugAnswer_AndBsListShowsNoneOfAsItems()
    {
        var (a, aToken) = await _seed.ExerciseAsync();
        var (b, bToken) = await _seed.ExerciseAsync();
        var aItems = await SeedWeatherAsync(a.Id, "a");
        var bItems = await SeedWeatherAsync(b.Id, "b");

        using var factory = new WeatherConformanceFactory(_seed.ConnectionString);
        using var aClient = factory.CreateClientFor(a.Host, aToken);
        using var bClient = factory.CreateClientFor(b.Host, bToken);

        // Control: A's own permalinks answer, so B's miss below is the scope closing the door, not a bad seed.
        foreach (var item in aItems)
        {
            var own = await aClient.GetAsync(Permalink(item.Slug));
            own.StatusCode.Should().Be(HttpStatusCode.OK, "A reads its own {0}", item.Slug);
            (await own.Content.ReadAsStringAsync()).Should().Contain(Marker("a"), "the control carries A's marker");
        }

        var unknown = await bClient.GetAsync(Permalink("never-existed"));
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        foreach (var item in aItems)
        {
            await AssertSameResponseAsync(
                await bClient.GetAsync(Permalink(item.Slug)), unknown, $"B asking for A's {item.Kind} '{item.Slug}' (XC-001)");
        }

        // B's own list: exactly B's two items, nothing of A's (ids, slugs, headlines, payload text).
        var bList = await bClient.GetAsync(ListRoute);
        var bRaw = await bList.Content.ReadAsStringAsync();
        bList.StatusCode.Should().Be(HttpStatusCode.OK, bRaw);
        using (var doc = JsonDocument.Parse(bRaw))
        {
            doc.RootElement.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetString())
                .Should().BeEquivalentTo(bItems.Select(i => i.Id.ToString()), "B's list is B's items only");
        }

        AssertCarriesNothingOf(bRaw, aItems, "B's weather list");

        // The outlet filter names a slug both exercises use: it still narrows within B, never widens to A.
        var bFiltered = await bClient.GetAsync($"{ListRoute}?outlet={Outlet}");
        var bFilteredRaw = await bFiltered.Content.ReadAsStringAsync();
        bFiltered.StatusCode.Should().Be(HttpStatusCode.OK, bFilteredRaw);
        using (var doc = JsonDocument.Parse(bFilteredRaw))
        {
            doc.RootElement.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("id").GetString())
                .Should().BeEquivalentTo(bItems.Select(i => i.Id.ToString()), "the filter still lists exactly B's items");
        }

        AssertCarriesNothingOf(bFilteredRaw, aItems, "B's list filtered to the shared outlet slug");
    }

    [RequiresDockerFact]
    public async Task WithWeatherDisabled_TheListAndPermalinkRoutes_AreTheSame404AsAnUnknownSlug()
    {
        var (a, aToken) = await _seed.ExerciseAsync();
        var aItems = await SeedWeatherAsync(a.Id, "a");

        using var factory = new WeatherConformanceFactory(_seed.ConnectionString);
        using var client = factory.CreateClientFor(a.Host, aToken);

        var unknown = await client.GetAsync(Permalink("never-existed"));
        unknown.StatusCode.Should().Be(HttpStatusCode.NotFound);
        (await client.GetAsync(ListRoute)).StatusCode.Should().Be(HttpStatusCode.OK, "control: enabled, the list answers");

        await _seed.SetEnabledChannelsAsync(a.Id, "social,news,press,portal");

        var list = await client.GetAsync(ListRoute);
        list.StatusCode.Should().Be(HttpStatusCode.NotFound);
        await AssertSameResponseAsync(list, unknown, "the disabled channel's list");
        await AssertSameResponseAsync(await client.GetAsync($"{ListRoute}?outlet={Outlet}"), unknown, "the disabled list, filtered");
        foreach (var item in aItems)
        {
            var permalink = await client.GetAsync(Permalink(item.Slug));
            permalink.StatusCode.Should().Be(HttpStatusCode.NotFound);
            await AssertSameResponseAsync(permalink, unknown, $"the disabled channel's {item.Kind} permalink");
        }
    }

    private static string Permalink(string slug) => $"{ListRoute}/{Outlet}/{slug}";

    private static string Marker(string exercise) => $"ISOLATION-{exercise.ToUpperInvariant()}-ONLY";

    /// <summary>Seeds one published warning and one published forecast with real payloads, each carrying the exercise's marker.</summary>
    private async Task<List<ContentItem>> SeedWeatherAsync(Guid exerciseId, string exercise)
    {
        var marker = Marker(exercise);
        var outlet = await _seed.OutletAsync(exerciseId, ChannelVocabulary.Weather, Outlet, name: "The Weather Desk");

        var warning = WeatherPayloads.Warning();
        warning["ibw"]!["where"] = $"Northern Kestrel County {marker}.";
        var forecast = WeatherPayloads.Forecast();
        forecast["discussion"] = $"A strong cold front crosses the county this afternoon. {marker}";

        var product = await _seed.ItemAsync(outlet, $"tornado-warning-{exercise}", configure: item => Weather(
            item, ChannelVocabulary.KindWeatherProduct, warning, $"Tornado Warning {marker}"));
        var zoneForecast = await _seed.ItemAsync(
            outlet,
            $"forecast-{exercise}",
            published: ContentReadSeeder.BaseTime.AddMinutes(-10),
            configure: item => Weather(item, ChannelVocabulary.KindForecast, forecast, $"Forecast {marker}"));
        return [product, zoneForecast];
    }

    private static void Weather(ContentItem item, string kind, JsonObject payload, string headline)
    {
        item.Kind = kind;
        item.PayloadJson = payload.ToJsonString();
        item.Headline = headline;
        item.Dek = headline;
        item.BodyHtml = $"<p>{headline}</p>";
    }

    private static void AssertCarriesNothingOf(string raw, IEnumerable<ContentItem> foreign, string because)
    {
        raw.Should().NotContain(Marker("a"), "{0} never carries A's headline or payload text (XC-001)", because);
        foreach (var item in foreign)
        {
            raw.Should().NotContain(item.Id.ToString(), "{0} never carries A's item id", because);
            raw.Should().NotContain(item.Slug, "{0} never carries A's slug", because);
        }
    }

    /// <summary>Same status, same bytes, same content headers: indistinguishable from the unknown-slug answer.</summary>
    private static async Task AssertSameResponseAsync(HttpResponseMessage actual, HttpResponseMessage expected, string because)
    {
        actual.StatusCode.Should().Be(expected.StatusCode, because);
        (await actual.Content.ReadAsByteArrayAsync()).Should().Equal(await expected.Content.ReadAsByteArrayAsync(), because);
        actual.Content.Headers.ContentType.Should().Be(expected.Content.Headers.ContentType, because);
        actual.Content.Headers.ContentLength.Should().Be(expected.Content.Headers.ContentLength, because);
    }
}
