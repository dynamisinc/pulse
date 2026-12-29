namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Tests.Features.Media;

/// <summary>
/// The reusable halves of the press conformance suites (story 15, #751), written channel-agnostic so F20's
/// <c>channelConformance()</c> kit can lift them: send a registry probe, assert the bare 404, and scan serialized JSON for
/// staff-only keys, wall-clock values and absolute URLs (XC-002).
/// </summary>
internal static class PressConformanceAssertions
{
    /// <summary>
    /// Keys no participant-world press response may carry at any depth (XC-002): provenance, staff placement and the
    /// row's wall clocks. Applies to the participant reads AND the author view.
    /// </summary>
    public static readonly IReadOnlySet<string> StaffKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "origin", "actingHumanId", "injectId", "featuredRank", "background", "exerciseId", "publishOptions", "lastError",
        "createdWallClock", "publishedWallClock", "updatedWallClock", "deletedWallClock", "wallClockTime", "emittedAt",
        "createdAt", "updatedAt", "deletedAt", "uploadedByHumanId", "blobName",

        // Gate-2 W2: the tenant and identity keys — no press DTO carries one (checked 12/23).
        "organizationId", "tenantId", "personId", "staffUserId", "enrollmentId", "principalId",
    };

    /// <summary>
    /// Keys no PARTICIPANT read of a release may carry (story 01 projection): the composer's internals and the approval
    /// internals. The author view may carry <c>payload.crossPost</c> and <c>payload.inputPath</c> (frozen PC-2: the author's
    /// own composer state), never <c>approval</c>.
    /// </summary>
    public static readonly IReadOnlySet<string> ParticipantOnlyForbiddenKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "crossPost", "approval", "inputPath", "boilerplate", "returnNote", "lastEditedBy", "version", "approvalRequired",
        "scheduledScenarioTime", "status", "revisionCount", "revisionLog", "externalSource", "externalRef",
    };

    /// <summary>Approval internals no author release object may carry (the return note is the one sanctioned field).</summary>
    public static readonly IReadOnlySet<string> ApprovalInternalKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "approval", "approver", "approverId", "approverHumanId", "approvedBy", "decidedBy", "routing", "approvalSettings",
    };

    /// <summary>
    /// The approval trail's provenance columns (story 06, <c>PressReleaseEvent</c>): no approver or author approval JSON may
    /// carry one — who requested by human id, the actor kind, the wall clocks, the routing, the content fingerprint and the
    /// stored snapshot / intent JSON. Only the staff audit carries the staff-world ones.
    /// </summary>
    public static readonly IReadOnlySet<string> ApprovalProvenanceKeys = new HashSet<string>(StringComparer.Ordinal)
    {
        "requestedByHumanId", "actorKind", "wallClock", "requestedWallClock", "routing", "fingerprint", "snapshotJson", "intentJson",
    };

    /// <summary>The <c>ContentMediaDto.kind</c> values whose signed <c>url</c>/<c>posterUrl</c> may be absolute.</summary>
    private static readonly IReadOnlySet<string> MediaKinds = new HashSet<string>(StringComparer.Ordinal) { "image", "video", "document" };

    /// <summary>Sends <paramref name="route"/> for <paramref name="probe"/> on <paramref name="client"/>.</summary>
    /// <param name="client">The caller's client.</param>
    /// <param name="route">The registered route.</param>
    /// <param name="probe">The release the probe addresses.</param>
    /// <returns>The response; the caller disposes it.</returns>
    public static async Task<HttpResponseMessage> SendAsync(HttpClient client, PressRoute route, PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(client);
        ArgumentNullException.ThrowIfNull(route);

        // Gate-3 S-3: a verb-less Map() is registered under the guard's ANY key; it is probed with GET.
        var method = route.Method == "ANY" ? HttpMethod.Get : new HttpMethod(route.Method);
        using var request = new HttpRequestMessage(method, new Uri(route.PathFor(probe), UriKind.Relative));
        if (route.Target == PressRouteTarget.Upload)
        {
            request.Content = MediaTestFiles.Form(MediaTestFiles.BenignPdf(), "statement.pdf", "application/pdf");
        }
        else if (route.Body is { } body)
        {
            request.Content = JsonContent.Create(body(probe));
        }

        return await client.SendAsync(request);
    }

    /// <summary>The XC-001 one-404: status 404 and an empty body, so nothing confirms the id (or the channel) exists.</summary>
    /// <param name="response">The response.</param>
    /// <param name="because">Why.</param>
    /// <returns>A task.</returns>
    public static async Task AssertBare404Async(HttpResponseMessage response, string because)
    {
        ArgumentNullException.ThrowIfNull(response);
        response.StatusCode.Should().Be(HttpStatusCode.NotFound, because);
        (await response.Content.ReadAsStringAsync()).Should().BeEmpty("the 404 is bare: " + because);
        response.Content.Headers.ContentType.Should().BeNull("a bare 404 carries no typed body: " + because);
    }

    /// <summary>Asserts <paramref name="body"/> names none of <paramref name="markers"/> (another exercise's ids and names).</summary>
    /// <param name="body">The response body.</param>
    /// <param name="because">Why.</param>
    /// <param name="markers">The markers.</param>
    public static void AssertMentionsNone(string body, string because, params string[] markers)
    {
        ArgumentNullException.ThrowIfNull(body);
        foreach (var marker in markers)
        {
            body.Should().NotContainEquivalentOf(marker, because);
        }
    }

    /// <summary>
    /// Scans serialized JSON and returns every XC-002 violation, as <c>"$.path: reason"</c> lines: a key in
    /// <paramref name="forbiddenKeys"/> at any depth (bar the <paramref name="allowedPathSuffixes"/>), a string value that is
    /// a wall-clock instant (within three days of the real clock; every scenario time in these suites is years away), and an
    /// absolute URL anywhere but a signed media <c>url</c>/<c>posterUrl</c> (a <c>ContentMediaDto</c> of kind image, video or document).
    /// </summary>
    /// <param name="json">The serialized response.</param>
    /// <param name="forbiddenKeys">The keys that must not appear.</param>
    /// <param name="allowedPathSuffixes">Path suffixes (e.g. <c>.payload.crossPost</c>) exempt from the key rule.</param>
    /// <returns>The violations (empty when clean).</returns>
    public static IReadOnlyList<string> Leaks(string json, IEnumerable<string> forbiddenKeys, params string[] allowedPathSuffixes)
    {
        ArgumentNullException.ThrowIfNull(json);
        var keys = new HashSet<string>(forbiddenKeys, StringComparer.Ordinal);
        var allowed = allowedPathSuffixes;
        var violations = new List<string>();
        if (string.IsNullOrWhiteSpace(json))
        {
            return violations;
        }

        using var document = JsonDocument.Parse(json);
        Walk(document.RootElement, "$", parentIsMedia: false, keys, allowed, violations);
        return violations;
    }

    /// <summary>
    /// The value-based half of the scan (W-2): every JSON string that CONTAINS one of <paramref name="humanIds"/> (an acting
    /// human id seeded or issued in the world), case-insensitively, as <c>"$.path: human id"</c> lines — whatever key
    /// carries it, embedded or whole. Ids shorter than <see cref="HumanIdFloor"/> are ignored, so a short id can never
    /// match ordinary prose (every id the world issues is a GUID-suffixed string, far above the floor).
    /// </summary>
    /// <param name="json">The serialized response.</param>
    /// <param name="humanIds">The world's acting-human ids.</param>
    /// <returns>The violations (empty when clean).</returns>
    public static IReadOnlyList<string> HumanIdLeaks(string json, IEnumerable<string> humanIds)
    {
        ArgumentNullException.ThrowIfNull(json);
        var ids = humanIds.Where(id => id.Length >= HumanIdFloor).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var violations = new List<string>();
        if (!string.IsNullOrWhiteSpace(json))
        {
            using var document = JsonDocument.Parse(json);
            WalkValues(document.RootElement, "$", ids, violations);
        }

        return violations;
    }

    /// <summary>
    /// Story 06: reads an approval inbox (<c>PressApprovalInboxDto</c>) structurally — its pending release ids and
    /// <c>isApprover</c> — or null when the body is not an inbox (a refusal, an error), so callers soft-collect a failure.
    /// </summary>
    /// <param name="body">The response body.</param>
    /// <returns>The inbox shape, or null.</returns>
    public static (IReadOnlyList<string> Pending, bool IsApprover)? ReadInbox(string body)
    {
        try
        {
            using var json = JsonDocument.Parse(body);
            var root = json.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("pending", out var pending) || pending.ValueKind != JsonValueKind.Array
                || !root.TryGetProperty("isApprover", out var isApprover) || isApprover.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
            {
                return null;
            }

            var ids = new List<string>();
            foreach (var item in pending.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object
                    || !item.TryGetProperty("releaseId", out var releaseId) || releaseId.ValueKind != JsonValueKind.String)
                {
                    return null;
                }

                ids.Add(releaseId.GetString()!);
            }

            return (ids, isApprover.GetBoolean());
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>The shortest id <see cref="HumanIdLeaks"/> matches as a substring.</summary>
    public const int HumanIdFloor = 16;

    private static void WalkValues(JsonElement element, string path, List<string> ids, List<string> violations)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    WalkValues(property.Value, $"{path}.{property.Name}", ids, violations);
                }

                break;
            case JsonValueKind.Array:
                var index = 0;
                foreach (var item in element.EnumerateArray())
                {
                    WalkValues(item, $"{path}[{index++}]", ids, violations);
                }

                break;
            case JsonValueKind.String:
                var value = element.GetString() ?? string.Empty;
                violations.AddRange(ids.Where(id => value.Contains(id, StringComparison.OrdinalIgnoreCase))
                    .Select(id => $"{path}: acting human id '{id}'"));
                break;
        }
    }

    private static void Walk(
        JsonElement element, string path, bool parentIsMedia, HashSet<string> keys, string[] allowed, List<string> violations)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                // A ContentMediaDto: a media kind and a url. Only these kinds' signed URLs are exempt (Gate-1 S-003), so an
                // object that merely has "kind" (a revision, a content item) never launders an absolute URL.
                var isMedia = element.TryGetProperty("kind", out var kind)
                    && kind.ValueKind == JsonValueKind.String
                    && MediaKinds.Contains(kind.GetString()!)
                    && element.TryGetProperty("url", out _);
                foreach (var property in element.EnumerateObject())
                {
                    var childPath = $"{path}.{property.Name}";
                    if (keys.Contains(property.Name) && !allowed.Any(suffix => childPath.EndsWith(suffix, StringComparison.Ordinal)))
                    {
                        violations.Add($"{childPath}: forbidden key");
                    }

                    var mediaUrl = isMedia && property.Name is "url" or "posterUrl";
                    Walk(property.Value, childPath, mediaUrl, keys, allowed, violations);
                }

                break;

            case JsonValueKind.Array:
                var index = 0;
                foreach (var item in element.EnumerateArray())
                {
                    Walk(item, $"{path}[{index++}]", parentIsMedia: false, keys, allowed, violations);
                }

                break;

            case JsonValueKind.String:
                var value = element.GetString() ?? string.Empty;
                if (IsWallClock(value))
                {
                    violations.Add($"{path}: wall-clock value '{value}'");
                }

                // A ProblemDetails "type" is the RFC 9110 section URI ASP.NET Core writes on every refusal, not content.
                var problemType = path == "$.type" && value.StartsWith("https://tools.ietf.org/html/rfc", StringComparison.Ordinal);
                if (!parentIsMedia && !problemType && IsAbsoluteUrl(value))
                {
                    violations.Add($"{path}: absolute URL '{value}'");
                }

                break;
        }
    }

    private static bool IsWallClock(string value) =>
        value.Length >= 10
        && char.IsDigit(value[0])
        && DateTimeOffset.TryParse(value, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var instant)
        && (instant - DateTimeOffset.UtcNow).Duration() < TimeSpan.FromDays(3);

    private static bool IsAbsoluteUrl(string value) =>
        value.StartsWith("//", StringComparison.Ordinal)
        || value.Contains("://", StringComparison.Ordinal)
        || value.Contains("href=\"http", StringComparison.OrdinalIgnoreCase)
        || value.Contains("src=\"http", StringComparison.OrdinalIgnoreCase);
}
