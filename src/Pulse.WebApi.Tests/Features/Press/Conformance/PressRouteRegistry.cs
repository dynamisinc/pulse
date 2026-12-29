namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Text.RegularExpressions;

/// <summary>Who a press route is for; each audience has one expectation row per caller in the conformance suites.</summary>
internal enum PressRouteAudience
{
    /// <summary>
    /// The participant author routes (stories 04/05): <c>PressParticipantSessionFilter</c> (participant session on the
    /// resolved exercise) → <c>RequireChannelEnabled("press")</c> → the handler's org-grant check.
    /// </summary>
    Author,

    /// <summary>The public participant press reads (F06 <c>/api/channels/press/content*</c>): any live session on the exercise.</summary>
    PublicRead,

    /// <summary>
    /// The approver routes (story 06): participant-world, behind the participant session filter and the press channel gate.
    /// The routed approver (<c>PressCaller.Approver</c>) is allowed; every other participant gets an empty inbox and the
    /// bare 404 for an approval; staff and read-only sessions are refused.
    /// </summary>
    Approver,

    /// <summary>Staff routes for the controller role only (story 06 <c>PUT /api/press/settings</c>).</summary>
    StaffController,

    /// <summary>Staff routes for any staff assigned to the exercise (story 06 settings read and staff audit).</summary>
    StaffAny,

    /// <summary>
    /// The evaluator read model (story 12): <c>PressEvaluatorRoleFilter</c> admits an evaluator or controller enrolled on the
    /// exercise; any other session — a participant, a PIO, the shared read-only view, a planner — is 403, no session 401.
    /// No channel gate (staff).
    /// </summary>
    StaffEvaluator,

    /// <summary>
    /// Any participant-world session (story 12 <c>GET /api/press/disclosure</c>): the participant session filter and the press
    /// channel gate, no org grant — a citizen reads it as the author does; staff and the shared read-only view are 403.
    /// </summary>
    Participant,
}

/// <summary>What a route's path addresses, which decides how the isolation suite probes it.</summary>
internal enum PressRouteTarget
{
    /// <summary>No id and no listing (the orgs list, settings, disclosure): probed for leaks of the other exercise's names.</summary>
    Collection,

    /// <summary>A listing: the other exercise's session must see none of this exercise's rows.</summary>
    Listing,

    /// <summary>One release by id (<c>{id:guid}</c> / <c>{releaseId:guid}</c>): cross-exercise ≡ unknown, the bare 404.</summary>
    Release,

    /// <summary>One release by its public slugs (<c>{outletSlug}/{contentSlug}</c>): cross-exercise ≡ unknown, the bare 404.</summary>
    Permalink,

    /// <summary>A multipart PDF upload (story 02's pipeline).</summary>
    Upload,

    /// <summary>
    /// The in-sim link card of a release, by its public path (<c>?path=/press/{outletSlug}/{contentSlug}</c>): probed like a
    /// <see cref="Permalink"/>.
    /// </summary>
    LinkCard,
}

/// <summary>
/// One registered press route. <see cref="Body"/> builds the probe body from the target release's current version (null
/// for a GET/DELETE): a body that is valid enough that an allowed caller passes validation, so the probe exercises the
/// gate and the lookup rather than a 400.
/// </summary>
/// <param name="Method">The HTTP method.</param>
/// <param name="Pattern">The route pattern exactly as mapped (<c>RoutePattern.RawText</c>).</param>
/// <param name="Audience">Who the route is for.</param>
/// <param name="Target">What the path addresses.</param>
/// <param name="Body">The probe body for a release version, or null for no body.</param>
/// <param name="Needs">
/// What state the route's target must be in for the allowed caller's answer to mean something
/// (<see cref="PressRouteNeeds"/>; <c>PressProbeTargets.KindFor</c> maps it). <see cref="PressRouteNeeds.Revision"/>: the route reads a release's revision <c>1</c> (<see cref="PathFor"/> fills <c>{number}</c> with 1), so its probes address
/// a published-then-revised release (on a fresh draft even the allowed caller's answer is the 404 and the probe would prove
/// nothing). That release comes from <c>PressConformanceWorld.RevisedReleaseAsync</c>, which must stay free of autosaves:
/// an autosave before publishing also takes a revision number, and revision 1 would no longer be the visible update.
/// <c>PressProbeTargets.AssertLiveAsync</c> enforces it (the revisions read must answer 200).
/// </param>
internal sealed record PressRoute(
    string Method,
    string Pattern,
    PressRouteAudience Audience,
    PressRouteTarget Target,
    Func<PressProbe, object?>? Body = null,
    PressRouteNeeds Needs = PressRouteNeeds.None)
{
    /// <summary>Whether the route reads a release's revision 1 (<see cref="PressRouteNeeds.Revision"/>).</summary>
    public bool NeedsRevision => Needs == PressRouteNeeds.Revision;

    /// <summary>The route key, <c>"METHOD /pattern"</c>, the same shape the RoleMatrix suite uses.</summary>
    public string Key => $"{Method} {Pattern}";

    /// <summary>Whether the route addresses one release by its public slugs (a permalink or its link card).</summary>
    public bool IsBySlug => Target is PressRouteTarget.Permalink or PressRouteTarget.LinkCard;

    /// <summary>Whether the route is participant-facing (the disabled-press 404 applies; staff pass the channel gate by design).</summary>
    public bool IsParticipantFacing =>
        Audience is PressRouteAudience.Author or PressRouteAudience.PublicRead or PressRouteAudience.Approver or PressRouteAudience.Participant;

    /// <summary>The concrete path for <paramref name="probe"/>.</summary>
    /// <remarks>
    /// <c>{number}</c> is always 1: a <see cref="NeedsRevision"/> route's target is revised exactly once with no autosave, so
    /// revision 1 is the visible update (see <see cref="NeedsRevision"/>; <c>PressProbeTargets.AssertLiveAsync</c> enforces it).
    /// </remarks>
    /// <param name="probe">The probe's target.</param>
    /// <returns>The path.</returns>
    public string PathFor(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        var path = Regex.Replace(Pattern, @"\{[A-Za-z]+:guid\}", probe.ReleaseId);
        path = Regex.Replace(path, @"\{number(:int)?\}", "1");
        path = path.Replace("{outletSlug}", probe.OutletSlug, StringComparison.Ordinal)
            .Replace("{contentSlug}", probe.ContentSlug, StringComparison.Ordinal);
        if (Target == PressRouteTarget.LinkCard)
        {
            return path + "?path=" + Uri.EscapeDataString($"/press/{probe.OutletSlug}/{probe.ContentSlug}");
        }

        return path + (Target == PressRouteTarget.Listing && probe.Query is { } query ? query : string.Empty);
    }
}

/// <summary>The release a probe addresses (its id, version, public slugs and the org it is filed under).</summary>
/// <param name="ReleaseId">The release id (a fresh GUID for an "unknown" probe).</param>
/// <param name="Version">The release's current version.</param>
/// <param name="OrgPersonaId">The org the release is written for.</param>
/// <param name="OutletSlug">The newsroom slug (permalink probes).</param>
/// <param name="ContentSlug">The content slug (permalink probes).</param>
/// <param name="Query">An optional query string appended to a listing (e.g. a hostile <c>?exerciseId=</c>).</param>
/// <param name="ApprovalId">The open approval of a release pending approval (story 06's approve / return bodies).</param>
/// <param name="Settings">The approval-settings write a <c>PUT /api/press/settings</c> probe sends (story 06).</param>
internal sealed record PressProbe(
    string ReleaseId, int Version, Guid OrgPersonaId, string OutletSlug = "unknown-newsroom", string ContentSlug = "unknown-release",
    string? Query = null, string? ApprovalId = null, object? Settings = null);

/// <summary>What a route's probe target must be for the allowed caller's answer to prove something.</summary>
internal enum PressRouteNeeds
{
    /// <summary>A draft (or, by slug, the published release).</summary>
    None,

    /// <summary>A release published then revised once, so revision 1 exists (story 11).</summary>
    Revision,

    /// <summary>A release PENDING APPROVAL, routed to <c>PressCaller.Approver</c> (story 06).</summary>
    PendingApproval,

    /// <summary>The exercise's current approval-settings version (a full-replace PUT at a stale version is a 409).</summary>
    SettingsVersion,
}

/// <summary>
/// Press-room story 15 (#751): THE press route registry the standing conformance suites iterate — isolation (XC-001/002),
/// the authorization matrix and the leak scan. <see cref="PressRouteRegistryGuardTests"/> enumerates every mapped
/// <c>/api/press/*</c> endpoint of the REAL host and fails when one is missing here (and when an entry here is no
/// longer mapped), so a new press route cannot ship outside the suites.
/// </summary>
/// <remarks>
/// <para>
/// <b>Adding a route is one line</b> in <see cref="Routes"/> (the guard test fails until you do). Every press route on
/// main is registered: stories 04, 05, 06 (#1001), 11 (#1004) and 12 (#1000), the press reads and the press link card.
/// </para>
/// <para>
/// <b>Shaped for F20.</b> F20's <c>channelConformance()</c> kit (channels-foundation/20, #716) is not built yet. This
/// registry, <see cref="PressConformanceHost"/> and <see cref="PressConformanceAssertions"/> carry no press-only
/// mechanics beyond the route list and the world seeder, so F20 can lift them to <c>Channels/Conformance/**</c> and press
/// keeps only this list plus its <c>PressConformanceWorld</c>.
/// </para>
/// </remarks>
internal static class PressRouteRegistry
{
    /// <summary>The prefixes the guard test enumerates: every mapped route under one of them must be registered.</summary>
    public static IReadOnlyList<string> Prefixes { get; } = ["/api/press/", "/api/channels/press/"];

    /// <summary>Every registered route.</summary>
    public static IReadOnlyList<PressRoute> Routes { get; } =
    [
        // ---- Story 04 (#740): the author routes. ----
        new("GET", "/api/press/orgs", PressRouteAudience.Author, PressRouteTarget.Collection),
        new("GET", "/api/press/releases", PressRouteAudience.Author, PressRouteTarget.Listing),
        new("POST", "/api/press/releases", PressRouteAudience.Author, PressRouteTarget.Collection, p => Write(p)),
        new("GET", "/api/press/releases/{id:guid}", PressRouteAudience.Author, PressRouteTarget.Release),
        new("PUT", "/api/press/releases/{id:guid}", PressRouteAudience.Author, PressRouteTarget.Release, p => Write(p)),
        new("DELETE", "/api/press/releases/{id:guid}", PressRouteAudience.Author, PressRouteTarget.Release),
        new("POST", "/api/press/documents", PressRouteAudience.Author, PressRouteTarget.Upload),

        // ---- Story 05 (#741): the publish verbs and the cross-post preview. ----
        new("POST", "/api/press/releases/{id:guid}/publish", PressRouteAudience.Author, PressRouteTarget.Release, p => Confirm(p)),
        new("POST", "/api/press/releases/{id:guid}/schedule", PressRouteAudience.Author, PressRouteTarget.Release, p => Schedule(p)),
        new("POST", "/api/press/releases/{id:guid}/unschedule", PressRouteAudience.Author, PressRouteTarget.Release, p => Confirm(p)),
        new("POST", "/api/press/releases/{id:guid}/revise", PressRouteAudience.Author, PressRouteTarget.Release, p => Revise(p)),
        new("POST", "/api/press/releases/{id:guid}/crosspost-preview", PressRouteAudience.Author, PressRouteTarget.Release, _ => new { }),

        // ---- Story 11 (#1004), merged 33debfe1: one earlier version of a release. ----
        new("GET", "/api/press/releases/{id:guid}/revisions/{number:int}", PressRouteAudience.Author, PressRouteTarget.Release, Needs: PressRouteNeeds.Revision),

        // ---- The press reads (F06, channels-foundation/06): the wire, a newsroom (?outlet=), the release page. ----
        new("GET", "/api/channels/press/content", PressRouteAudience.PublicRead, PressRouteTarget.Listing),
        new("GET", "/api/channels/press/content/{outletSlug}/{contentSlug}", PressRouteAudience.PublicRead, PressRouteTarget.Permalink),

        // ---- The in-sim link card (F06/F18, channel-agnostic route): registered for its press `path=` probe only. F06 owns the
        // route itself (its news/weather paths are F06's suites); the guard checks it stays mapped. ----
        new("GET", "/api/link-previews", PressRouteAudience.PublicRead, PressRouteTarget.LinkCard),

        // ---- Story 06 (#1001), merged 40e29819: approvals, the audits and the approval settings. Audiences and groups as mapped
        // in PressApprovalEndpoints: the inbox, detail, approve, return and the author audit sit behind the PARTICIPANT
        // session filter and the press channel gate (an approver is a participant-world human routed by role or persona);
        // the settings GET admits a controller, planner or evaluator, the PUT a controller only, and the staff audit any
        // assigned staff role (PressStaffFilter, no channel gate). Approver / audit targets are releases PENDING APPROVAL
        // and the approver caller is a routed approver (PressProbeTargets: PendingApproval, PressCaller.Approver). ----
        new("GET", "/api/press/approvals", PressRouteAudience.Approver, PressRouteTarget.Listing, Needs: PressRouteNeeds.PendingApproval),
        new("GET", "/api/press/approvals/{releaseId:guid}", PressRouteAudience.Approver, PressRouteTarget.Release, Needs: PressRouteNeeds.PendingApproval),
        new("POST", "/api/press/approvals/{releaseId:guid}/approve", PressRouteAudience.Approver, PressRouteTarget.Release, p => Approve(p), PressRouteNeeds.PendingApproval),
        new("POST", "/api/press/approvals/{releaseId:guid}/return", PressRouteAudience.Approver, PressRouteTarget.Release, p => Return(p), PressRouteNeeds.PendingApproval),
        new("GET", "/api/press/releases/{id:guid}/audit", PressRouteAudience.Author, PressRouteTarget.Release, Needs: PressRouteNeeds.PendingApproval),
        new("GET", "/api/press/settings", PressRouteAudience.StaffAny, PressRouteTarget.Collection),
        new("PUT", "/api/press/settings", PressRouteAudience.StaffController, PressRouteTarget.Collection, p => p.Settings, PressRouteNeeds.SettingsVersion),
        new("GET", "/api/press/staff/releases/{id:guid}/audit", PressRouteAudience.StaffAny, PressRouteTarget.Release, Needs: PressRouteNeeds.PendingApproval),

        // ---- Story 12 (#1000), merged 4fe25783: the evaluator read model and the capture disclosure. As mapped in
        // PressEvaluationEndpoints: the three evaluation reads sit behind PressEvaluatorRoleFilter (evaluator or controller
        // enrolled on the exercise; no channel gate); the disclosure behind the participant session filter and the press
        // channel gate (any participant session, no org grant). ----
        new("GET", "/api/press/evaluation/releases", PressRouteAudience.StaffEvaluator, PressRouteTarget.Listing),
        new("GET", "/api/press/evaluation/releases/{id:guid}", PressRouteAudience.StaffEvaluator, PressRouteTarget.Release),
        new("GET", "/api/press/evaluation/releases/{id:guid}/revisions/{number}", PressRouteAudience.StaffEvaluator, PressRouteTarget.Release, Needs: PressRouteNeeds.Revision),
        new("GET", "/api/press/disclosure", PressRouteAudience.Participant, PressRouteTarget.Collection),
    ];

    /// <summary>The composer write for <paramref name="probe"/>'s org at its version.</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Write(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new
        {
            orgPersonaId = probe.OrgPersonaId.ToString(),
            headline = "Probe headline",
            bodyHtml = "<p>Probe body.</p>",
            version = probe.Version,
        };
    }

    /// <summary>A confirmed verb at <paramref name="probe"/>'s version.</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Confirm(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new { confirmed = true, version = probe.Version };
    }

    /// <summary>A confirmed embargo at <paramref name="probe"/>'s version.</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Schedule(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new { confirmed = true, version = probe.Version, scenarioTime = PressConformanceWorld.FarFuture };
    }

    /// <summary>An update revision at <paramref name="probe"/>'s version.</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Revise(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new { kind = "update", version = probe.Version, fields = Write(probe) };
    }

    /// <summary>An approver's return with a note, naming the reviewed approval (story 06).</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Return(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new { note = "Please add the shelter addresses.", version = probe.Version, approvalId = probe.ApprovalId };
    }

    /// <summary>An approver's confirmed approve of the reviewed approval at the reviewed version (story 06).</summary>
    /// <param name="probe">The probe.</param>
    /// <returns>The body.</returns>
    public static object Approve(PressProbe probe)
    {
        ArgumentNullException.ThrowIfNull(probe);
        return new { confirmed = true, version = probe.Version, approvalId = probe.ApprovalId };
    }
}
