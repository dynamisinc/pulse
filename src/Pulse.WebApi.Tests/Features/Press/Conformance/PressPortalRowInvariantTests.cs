namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Press-room story 15 (#751) AC "Portal-row invariants (R-P1)", over the REAL pipeline with releases in every state —
/// draft, scheduled (embargoed), published, headline-only, revised, retracted, deleted, and another org's published
/// release: every list a portal row can come from (the channel-wide wire <c>/api/channels/press/content</c>, each
/// newsroom <c>?outlet=</c>, the featured list) carries only the live published releases; every summary has a non-empty
/// <c>dek</c> and <c>outlet.name</c> equal to the publishing org's name; a headline-only release's dek is the
/// <c>News release from {org}</c> fallback; and every release is filed under its org's newsroom (never The Wire Room).
/// </summary>
/// <remarks>
/// <b>"The press list endpoint".</b> The author list <c>GET /api/press/releases</c> is the author's own workspace (story 04:
/// their org's drafts and embargoes, with the SCHEDULED chip) and is not a portal row source, so the R-P1 "never lists a
/// draft or embargo" clause is asserted on the participant lists here, and on the author list only for a caller who is
/// not the org (another org's PIO sees none of them).
/// </remarks>
public sealed class PressPortalRowInvariantTests
{
    [Fact]
    public async Task EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutlet()
    {
        using var host = new PressConformanceHost();
        await EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutletCore(host);
    }

    /// <summary>The body of <see cref="EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutlet"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task EveryPortalRowSource_ListsOnlyLivePublishedReleases_WithANonEmptyDekAndThePublishingOrgAsOutletCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        using var otherAuthor = await world.ClientAsync(PressCaller.OtherOrgPio);

        var draft = await world.CreateDraftAsync(author, world.Write(headline: "Draft never listed"));
        var scheduled = await PressConformanceWorld.ScheduleAsync(author, await world.CreateDraftAsync(author, world.Write(headline: "Embargo never listed")));
        var published = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(
            headline: "Shelters open at three county schools",
            bodyHtml: "<p>Fulton County has opened three shelters for residents. Bring medication and ID.</p>")));
        var headlineOnly = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(
            headline: "Boil-water advisory lifted", bodyHtml: string.Empty)));
        var revised = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(headline: "Road closures")));
        revised = await world.ReviseAsync(author, revised);
        var retracted = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(headline: "Retracted never listed")));

        // Gate-1 S-001: the featured list is fed by the real staff lever. Feature two published releases, see both listed,
        // then retract one: the retraction drops it from the featured list (checked with the other sources below).
        using var featuringCitizen = await world.ClientAsync(PressCaller.Citizen);
        await world.FeatureAsStaffAsync(published.Id, rank: 1);
        await world.FeatureAsStaffAsync(retracted.Id, rank: 2);
        // featured=true is the featured block by rank, then every other live release newest first (PRT-004).
        (await AllPagesAsync(featuringCitizen, "/api/channels/press/content?featured=true")).Select(Id).Take(2)
            .Should().Equal([published.Id, retracted.Id], "both featured releases lead the featured list, by rank, before the retraction");
        await world.RetractAsStaffAsync(retracted.Id);
        var deleted = await world.CreateDraftAsync(author, world.Write(headline: "Deleted never listed"));
        using (var delete = await author.DeleteAsync(new Uri($"/api/press/releases/{deleted.Id}", UriKind.Relative)))
        {
            delete.StatusCode.Should().Be(HttpStatusCode.NoContent);
        }

        var otherWrite = new ReleaseWriteRequest
        {
            OrgPersonaId = world.OtherOrg.ToString(),
            Headline = "Water mains repaired",
            BodyHtml = "<p>Atlanta Water repaired two mains overnight.</p>",
        };
        var otherPublished = await PressConformanceWorld.PublishAsync(otherAuthor, await world.CreateDraftAsync(otherAuthor, otherWrite));

        var orgOf = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            [published.Id] = world.OrgName,
            [headlineOnly.Id] = world.OrgName,
            [revised.Id] = world.OrgName,
            [otherPublished.Id] = world.OtherOrgName,
        };
        string[] neverListed = [draft.Id, scheduled.Id, retracted.Id, deleted.Id];

        using var citizen = await world.ClientAsync(PressCaller.Citizen);
        var sources = new List<(string Source, List<JsonElement> Items)>
        {
            ("the wire", await AllPagesAsync(citizen, "/api/channels/press/content")),
            ("the featured list", await AllPagesAsync(citizen, "/api/channels/press/content?featured=true")),
        };
        foreach (var (org, expected) in new[] { (world.Org, new[] { published.Id, headlineOnly.Id, revised.Id }), (world.OtherOrg, new[] { otherPublished.Id }) })
        {
            var slug = await world.NewsroomSlugAsync(org);
            var items = await AllPagesAsync(citizen, $"/api/channels/press/content?outlet={slug}");

            // Gate-2 S2: each newsroom lists exactly its own org's live releases.
            items.Select(Id).Should().BeEquivalentTo(expected, "newsroom {0} lists exactly its org's live published releases", slug);
            sources.Add(($"newsroom {slug}", items));
        }

        sources[0].Items.Select(Id).Should().BeEquivalentTo(orgOf.Keys, "the wire lists exactly the live published releases");
        sources[1].Items.Select(Id).Should().BeEquivalentTo(orgOf.Keys, "the featured list is the featured block plus every other live release");
        sources[1].Items.Select(Id).First().Should().Be(published.Id, "the featured live release still leads; the retracted one is gone (below)");

        foreach (var (source, items) in sources)
        {
            items.Select(Id).Should().NotContain(neverListed, "{0} never lists a draft, an embargo, a retracted or a deleted release (R-P1)", source);
            foreach (var item in items)
            {
                var id = Id(item);
                item.GetProperty("state").GetString().Should().Be(ChannelVocabulary.StatusPublished, "{0}: {1}", source, id);
                item.GetProperty("dek").GetString().Should().NotBeNullOrWhiteSpace("{0}: every portal row has a dek (R-P1), {1}", source, id);
                item.GetProperty("outlet").GetProperty("name").GetString().Should().Be(
                    orgOf[id], "{0}: outlet.name is the publishing org, never The Wire Room", source);
            }
        }

        var headlineOnlyRow = sources[0].Items.Single(i => Id(i) == headlineOnly.Id);
        headlineOnlyRow.GetProperty("dek").GetString().Should().Be($"News release from {world.OrgName}", "the headline-only fallback (ReleaseDek)");
        sources[0].Items.Single(i => Id(i) == published.Id).GetProperty("dek").GetString()
            .Should().Be("Fulton County has opened three shelters for residents.", "a body's dek is its first sentence");

        // Each never-listed release's permalink is the bare 404 too (F06: draft/scheduled/retracted-deleted ≡ unknown).
        var newsroom = await world.NewsroomSlugAsync(world.Org);
        foreach (var id in new[] { draft.Id, scheduled.Id, deleted.Id })
        {
            var row = await world.RawRowAsync(id);
            using var page = await citizen.GetAsync(new Uri($"/api/channels/press/content/{newsroom}/{row.Slug}", UriKind.Relative));
            await PressConformanceAssertions.AssertBare404Async(page, $"the {row.Status} release's permalink");
        }

        // The author list, for a caller who is NOT the org: none of the org's unpublished work.
        using var otherList = await otherAuthor.GetAsync(new Uri("/api/press/releases", UriKind.Relative));
        PressConformanceAssertions.AssertMentionsNone(
            await otherList.Content.ReadAsStringAsync(), "another org's author list never carries this org's drafts or embargoes", draft.Id, scheduled.Id);
    }

    [Fact]
    public async Task EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItself()
    {
        using var host = new PressConformanceHost();
        await EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItselfCore(host);
    }

    /// <summary>The body of <see cref="EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItself"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task EveryRelease_IsFiledUnderItsOrgsNewsroom_UnderTheWireRoom_NeverTheWireRoomItselfCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        using var otherAuthor = await world.ClientAsync(PressCaller.OtherOrgPio);
        await world.CreateDraftAsync(author);
        await PressConformanceWorld.ScheduleAsync(author, await world.CreateDraftAsync(author));
        await world.ReviseAsync(author, await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author)));
        await PressConformanceWorld.PublishAsync(otherAuthor, await world.CreateDraftAsync(otherAuthor, new ReleaseWriteRequest
        {
            OrgPersonaId = world.OtherOrg.ToString(),
            Headline = "Water mains repaired",
            BodyHtml = "<p>Repaired.</p>",
        }));

        await using var read = host.Db(world.ExerciseId);
        var outlets = await read.Outlets.AsNoTracking().Where(o => o.ChannelId == ChannelVocabulary.Press).ToListAsync();
        var wireRoom = outlets.Single(o => o.Slug == PressVocabulary.WireRoomSlug);
        var releases = await read.ContentItems.AsNoTracking().Where(i => i.Kind == ChannelVocabulary.KindRelease).ToListAsync();
        releases.Should().HaveCount(4);

        foreach (var release in releases)
        {
            var payload = JsonNode.Parse(release.PayloadJson)!.AsObject();
            var org = Guid.Parse(payload["orgPersonaId"]!.GetValue<string>());
            var outlet = outlets.Single(o => o.Id == release.OutletId);
            outlet.Id.Should().NotBe(wireRoom.Id, "a release is never filed under The Wire Room (R-P1)");
            outlet.ParentOutletId.Should().Be(wireRoom.Id, "the org newsroom is a child of The Wire Room");
            outlet.PairedPersonaId.Should().Be(org, "the newsroom is the release's own org's");
            outlet.Name.Should().Be(org == world.Org ? world.OrgName : world.OtherOrgName, "outlet.name is the publishing org");
        }
    }

    private static string Id(JsonElement item) => item.GetProperty("id").GetString()!;

    private static async Task<List<JsonElement>> AllPagesAsync(HttpClient client, string path)
    {
        var items = new List<JsonElement>();
        string? cursor = null;
        do
        {
            var separator = path.Contains('?', StringComparison.Ordinal) ? '&' : '?';
            var url = $"{path}{separator}limit=50" + (cursor is null ? string.Empty : $"&cursor={Uri.EscapeDataString(cursor)}");
            using var response = await client.GetAsync(new Uri(url, UriKind.Relative));
            var body = await response.Content.ReadAsStringAsync();
            response.StatusCode.Should().Be(HttpStatusCode.OK, body);
            using var json = JsonDocument.Parse(body);
            items.AddRange(json.RootElement.GetProperty("items").EnumerateArray().Select(i => i.Clone()));
            cursor = json.RootElement.TryGetProperty("nextCursor", out var next) && next.ValueKind == JsonValueKind.String ? next.GetString() : null;
        }
        while (cursor is not null);

        return items;
    }
}
