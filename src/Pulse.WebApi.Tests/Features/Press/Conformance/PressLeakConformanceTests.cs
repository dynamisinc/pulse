namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// Press-room story 15 (#751) AC "Leak test (XC-002)": the serialized participant AND author JSON of a release in every
/// state — draft, scheduled, published (with a PDF attachment), revised, retracted — over the REAL pipeline, scanned by
/// <see cref="PressConformanceAssertions.Leaks"/> for provenance and staff placement (<c>origin</c>, <c>actingHumanId</c>,
/// <c>injectId</c>, <c>featuredRank</c>, <c>background</c>, <c>exerciseId</c>…), wall-clock fields and values, approval
/// internals, and absolute URLs.
/// </summary>
/// <remarks>
/// <para>
/// <b>Participant JSON</b> (a citizen): the wire, the newsroom, every state's permalink and the in-sim link card. It also
/// carries no <c>crossPost</c>, <c>approval</c>, <c>inputPath</c>, <c>boilerplate</c>, <c>version</c>, return note or
/// embargo time (story 01's projection).
/// </para>
/// <para>
/// <b>Author JSON</b> (the granted PIO): each state's <c>GET</c>, the list, every verb's action result and a 409's
/// <c>item</c>. The frozen PC-2 author payload keeps <c>payload.crossPost</c> and <c>payload.inputPath</c> — the author's own
/// composer state, read back by the composer (story 04/05) — and <c>returnNote</c> is the one sanctioned approval field;
/// any other <c>crossPost</c> or approval key is a leak.
/// </para>
/// <para>
/// <b>Absolute URLs.</b> The one sanctioned absolute URL is a signed media read URL (<c>url</c>/<c>posterUrl</c> of a
/// <c>ContentMediaDto</c>: a SAS URL is absolute by nature). Permalinks, links and every other string must be relative.
/// </para>
/// </remarks>
public sealed class PressLeakConformanceTests
{
    private const string AuthorCrossPost = ".payload.crossPost";

    [Fact]
    public async Task EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrl()
    {
        using var host = new PressConformanceHost();
        await EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrlCore(host);
    }

    /// <summary>The body of <see cref="EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrl"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task EveryReleaseState_SerializesNoStaffFieldWallClockApprovalInternalOrAbsoluteUrlCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var authorJson = new List<(string What, string Json)>();
        var participantJson = new List<(string What, string Json)>();

        // ---- Build one release per state, keeping every author response on the way. ----
        var draft = await CreateAsync(author, world.Write(headline: "Draft release"), authorJson);
        var scheduled = await CreateAsync(author, world.Write(headline: "Scheduled release"), authorJson);
        authorJson.Add(("schedule result", await PostAsync(author, $"/api/press/releases/{scheduled.Id}/schedule",
            new { confirmed = true, version = scheduled.Version, scenarioTime = PressConformanceWorld.FarFuture, crossPost = new { text = "Embargoed post" } })));

        // Gate-2 W1: the published and revised releases each carry an image with alt text, so the scan sees a real
        // ContentMediaDto (a staff field on it — blobName, uploadedByHumanId — would be caught).
        var documentId = await PressConformanceWorld.UploadDocumentAsync(author);
        var publishedImage = await PressConformanceWorld.UploadImageAsync(author);
        var published = await CreateAsync(
            author,
            world.Write(headline: "Published release") with
            {
                DocumentMediaId = documentId,
                Images = [new ReleaseImageWriteDto { MediaId = publishedImage, Alt = "Map of the three shelters" }],
            },
            authorJson);
        authorJson.Add(("publish result", await PostAsync(author, $"/api/press/releases/{published.Id}/publish",
            new { confirmed = true, version = published.Version, crossPost = new { text = "Shelters are open." } })));

        var revisedImage = await PressConformanceWorld.UploadImageAsync(author);
        var revised = await CreateAsync(author, world.Write(headline: "Revised release"), authorJson);
        var revisedPublished = await PressConformanceWorld.PublishAsync(author, revised);
        authorJson.Add(("revise result", await PostAsync(author, $"/api/press/releases/{revised.Id}/revise", new
        {
            kind = ChannelVocabulary.RevisionUpdate,
            note = "Adds a fourth shelter.",
            fields = world.Write(headline: "Revised release (updated)", version: revisedPublished.Version) with
            {
                Images = [new ReleaseImageWriteDto { MediaId = revisedImage, Alt = "The fourth shelter" }],
            },
        })));

        var retracted = await PressConformanceWorld.PublishAsync(author, await CreateAsync(author, world.Write(headline: "Retracted release"), authorJson));
        await world.RetractAsStaffAsync(retracted.Id);

        using (var stale = await author.PutAsJsonAsync($"/api/press/releases/{draft.Id}", world.Write(headline: "Stale", version: draft.Version - 1)))
        {
            stale.StatusCode.Should().Be(HttpStatusCode.Conflict, "a stale version is the 409 whose item is the author view");
            authorJson.Add(("409 problem", await stale.Content.ReadAsStringAsync()));
        }

        // ---- The author's reads of every state. ----
        foreach (var (state, id) in new[] { ("draft", draft.Id), ("scheduled", scheduled.Id), ("published", published.Id), ("revised", revised.Id), ("retracted", retracted.Id) })
        {
            using var get = await author.GetAsync(new Uri($"/api/press/releases/{id}", UriKind.Relative));
            get.StatusCode.Should().Be(HttpStatusCode.OK, "the author reads their {0} release", state);
            authorJson.Add(($"author GET ({state})", await get.Content.ReadAsStringAsync()));
        }

        // Every registered author READ of a release, against the target the shared helper picks (Gate-3 CR-001): the
        // revisions read (#1004) gets the revised release, so revision 1 exists; a future author GET joins automatically.
        // Built from the author's CURRENT views (post-publish, post-revise), so each target's version and permalink are live.
        ReleaseAuthorDto Current(string state) =>
            JsonSerializer.Deserialize<ReleaseAuthorDto>(authorJson.Single(a => a.What == $"author GET ({state})").Json)!;
        var targets = new PressProbeTargets(world, Current("draft"), Current("published"), Current("revised"));
        targets.Published.Permalink.Should().NotBeNull("the published target is the live published release");
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.Author && r.Method == "GET" && r.Target == PressRouteTarget.Release))
        {
            using var read = await SendAsync(author, route, targets.For(route));
            var readBody = await read.Content.ReadAsStringAsync();
            read.StatusCode.Should().Be(HttpStatusCode.OK, "the author reads {0} of their release: {1}", route.Key, readBody);
            authorJson.Add(($"author {route.Key}", readBody));
        }

        using (var list = await author.GetAsync(new Uri("/api/press/releases", UriKind.Relative)))
        {
            var listBody = await list.Content.ReadAsStringAsync();
            list.StatusCode.Should().Be(HttpStatusCode.OK, "the author reads their own list: {0}", listBody);
            listBody.Should().Contain(draft.Id, "the scanned author list carries the releases");
            authorJson.Add(("author list", listBody));
        }

        // ---- A citizen's reads of every state. ----
        using var citizen = await world.ClientAsync(PressCaller.Citizen);
        var newsroom = await world.NewsroomSlugAsync(world.Org);
        // Gate-1 W-004: each read asserts its status, so a scan of an error body can never pass for a scan of the payload.
        participantJson.Add(("wire", await GetAsync(citizen, "/api/channels/press/content?limit=50", HttpStatusCode.OK)));
        participantJson.Add(("newsroom", await GetAsync(citizen, $"/api/channels/press/content?outlet={newsroom}&limit=50", HttpStatusCode.OK)));
        foreach (var (state, id, visible) in new[]
        {
            ("draft", draft.Id, false), ("scheduled", scheduled.Id, false), ("published", published.Id, true),
            ("revised", revised.Id, true), ("retracted", retracted.Id, false),
        })
        {
            var row = await world.RawRowAsync(id);
            var path = $"/press/{newsroom}/{row.Slug}";

            // A retracted release's permalink answers 200 with the XC-010 tombstone; a draft or scheduled one is the bare 404.
            var permalinkStatus = visible || state == "retracted" ? HttpStatusCode.OK : HttpStatusCode.NotFound;
            participantJson.Add(($"permalink ({state})", await GetAsync(citizen, $"/api/channels/press/content/{newsroom}/{row.Slug}", permalinkStatus)));

            // The link card resolves only a live published release (InSimLinkResolver); a tombstone gets no card.
            participantJson.Add(($"link card ({state})", await GetAsync(
                citizen, $"/api/link-previews?path={Uri.EscapeDataString(path)}", visible ? HttpStatusCode.OK : HttpStatusCode.NotFound)));
        }

        var tombstone = participantJson.Single(p => p.What == "permalink (retracted)").Json;
        tombstone.Should().Contain("\"retractedScenarioTime\"", "the retracted permalink is the XC-010 tombstone");
        tombstone.Should().NotContain("Retracted release", "the tombstone carries no headline or body of the retracted release");

        participantJson.Select(p => p.Json).Should().Contain(
            json => json.Contains("\"document\"", StringComparison.Ordinal), "the published release's attachment is in the scanned JSON");

        // Gate-2 S1: the listings scanned really carry the live releases.
        foreach (var listing in new[] { "wire", "newsroom" })
        {
            var json = participantJson.Single(p => p.What == listing).Json;
            json.Should().Contain(published.Id, "the scanned {0} carries the published release", listing);
            json.Should().Contain(revised.Id, "the scanned {0} carries the revised release", listing);
        }

        // Gate-2 W1: each live release's page carries a media object, so the scan really reads ContentMediaDto's keys.
        foreach (var state in new[] { "published", "revised" })
        {
            var media = MediaObjectsOf(participantJson.Single(p => p.What == $"permalink ({state})").Json);
            media.Should().Contain(
                m => m.GetProperty("kind").GetString() == "image" && m.GetProperty("alt").GetString()!.Length > 0,
                "the {0} release page carries its image (media[] or hero) for the scan to read", state);
        }

        authorJson.Where(a => a.What.StartsWith("author GET (published", StringComparison.Ordinal) || a.What.StartsWith("author GET (revised", StringComparison.Ordinal))
            .Should().OnlyContain(a => MediaObjectsOf(a.Json).Any(), "the author view of a live release carries its image too");

        // ---- The scan. ----
        var participantKeys = StaffKeys.Concat(ParticipantOnlyForbiddenKeys).ToList();
        var authorKeys = StaffKeys.Concat(ApprovalInternalKeys).Append("crossPost").ToList();
        var violations = participantJson.SelectMany(p => Leaks(p.Json, participantKeys).Select(v => $"participant {p.What}: {v}"))
            .Concat(authorJson.SelectMany(a => Leaks(a.Json, authorKeys, AuthorCrossPost).Select(v => $"author {a.What}: {v}")))
            .ToList();

        violations.Should().BeEmpty("XC-002: no participant-world press JSON carries a staff field, a wall clock or an absolute URL");
    }

    [Fact]
    public void TheScanner_CatchesEachClassOfLeak()
    {
        // The scan is only as good as its rules: each planted leak is found, and the sanctioned shapes pass.
        var wallNow = DateTimeOffset.UtcNow.ToString("O");
        var planted = $$"""
            {
              "id": "r1",
              "origin": "participant",
              "payload": { "crossPost": { "text": "x" }, "org": { "actingHumanId": "h" } },
              "updatedScenarioTime": "2033-09-04T13:00:00.0000000+00:00",
              "stamp": "{{wallNow}}",
              "permalink": "https://press.example/press/a/b",
              "bodyHtml": "<a href=\"https://evil.example\">x</a>",
              "media": [ { "id": "m", "kind": "document", "url": "https://blob.example/signed?sig=1" } ]
            }
            """;

        var participant = Leaks(planted, StaffKeys.Concat(ParticipantOnlyForbiddenKeys));
        participant.Should().Contain(v => v.StartsWith("$.origin", StringComparison.Ordinal));
        participant.Should().Contain(v => v.StartsWith("$.payload.crossPost", StringComparison.Ordinal));
        participant.Should().Contain(v => v.StartsWith("$.payload.org.actingHumanId", StringComparison.Ordinal));
        participant.Should().Contain(v => v.StartsWith("$.stamp", StringComparison.Ordinal) && v.Contains("wall-clock", StringComparison.Ordinal));
        participant.Should().Contain(v => v.StartsWith("$.permalink", StringComparison.Ordinal) && v.Contains("absolute URL", StringComparison.Ordinal));
        participant.Should().Contain(v => v.StartsWith("$.bodyHtml", StringComparison.Ordinal));
        participant.Should().NotContain(v => v.StartsWith("$.updatedScenarioTime", StringComparison.Ordinal), "scenario time is participant time");
        participant.Should().NotContain(v => v.StartsWith("$.media", StringComparison.Ordinal), "a signed media URL is the sanctioned absolute URL");

        Leaks(planted, ["crossPost"], AuthorCrossPost).Should().NotContain(
            v => v.Contains("forbidden key", StringComparison.Ordinal), "the author payload's own crossPost is frozen PC-2");
        Leaks("""{ "type": "https://tools.ietf.org/html/rfc9110#section-15.5.10", "status": 409 }""", StaffKeys)
            .Should().BeEmpty("a ProblemDetails type URI is the RFC's, not content");
    }

    private static async Task<ReleaseAuthorDto> CreateAsync(
        HttpClient author, ReleaseWriteRequest write, List<(string What, string Json)> authorJson)
    {
        using var created = await author.PostAsJsonAsync("/api/press/releases", write);
        var body = await created.Content.ReadAsStringAsync();
        created.StatusCode.Should().Be(HttpStatusCode.Created, body);
        authorJson.Add(($"create ({write.Headline})", body));
        return JsonSerializer.Deserialize<ReleaseAuthorDto>(body)!;
    }

    private static async Task<string> PostAsync(HttpClient client, string path, object body)
    {
        using var response = await client.PostAsJsonAsync(path, body);
        var json = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(HttpStatusCode.OK, json);
        return json;
    }

    /// <summary>Reads <paramref name="path"/>, asserting the status; a 404 must be the bare one (empty, no content type).</summary>
    private static async Task<string> GetAsync(HttpClient client, string path, HttpStatusCode expected)
    {
        using var response = await client.GetAsync(new Uri(path, UriKind.Relative));
        var body = await response.Content.ReadAsStringAsync();
        response.StatusCode.Should().Be(expected, "{0} answers {1}: {2}", path, expected, body);
        if (expected == HttpStatusCode.NotFound)
        {
            body.Should().BeEmpty("{0} is the bare 404, byte-identical to an unknown id", path);
            response.Content.Headers.ContentType.Should().BeNull("{0} is the bare 404", path);
        }

        return body;
    }

    /// <summary>Every media object (an object with a string <c>kind</c> and a <c>url</c>) anywhere in <paramref name="json"/>.</summary>
    private static List<JsonElement> MediaObjectsOf(string json)
    {
        var found = new List<JsonElement>();
        using var document = JsonDocument.Parse(json);
        Walk(document.RootElement);
        return found;

        void Walk(JsonElement element)
        {
            if (element.ValueKind == JsonValueKind.Object)
            {
                if (element.TryGetProperty("kind", out var kind) && kind.ValueKind == JsonValueKind.String && element.TryGetProperty("url", out _))
                {
                    found.Add(element.Clone());
                }

                foreach (var property in element.EnumerateObject())
                {
                    Walk(property.Value);
                }
            }
            else if (element.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in element.EnumerateArray())
                {
                    Walk(item);
                }
            }
        }
    }
}
