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
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// Press-room story 15 (#751) AC "Authorization matrix": every route in <see cref="PressRouteRegistry"/> × every
/// <see cref="PressCaller"/> (citizen, media, PIO with and without the org grant, a PIO of another org, read-only,
/// controller, evaluator, planner, org admin, anonymous) over the REAL pipeline, each probe on a fresh release and a fresh
/// session, compared with the route's audience. Plus the participant levers that must not exist: no participant retracts,
/// corrects or silently rewrites a release (their own included), reads another org's drafts or reaches a staff release
/// route.
/// </summary>
/// <remarks>
/// <b>Not duplicated.</b> The role-gate columns of the MUTATING routes are <c>RoleMatrixTests.Matrix</c>'s (identity-auth-roles
/// /17, Docker). This suite adds what that matrix cannot see — the press GETs, the org grant (with/without/another org), a
/// real release so a refusal is the 404 an existing id gets, and the press-specific callers — and only READS the
/// matrix's rows for the staff release levers (it does not re-probe them by role).
/// </remarks>
public sealed class PressAuthorizationConformanceTests
{
    /// <summary>What a (route, caller) probe must answer.</summary>
    private enum Expect
    {
        /// <summary>The gate let it through: a 2xx, or the handler's own 400/409 (never 401/403/404/429/5xx).</summary>
        Allowed,

        /// <summary>401 (no session).</summary>
        Unauthorized,

        /// <summary>403 (a session that is not this route's audience, or no org grant).</summary>
        Forbidden,

        /// <summary>401 or 403 (an org-scope session: no exercise scope on a participant route).</summary>
        Refused,

        /// <summary>The bare 404 an unknown id gets (an existing release the caller may not see).</summary>
        NotFound,

        /// <summary>A real success (2xx): the allowed caller against a target prepared for the route (its <see cref="PressRoute.Needs"/>).</summary>
        Ok,
    }

    [Fact]
    public async Task EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllows()
    {
        using var host = new PressConformanceHost();
        await EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllowsCore(host);
    }

    /// <summary>The body of <see cref="EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllows"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task EveryRegisteredRoute_AnswersEveryCaller_AsItsAudienceAllowsCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var seeder = await world.ClientAsync(PressCaller.PioGranted);
        var targets = await PressProbeTargets.CreateAsync(world, seeder, "Authorization");
        await targets.AssertLiveAsync();

        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes)
        {
            foreach (var caller in Enum.GetValues<PressCaller>())
            {
                // A fresh target per probe (by a fresh author session, so no rate bucket fills): a DELETE or publish by
                // one caller never changes what the next caller sees.
                var probe = await targets.FreshFor(route);

                using var client = await world.ClientAsync(caller);
                using var response = await SendAsync(client, route, probe);
                var body = await response.Content.ReadAsStringAsync();
                var expected = ExpectFor(route, caller);
                if (expected == Expect.Allowed
                    && (route.Needs != PressRouteNeeds.None
                        || (route.Method == "GET" && route.Audience is PressRouteAudience.StaffAny or PressRouteAudience.StaffController)))
                {
                    // The target was prepared for this route (a revision, an open approval, the current settings version), or
                    // the route is a staff read of the exercise (S-2: the settings GET), so the allowed caller's answer must be
                    // a real success, not merely "not refused".
                    expected = Expect.Ok;
                }

                if (!Matches(expected, response, body))
                {
                    failures.Add($"{route.Key} as {caller}: expected {expected}, got {(int)response.StatusCode} '{Trim(body)}'");
                }

                if (route.Audience == PressRouteAudience.Approver && route.Target == PressRouteTarget.Listing && response.IsSuccessStatusCode)
                {
                    failures.AddRange(InboxFailures(route, caller, probe, body));
                }

                if (caller == PressCaller.OtherOrgPio && route.Audience == PressRouteAudience.Author && response.IsSuccessStatusCode)
                {
                    // An author route allowed for another org's PIO (their own orgs, their own list, their own upload) names
                    // nothing of this org. (The public reads show this org's PUBLISHED release to everyone, by design.)
                    foreach (var marker in new[] { probe.ReleaseId, world.Org.ToString(), world.OrgName }.Where(m => body.Contains(m, StringComparison.OrdinalIgnoreCase)))
                    {
                        failures.Add($"{route.Key} as {caller}: names the other org's '{marker}'");
                    }
                }
            }
        }

        failures.Should().BeEmpty("each press route answers only its intended callers");
    }

    [Fact]
    public async Task AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByName()
    {
        using var host = new PressConformanceHost();
        await AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByNameCore(host);
    }

    /// <summary>The body of <see cref="AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByName"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task AnotherOrgsPio_NeverSeesThisOrgsDrafts_EvenWhenAskingForTheOrgByNameCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var draft = await world.CreateDraftAsync(author, world.Write(headline: "Draft only the org may see"));
        var scheduled = await PressConformanceWorld.ScheduleAsync(author, await world.CreateDraftAsync(author, world.Write(headline: "Embargo only the org may see")));

        using var other = await world.ClientAsync(PressCaller.OtherOrgPio);
        foreach (var query in new[] { string.Empty, $"?org={world.Org}", "?state=draft", "?state=scheduled", $"?org={world.Org}&state=draft" })
        {
            using var list = await other.GetAsync(new Uri($"/api/press/releases{query}", UriKind.Relative));
            var body = await list.Content.ReadAsStringAsync();
            list.StatusCode.Should().BeOneOf([HttpStatusCode.OK, HttpStatusCode.BadRequest, HttpStatusCode.NotFound], query);
            AssertMentionsNone(body, $"another org's PIO listing {query} never sees this org's drafts", draft.Id, scheduled.Id, "only the org may see");
        }

        foreach (var id in new[] { draft.Id, scheduled.Id })
        {
            using var get = await other.GetAsync(new Uri($"/api/press/releases/{id}", UriKind.Relative));
            await AssertBare404Async(get, "another org's release is the bare 404, like an unknown id");
        }

        using var orgs = await other.GetAsync(new Uri("/api/press/orgs", UriKind.Relative));
        orgs.StatusCode.Should().Be(HttpStatusCode.OK);
        AssertMentionsNone(await orgs.Content.ReadAsStringAsync(), "a PIO may release only as their own org", world.Org.ToString(), world.OrgName);
    }

    [Fact]
    public async Task NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncluded()
    {
        using var host = new PressConformanceHost();
        await NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncludedCore(host);
    }

    /// <summary>The body of <see cref="NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncluded"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task NoParticipant_RetractsCorrectsOrSilentlyRewritesARelease_TheirOwnIncludedCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var published = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author));
        var before = await world.RawRowAsync(published.Id);

        // The press revise verb: only `update`; the staff revision kinds are a 400 for the release's own author.
        foreach (var kind in new[] { ChannelVocabulary.RevisionCorrection, ChannelVocabulary.RevisionSilentRewrite })
        {
            using var revise = await author.PostAsJsonAsync(
                $"/api/press/releases/{published.Id}/revise",
                new { kind, version = published.Version, fields = PressRouteRegistry.Write(new PressProbe(published.Id, published.Version, world.Org)) });
            revise.StatusCode.Should().Be(HttpStatusCode.BadRequest, "{0} is a staff lever (Q6)", kind);
            (await revise.Content.ReadAsStringAsync()).Should().Contain(ReleasePublishService.ReviseKindMessage);
        }

        // The staff F07 levers, against a REAL published release, for every participant-world caller — its author too.
        var failures = new List<string>();
        foreach (var caller in new[]
        {
            PressCaller.Anonymous, PressCaller.Citizen, PressCaller.Media, PressCaller.PioGranted, PressCaller.PioUngranted,
            PressCaller.OtherOrgPio, PressCaller.ReadOnly, PressCaller.Approver,
        })
        {
            using var client = await world.ClientAsync(caller);
            foreach (var (method, path, body) in StaffLevers(published.Id, published.Version))
            {
                using var request = new HttpRequestMessage(new HttpMethod(method), new Uri(path, UriKind.Relative))
                {
                    Content = body is null ? null : JsonContent.Create(body),
                };
                using var response = await client.SendAsync(request);
                if (response.StatusCode is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden))
                {
                    failures.Add($"{method} {path} as {caller}: {(int)response.StatusCode}");
                }
            }
        }

        failures.Should().BeEmpty("no participant-world session reaches a staff release route (401/403 before any handler)");
        var after = await world.RawRowAsync(published.Id);
        after.Status.Should().Be(ChannelVocabulary.StatusPublished, "nothing retracted it");
        after.RevisionCount.Should().Be(before.RevisionCount, "no correction or silent rewrite landed");
        after.Headline.Should().Be(before.Headline);
        after.Version.Should().Be(before.Version);
    }

    [Fact]
    public void TheStaffReleaseLevers_RefuseEveryParticipantWorldColumn_InTheRoleMatrix()
    {
        // Reads identity-auth-roles/17's rows (it owns the per-role probes of these routes) and pins the participant-world
        // columns press depends on: a participant, a PIO, a read-only viewer and an anonymous caller are refused.
        var columns = Enum.GetValues<MatrixRole>().ToList();
        string[] levers =
        [
            "PUT /api/content-items/{id:guid}", "DELETE /api/content-items/{id:guid}", "POST /api/content-items/{id:guid}/publish",
            "POST /api/content-items/{id:guid}/schedule", "POST /api/content-items/{id:guid}/unschedule",
            "POST /api/content-items/{id:guid}/retract", "POST /api/content-items/{id:guid}/restore",
            "POST /api/content-items/{id:guid}/revise", "POST /api/content-items/{id:guid}/feature",
        ];

        foreach (var lever in levers)
        {
            RoleMatrixTests.Matrix.Should().ContainKey(lever);
            var row = RoleMatrixTests.Matrix[lever];
            foreach (var role in new[] { MatrixRole.Participant, MatrixRole.Pio, MatrixRole.ReadOnly, MatrixRole.Anonymous })
            {
                row.Expect[columns.IndexOf(role)].Should().Be('R', "{0} must refuse {1}", lever, role);
            }
        }
    }

    private static IEnumerable<(string Method, string Path, object? Body)> StaffLevers(string id, int version)
    {
        // The staff READS are not in the mutating-route matrix, so they are probed here; the writes are the levers the
        // AC names (retract, correct / silent-rewrite revise) plus the edits and the restore.
        yield return ("GET", "/api/content-items?channel=press", null);
        yield return ("GET", $"/api/content-items/{id}", null);
        yield return ("GET", $"/api/content-items/{id}/preview", null);
        yield return ("POST", $"/api/content-items/{id}/retract", new { });
        yield return ("POST", $"/api/content-items/{id}/restore", new { });
        yield return ("POST", $"/api/content-items/{id}/revise", new { kind = ChannelVocabulary.RevisionCorrection, note = "x", version, fields = new { headline = "Corrected" } });
        yield return ("POST", $"/api/content-items/{id}/revise", new { kind = ChannelVocabulary.RevisionSilentRewrite, version, fields = new { headline = "Rewritten" } });
        yield return ("PUT", $"/api/content-items/{id}", new { headline = "Edited", version });
        yield return ("DELETE", $"/api/content-items/{id}", null);
    }

    /// <summary>
    /// W-1: what a 200 inbox must hold. The routed approver's inbox lists the probe's freshly held release; every other
    /// participant's is EMPTY with <c>isApprover</c> false (they qualify for no route), so a 200 alone proves nothing.
    /// </summary>
    private static IEnumerable<string> InboxFailures(PressRoute route, PressCaller caller, PressProbe probe, string body)
    {
        using var json = JsonDocument.Parse(body);
        var pending = json.RootElement.GetProperty("pending").EnumerateArray()
            .Select(p => p.GetProperty("releaseId").GetString()).ToList();
        var isApprover = json.RootElement.GetProperty("isApprover").GetBoolean();
        if (caller == PressCaller.Approver)
        {
            if (!pending.Contains(probe.ReleaseId) || !isApprover)
            {
                yield return $"{route.Key} as {caller}: the routed approver's inbox lacks the held release {probe.ReleaseId} (isApprover {isApprover}): '{Trim(body)}'";
            }
        }
        else if (pending.Count > 0 || isApprover)
        {
            yield return $"{route.Key} as {caller}: a participant no route names got {pending.Count} pending (isApprover {isApprover}): '{Trim(body)}'";
        }
    }

    private static Expect ExpectFor(PressRoute route, PressCaller caller)
    {
        if (caller == PressCaller.Anonymous)
        {
            return Expect.Unauthorized;
        }

        return route.Audience switch
        {
            PressRouteAudience.Author => caller switch
            {
                PressCaller.PioGranted => Expect.Allowed,
                PressCaller.OrgAdmin => Expect.Refused,
                PressCaller.ReadOnly or PressCaller.Controller or PressCaller.Evaluator or PressCaller.Planner => Expect.Forbidden,

                // A participant with no grant: an existing release is the bare 404 (indistinguishable from unknown), the
                // collection routes 403.
                PressCaller.Citizen or PressCaller.Media or PressCaller.PioUngranted or PressCaller.Approver =>
                    route.Target == PressRouteTarget.Release ? Expect.NotFound : Expect.Forbidden,

                // Another org's PIO: this org's release is the bare 404 and a create naming this org is the unknown-persona
                // 404; the orgs, the list and the upload are theirs (checked to name nothing of this org).
                PressCaller.OtherOrgPio => route.Target == PressRouteTarget.Release || (route.Method == "POST" && route.Target == PressRouteTarget.Collection)
                    ? Expect.NotFound
                    : Expect.Allowed,
                _ => throw new ArgumentOutOfRangeException(nameof(caller), caller, null),
            },

            // The wire, the release page and the link card are public to every session on the exercise (D4-008). An
            // org-scope session has no exercise scope: the channel gate's bare 404 answers the content routes
            // (OrgScopeRouteSweepTests' ChannelGatedRoutes); the ungated link-card route answers its unresolved scope 401.
            PressRouteAudience.PublicRead => caller != PressCaller.OrgAdmin
                ? Expect.Allowed
                : route.Target == PressRouteTarget.LinkCard ? Expect.Unauthorized : Expect.NotFound,

            // Story 06 (PressApprovalEndpoints): behind the PARTICIPANT session filter, so every non-participant session is
            // refused there; a participant who is not the routed approver gets an empty inbox and the bare 404 for any approval
            // (a not-routed id is indistinguishable from an unknown one) — the author included (no self-routing here).
            PressRouteAudience.Approver => caller switch
            {
                PressCaller.Approver => Expect.Ok,
                PressCaller.Citizen or PressCaller.Media or PressCaller.PioGranted or PressCaller.PioUngranted or PressCaller.OtherOrgPio =>
                    route.Target == PressRouteTarget.Listing ? Expect.Ok : Expect.NotFound,
                PressCaller.ReadOnly or PressCaller.Controller or PressCaller.Evaluator or PressCaller.Planner => Expect.Forbidden,
                PressCaller.OrgAdmin => Expect.Refused,
                _ => throw new ArgumentOutOfRangeException(nameof(caller), caller, null),
            },

            // Story 12 (PressEvaluatorRoleFilter): an evaluator or controller enrolled on the exercise. Any other authenticated
            // session on the exercise — a participant, a PIO, the approver, the read-only view, a planner — is exactly 403; the
            // org-scope session (no exercise scope) is exactly 401 (story 12: unresolved scope on org scope).
            PressRouteAudience.StaffEvaluator => caller switch
            {
                PressCaller.Evaluator or PressCaller.Controller => Expect.Ok,
                PressCaller.Citizen or PressCaller.Media or PressCaller.PioGranted or PressCaller.PioUngranted or PressCaller.OtherOrgPio
                    or PressCaller.Approver or PressCaller.ReadOnly or PressCaller.Planner => Expect.Forbidden,
                PressCaller.OrgAdmin => Expect.Unauthorized,
                _ => throw new ArgumentOutOfRangeException(nameof(caller), caller, null),
            },

            // Story 12 disclosure: any participant session (participant session filter + press gate, no org grant); staff and
            // the read-only view are exactly 403 at the session filter; the org-scope session (no exercise scope) exactly 401.
            PressRouteAudience.Participant => caller switch
            {
                PressCaller.Citizen or PressCaller.Media or PressCaller.PioGranted or PressCaller.PioUngranted
                    or PressCaller.OtherOrgPio or PressCaller.Approver => Expect.Ok,
                PressCaller.ReadOnly or PressCaller.Controller or PressCaller.Evaluator or PressCaller.Planner => Expect.Forbidden,
                PressCaller.OrgAdmin => Expect.Unauthorized,
                _ => throw new ArgumentOutOfRangeException(nameof(caller), caller, null),
            },

            PressRouteAudience.StaffController => caller == PressCaller.Controller ? Expect.Allowed : Expect.Refused,
            PressRouteAudience.StaffAny => caller is PressCaller.Controller or PressCaller.Evaluator or PressCaller.Planner
                ? Expect.Allowed
                : Expect.Refused,
            _ => throw new ArgumentOutOfRangeException(nameof(route), route.Audience, null),
        };
    }

    private static bool Matches(Expect expected, HttpResponseMessage response, string body) => expected switch
    {
        Expect.Allowed => (int)response.StatusCode is >= 200 and < 500
            && response.StatusCode is not (HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden or HttpStatusCode.NotFound
                or HttpStatusCode.TooManyRequests),
        Expect.Unauthorized => response.StatusCode == HttpStatusCode.Unauthorized,
        Expect.Forbidden => response.StatusCode == HttpStatusCode.Forbidden,
        Expect.Refused => response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden,
        Expect.NotFound => response.StatusCode == HttpStatusCode.NotFound && body.Length == 0,
        Expect.Ok => response.IsSuccessStatusCode,
        _ => false,
    };

    private static string Trim(string body) => body.Length <= 160 ? body : body[..160] + "…";
}
