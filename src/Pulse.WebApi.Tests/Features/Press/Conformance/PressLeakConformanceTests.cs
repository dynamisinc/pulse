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
/// <b>Approval JSON</b> (story 06): the routed approver's inbox, detail and decision results, and the author's view of a
/// release pending approval and returned, its approval audit and its notices. The approver reviews the approval, so its JSON
/// may carry <c>approval</c>, <c>version</c> and the payload's <c>crossPost</c>; it is scanned for the staff keys, the
/// approval trail's provenance keys (<see cref="PressConformanceAssertions.ApprovalProvenanceKeys"/>), wall clocks and
/// absolute URLs. Every scanned JSON (participant, author and approval) also must not carry any of the world's acting-human
/// ids as a VALUE, under any key (<see cref="PressConformanceAssertions.HumanIdLeaks"/>). The author's audit and views get the author rules, plus <c>timing.crossPost</c> (the author's
/// own requested timing on an approval-request row). The STAFF audit
/// (<c>/api/press/staff/releases/{id}/audit</c>) is staff-world by design (it carries <c>actingHumanId</c> and the wall
/// clock for the controller) and is not scanned here; the authorization matrix proves only staff reach it. The same holds for
/// story 12's evaluator read model (<c>/api/press/evaluation/*</c>), which carries <c>actingHumanId</c> and
/// <c>approverHumanId</c> for the evaluator: it is read once, to prove the value scan flags those ids, and is not scanned.
/// Story 12's capture disclosure is participant-world and is scanned (as a citizen and as the author).
/// </para>
/// <para>
/// <b>Absolute URLs.</b> The one sanctioned absolute URL is a signed media read URL (<c>url</c>/<c>posterUrl</c> of a
/// <c>ContentMediaDto</c>: a SAS URL is absolute by nature). Permalinks, links and every other string must be relative.
/// </para>
/// </remarks>
public sealed class PressLeakConformanceTests
{
    private const string AuthorCrossPost = ".payload.crossPost";

    /// <summary>
    /// Story 06: an approval-request row of the author's audit carries the timing the AUTHOR asked for
    /// (<c>PressApprovalTimingDto</c>: action, embargo, whether to cross-post) — the author's own request read back, like
    /// <c>payload.crossPost</c>.
    /// </summary>
    private const string AuthorAuditTimingCrossPost = ".timing.crossPost";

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
        // Story 06: a release held for approval (approval org), so the author audit reads a live approval request.
        var (pending, pendingApprovalId) = await world.PendingReleaseAsync(author, "Pending release");
        var targets = new PressProbeTargets(
            world, Current("draft"), Current("published"), Current("revised"), pending, pendingApprovalId, await world.ApprovalSettingsVersionAsync());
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

        // ---- Story 06: the approval JSON of both sides of an approval. ----
        var approverJson = new List<(string What, string Json)>();
        using (var approver = await world.ClientAsync(PressCaller.Approver))
        {
            authorJson.Add(("author GET (pending approval)", await GetAsync(author, $"/api/press/releases/{pending.Id}", HttpStatusCode.OK)));
            var inbox = await GetAsync(approver, "/api/press/approvals", HttpStatusCode.OK);
            inbox.Should().Contain(pending.Id, "the scanned inbox carries the pending approval");
            approverJson.Add(("approver inbox", inbox));
            approverJson.Add(("approver detail", await GetAsync(approver, $"/api/press/approvals/{pending.Id}", HttpStatusCode.OK)));

            // Return it (the author then reads the returned release, its audit and the notice), and approve a second one.
            using (var returned = await approver.PostAsJsonAsync(
                $"/api/press/approvals/{pending.Id}/return", new { note = "Add the shelter addresses.", version = pending.Version, approvalId = pendingApprovalId }))
            {
                var body = await returned.Content.ReadAsStringAsync();
                returned.StatusCode.Should().Be(HttpStatusCode.OK, "the routed approver returns the release: {0}", body);
                approverJson.Add(("approver return", body));
            }

            var returnedView = await GetAsync(author, $"/api/press/releases/{pending.Id}", HttpStatusCode.OK);
            returnedView.Should().Contain("Add the shelter addresses.", "the author's returned view carries the return note");
            authorJson.Add(("author GET (returned)", returnedView));
            var audit = await GetAsync(author, $"/api/press/releases/{pending.Id}/audit", HttpStatusCode.OK);
            audit.Should().Contain("Add the shelter addresses.", "the scanned author audit carries the return");
            authorJson.Add(("author audit (returned)", audit));
            approverJson.Add(("author inbox (notices)", await GetAsync(author, "/api/press/approvals", HttpStatusCode.OK)));

            var (second, secondApprovalId) = await world.PendingReleaseAsync(author, "Approved release");
            using (var approved = await approver.PostAsJsonAsync(
                $"/api/press/approvals/{second.Id}/approve", new { confirmed = true, version = second.Version, approvalId = secondApprovalId }))
            {
                var body = await approved.Content.ReadAsStringAsync();
                approved.StatusCode.Should().Be(HttpStatusCode.OK, "the routed approver approves the release: {0}", body);
                approverJson.Add(("approver approve", body));
            }

            authorJson.Add(("author audit (approved)", await GetAsync(author, $"/api/press/releases/{second.Id}/audit", HttpStatusCode.OK)));

            // Story 12: the STAFF evaluator read model of the approved release carries the acting and approver human ids by
            // design (EVL-010 joins). It is staff-world, so it is NOT in the scanned sets — but it is read here to prove the
            // value scan would catch exactly those ids, so their absence from every participant, author and approval JSON
            // above and below is the projection, not a blind scanner.
            using var evaluator = await world.ClientAsync(PressCaller.Evaluator);
            var evaluation = await GetAsync(evaluator, $"/api/press/evaluation/releases/{second.Id}", HttpStatusCode.OK);
            evaluation.Should().Contain(world.ApproverHumanId, "the staff evaluator read carries the approver's human id (staff-world)");
            HumanIdLeaks(evaluation, world.HumanIds).Should().NotBeEmpty("the value scan flags the evaluator's human ids, so it would flag them on a participant route");
        }

        // Story 12: the capture disclosure, as a citizen and as the author (participant-world JSON).
        using (var reader = await world.ClientAsync(PressCaller.Citizen))
        {
            participantJson.Add(("disclosure", await GetAsync(reader, "/api/press/disclosure", HttpStatusCode.OK)));
        }

        authorJson.Add(("author disclosure", await GetAsync(author, "/api/press/disclosure", HttpStatusCode.OK)));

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
        var approverKeys = StaffKeys.Concat(ApprovalProvenanceKeys).ToList();
        var humanIds = world.HumanIds;
        humanIds.Should().Contain([world.AuthorHumanId, world.ApproverHumanId], "the value scan knows the author and the approver");
        humanIds.Should().OnlyContain(id => id.Length >= HumanIdFloor, "an id under the floor would be silently skipped (the floor must not fail open)");
        var violations = participantJson.SelectMany(p => Leaks(p.Json, participantKeys).Select(v => $"participant {p.What}: {v}"))
            .Concat(authorJson.SelectMany(a => Leaks(a.Json, authorKeys.Concat(ApprovalProvenanceKeys), AuthorCrossPost, AuthorAuditTimingCrossPost).Select(v => $"author {a.What}: {v}")))
            .Concat(approverJson.SelectMany(a => Leaks(a.Json, approverKeys).Select(v => $"approval {a.What}: {v}")))
            .Concat(participantJson.Concat(authorJson).Concat(approverJson).SelectMany(j => HumanIdLeaks(j.Json, humanIds).Select(v => $"{j.What}: {v}")))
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

        // W-2: the approval provenance keys, and an acting human id as a value under ANY key.
        const string author = "human-author-0123456789abcdef";
        const string viewer = "viewer-fedcba9876543210";
        var approval = $$"""
            { "pending": [{ "requestedByHumanId": "{{author}}", "requestedBy": { "displayName": "Jordan Alvarez" },
              "note": "Sent by {{viewer.ToUpperInvariant()}} for review" }] }
            """;
        Leaks(approval, ApprovalProvenanceKeys).Should().ContainSingle(v => v.StartsWith("$.pending[0].requestedByHumanId", StringComparison.Ordinal));
        var found = HumanIdLeaks(approval, [author, viewer]);
        found.Should().Contain(v => v.StartsWith("$.pending[0].requestedByHumanId", StringComparison.Ordinal), "a whole-value id is found");
        found.Should().Contain(v => v.StartsWith("$.pending[0].note", StringComparison.Ordinal), "an id embedded in prose, in any case, is found (W-3)");
        HumanIdLeaks(approval, ["Jordan"]).Should().BeEmpty("an id below the length floor never matches, so a name cannot trip the scan");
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
