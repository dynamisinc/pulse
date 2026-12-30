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
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// The approver's PDF download (the review page links to the release's document): a release PENDING APPROVAL with a PDF
/// carries the document's signed URL in <c>GET /api/press/approvals/{releaseId}</c> for its routed approver, and nowhere
/// else. Every participant-facing read in <see cref="PressRouteRegistry"/>, sent as every other caller of this exercise
/// and as a PIO and a hostile approver of ANOTHER exercise, never names the document (its media id or its signed URL), and
/// the review itself is the bare 404 for every other participant (401/403 for a non-participant session). Over the real pipeline; the SQL twin is in
/// <see cref="PressConformanceSqlTests"/>.
/// </summary>
/// <remarks>
/// <b>What this adds.</b> <see cref="PressAuthorizationConformanceTests"/> already proves the review route's audience (the
/// bare 404 for every non-approver participant, 403 for staff) and <see cref="PressIsolationConformanceTests"/> its
/// exercise isolation, but against a pending target with no document. This puts a signed document URL on the line.
/// </remarks>
public sealed class PressApprovalDocumentConformanceTests
{
    private const string ReviewRoute = "GET /api/press/approvals/{releaseId:guid}";

    [Fact]
    public async Task APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElse()
    {
        using var host = new PressConformanceHost();
        await APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElseCore(host);
    }

    /// <summary>The body of <see cref="APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElse"/>.</summary>
    internal static async Task APendingReleasesPdf_IsSignedForItsRoutedApprover_AndNamedToNoOneElseCore(PressConformanceHost host)
    {
        var a = await PressConformanceWorld.SeedAsync(host);
        var b = await PressConformanceWorld.SeedAsync(host);
        using var author = await a.ClientAsync(PressCaller.PioGranted);
        await a.EnableApprovalAsync();

        var documentId = await PressConformanceWorld.UploadDocumentAsync(author);
        var draft = await a.CreateDraftAsync(
            author,
            a.Write(headline: "Pending release with a PDF") with { OrgPersonaId = a.ApprovalOrg.ToString(), DocumentMediaId = documentId });
        using var publish = await author.PostAsJsonAsync($"/api/press/releases/{draft.Id}/publish", new { confirmed = true, version = draft.Version });
        var publishBody = await publish.Content.ReadAsStringAsync();
        publish.StatusCode.Should().Be(HttpStatusCode.Accepted, "the approval org's release is held for approval: {0}", publishBody);
        string approvalId;
        string? permalink;
        int version;
        using (var held = JsonDocument.Parse(publishBody))
        {
            approvalId = held.RootElement.GetProperty("approvalId").GetString()!;
            var release = held.RootElement.GetProperty("release");
            release.GetProperty("state").GetString().Should().Be("pending_approval");
            permalink = release.GetProperty("permalink").GetString();
            version = release.GetProperty("version").GetInt32();
        }

        // Positive control: the routed approver's review carries the document with a signed URL.
        string signedUrl;
        using (var approver = await a.ClientAsync(PressCaller.Approver))
        using (var review = await approver.GetAsync(new Uri($"/api/press/approvals/{draft.Id}", UriKind.Relative)))
        {
            var body = await review.Content.ReadAsStringAsync();
            review.StatusCode.Should().Be(HttpStatusCode.OK, body);
            using var json = JsonDocument.Parse(body);
            var release = json.RootElement.GetProperty("release");
            release.GetProperty("payload").GetProperty("document").GetProperty("mediaId").GetString().Should().Be(documentId);
            var entry = release.GetProperty("media").EnumerateArray()
                .Where(m => m.GetProperty("kind").GetString() == "document" && m.GetProperty("id").GetString() == documentId)
                .Should().ContainSingle("the review's media carries the PDF the funnel derived from payload.document").Subject;
            signedUrl = entry.GetProperty("url").GetString()!;
            signedUrl.Should().NotBeNullOrWhiteSpace("the approver gets a URL to download it");
        }

        var (outletSlug, contentSlug) = await SlugsAsync(a, permalink);
        var probe = new PressProbe(draft.Id, version, a.ApprovalOrg, outletSlug, contentSlug, ApprovalId: approvalId);
        string[] markers = [documentId, signedUrl, PathOf(signedUrl)];
        var reads = PressRouteRegistry.Routes
            .Where(r => r.IsParticipantFacing && r.Method is "GET" or "ANY")
            .ToList();
        reads.Should().Contain(r => r.Key == ReviewRoute);

        var failures = new List<string>();
        foreach (var caller in Enum.GetValues<PressCaller>())
        {
            using var client = await a.ClientAsync(caller);
            foreach (var route in reads)
            {
                // The legitimate readers: the routed approver on the approver routes, the org's author on the author routes.
                if ((caller == PressCaller.Approver && route.Audience == PressRouteAudience.Approver)
                    || (caller == PressCaller.PioGranted && route.Audience == PressRouteAudience.Author))
                {
                    continue;
                }

                failures.AddRange(await ProbeAsync(client, route, probe, $"{caller}", markers, ParticipantWorld(caller)));
            }
        }

        // Another exercise: its PIO, and a HOSTILE approver whose enrollment names exercise A's approver persona (so A's
        // routing says yes and only the exercise scope stands in the way).
        using (var pioB = await b.ClientAsync(PressCaller.PioGranted))
        using (var hostileB = await b.ForeignApproverClientAsync(a.ApproverPersona))
        {
            foreach (var route in reads)
            {
                failures.AddRange(await ProbeAsync(pioB, route, probe, "exercise B's PIO", markers, participant: true));
                failures.AddRange(await ProbeAsync(hostileB, route, probe, "exercise B's hostile approver", markers, participant: true));
            }
        }

        failures.Should().BeEmpty("a pending release's PDF reaches its routed approver and its own org only");
    }

    /// <summary>
    /// A participant-world session (the review's session filter admits it, so its refusal is the bare 404); every other
    /// session is refused at that filter with the established 401/403 (as <see cref="PressAuthorizationConformanceTests"/>).
    /// </summary>
    private static bool ParticipantWorld(PressCaller caller) => caller is PressCaller.Citizen or PressCaller.Media
        or PressCaller.PioGranted or PressCaller.PioUngranted or PressCaller.OtherOrgPio or PressCaller.Approver;

    /// <summary>One read: never names the document; the review is the bare 404 (participant) or the 401/403 (others).</summary>
    private static async Task<IEnumerable<string>> ProbeAsync(
        HttpClient client, PressRoute route, PressProbe probe, string who, string[] markers, bool participant)
    {
        var failures = new List<string>();
        using var response = await SendAsync(client, route, probe);
        var body = await response.Content.ReadAsStringAsync();
        failures.AddRange(markers
            .Where(marker => body.Contains(marker, StringComparison.OrdinalIgnoreCase))
            .Select(marker => $"{route.Key} as {who}: names the pending release's document ('{Trim(marker)}')"));
        if (route.Key == ReviewRoute && participant
            && (response.StatusCode != HttpStatusCode.NotFound || body.Length != 0 || response.Content.Headers.ContentType is not null))
        {
            failures.Add($"{route.Key} as {who}: expected the bare 404, got {(int)response.StatusCode} '{Trim(body)}'");
        }

        if (route.Key == ReviewRoute && !participant
            && response.StatusCode is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden))
        {
            failures.Add($"{route.Key} as {who}: expected 401/403 at the participant session filter, got {(int)response.StatusCode}");
        }

        return failures;
    }

    /// <summary>The release's public slugs if it has a permalink yet, else its newsroom and an unknown slug.</summary>
    private static async Task<(string Outlet, string Content)> SlugsAsync(PressConformanceWorld world, string? permalink)
    {
        var parts = (permalink ?? string.Empty).Split('/', StringSplitOptions.RemoveEmptyEntries);
        return parts is ["press", var outlet, var content]
            ? (outlet, content)
            : (await world.NewsroomSlugAsync(world.ApprovalOrg), "unknown-release");
    }

    /// <summary>The URL without its query (the signature), so a re-signed URL to the same blob is caught too.</summary>
    private static string PathOf(string url)
    {
        var query = url.IndexOf('?', StringComparison.Ordinal);
        return query < 0 ? url : url[..query];
    }

    private static string Trim(string text) => text.Length <= 80 ? text : text[..80] + "…";
}
