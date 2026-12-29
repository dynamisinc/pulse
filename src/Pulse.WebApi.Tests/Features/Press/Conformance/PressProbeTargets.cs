namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Threading.Tasks;
using FluentAssertions;
using Pulse.WebApi.Features.Press.Contracts;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// Press-room story 15 (#751), Gate-3 CR-001: the ONE place that picks what a registered route is probed against. Every
/// suite (isolation pass one, the grant-all pass, the press-disabled pass, the authorization matrix and the leak scan) asks
/// this type, so a route's <see cref="PressRoute.Needs"/> is honoured everywhere or nowhere.
/// </summary>
/// <remarks>
/// A route addressing a release by its public slugs probes <see cref="Published"/>; a
/// <see cref="PressRouteNeeds.Revision"/> route probes <see cref="Revised"/> (published, then revised once, so revision 1
/// exists); a <see cref="PressRouteNeeds.PendingApproval"/> route probes <see cref="Pending"/> (held for approval and routed
/// to <see cref="PressCaller.Approver"/>, with its <see cref="PendingApprovalId"/>); a
/// <see cref="PressRouteNeeds.SettingsVersion"/> route sends the world's canonical approval settings at the current
/// version; every other route probes <see cref="Draft"/>. <see cref="AssertLiveAsync"/> is the positive control: each read
/// that addresses a target answers its allowed caller 2xx, so a later 404 can only be the door closing, never a missing
/// target. F20 can lift this with the registry.
/// </remarks>
/// <param name="World">The world the targets live in.</param>
/// <param name="Draft">A draft.</param>
/// <param name="Published">A published release.</param>
/// <param name="Revised">A published release revised once.</param>
/// <param name="Pending">A release of the approval org, held for approval (story 06).</param>
/// <param name="PendingApprovalId">The open approval of <paramref name="Pending"/>.</param>
/// <param name="SettingsVersion">The approval-settings version after approval was turned on.</param>
internal sealed record PressProbeTargets(
    PressConformanceWorld World,
    ReleaseAuthorDto Draft,
    ReleaseAuthorDto Published,
    ReleaseAuthorDto Revised,
    ReleaseAuthorDto Pending,
    string PendingApprovalId,
    int SettingsVersion)
{
    /// <summary>The published release's newsroom slug.</summary>
    public string OutletSlug => PressIsolationConformanceTests.Slugs(Published).Outlet;

    /// <summary>The published release's content slug.</summary>
    public string ContentSlug => PressIsolationConformanceTests.Slugs(Published).Content;

    /// <summary>Every target's release id.</summary>
    public IReadOnlyList<string> Ids => [Draft.Id, Published.Id, Revised.Id, Pending.Id];

    /// <summary>
    /// Creates one target of each kind as <paramref name="author"/> (the world's granted author), turning approval on for the
    /// world's approval org (story 06) on the way.
    /// </summary>
    /// <param name="world">The world.</param>
    /// <param name="author">The granted author's client.</param>
    /// <param name="label">A headline prefix (the headlines are "{label} draft marker", "… wire marker", "… revised marker", "… pending marker").</param>
    /// <returns>The targets.</returns>
    public static async Task<PressProbeTargets> CreateAsync(PressConformanceWorld world, HttpClient author, string label)
    {
        ArgumentNullException.ThrowIfNull(world);
        ArgumentNullException.ThrowIfNull(author);
        var draft = await world.CreateDraftAsync(author, world.Write(headline: $"{label} draft marker"));
        var published = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(headline: $"{label} wire marker")));
        var revised = await world.RevisedReleaseAsync(author, $"{label} revised marker");
        var (pending, approvalId) = await world.PendingReleaseAsync(author, $"{label} pending marker");
        return new PressProbeTargets(world, draft, published, revised, pending, approvalId, await world.ApprovalSettingsVersionAsync());
    }

    /// <summary>The caller a route is probed as: the one its audience ALLOWS in its own exercise.</summary>
    /// <param name="audience">The audience.</param>
    /// <returns>The caller.</returns>
    public static PressCaller CallerFor(PressRouteAudience audience) => audience switch
    {
        PressRouteAudience.Author => PressCaller.PioGranted,
        PressRouteAudience.PublicRead => PressCaller.Citizen,
        PressRouteAudience.Approver => PressCaller.Approver,
        PressRouteAudience.Participant => PressCaller.Citizen,
        PressRouteAudience.StaffEvaluator => PressCaller.Evaluator,
        _ => PressCaller.Controller,
    };

    /// <summary>
    /// THE target decision: which kind of target a route is probed against. <see cref="ReleaseFor"/>, <see cref="For"/> and
    /// <see cref="FreshFor"/> all map this, so a new route need is one edit here plus one arm in each map.
    /// </summary>
    /// <param name="route">The route.</param>
    /// <returns>The kind.</returns>
    public static PressTargetKind KindFor(PressRoute route)
    {
        ArgumentNullException.ThrowIfNull(route);
        if (route.IsBySlug)
        {
            return PressTargetKind.BySlug;
        }

        return route.Needs switch
        {
            PressRouteNeeds.Revision => PressTargetKind.Revised,
            PressRouteNeeds.PendingApproval => PressTargetKind.PendingApproval,
            PressRouteNeeds.SettingsVersion => PressTargetKind.Settings,
            _ => PressTargetKind.Draft,
        };
    }

    /// <summary>The release a route addresses (by id or by slug); a settings route addresses none and gets the draft's id.</summary>
    /// <param name="route">The route.</param>
    /// <returns>The release.</returns>
    public ReleaseAuthorDto ReleaseFor(PressRoute route) => KindFor(route) switch
    {
        PressTargetKind.BySlug => Published,
        PressTargetKind.Revised => Revised,
        PressTargetKind.PendingApproval => Pending,
        _ => Draft,
    };

    /// <summary>The probe for <paramref name="route"/> against these targets.</summary>
    /// <param name="route">The route.</param>
    /// <returns>The probe.</returns>
    public PressProbe For(PressRoute route)
    {
        var release = ReleaseFor(route);
        var probe = new PressProbe(release.Id, release.Version, World.Org, Settings: World.ApprovalSettings(SettingsVersion));
        return KindFor(route) switch
        {
            PressTargetKind.BySlug => probe with { OutletSlug = OutletSlug, ContentSlug = ContentSlug },
            PressTargetKind.PendingApproval => probe with { ApprovalId = PendingApprovalId },
            _ => probe,
        };
    }

    /// <summary>
    /// The same probe for an id (or slug) that never existed — the 404 a refusal must be identical to. An approval probe's
    /// <c>approvalId</c> is unknown too, so the body names nothing that exists.
    /// </summary>
    /// <param name="route">The route.</param>
    /// <param name="orgPersonaId">The org the probe names.</param>
    /// <returns>The probe.</returns>
    public PressProbe UnknownFor(PressRoute route, Guid orgPersonaId)
    {
        var known = For(route);
        return route.IsBySlug
            ? known with { ReleaseId = Guid.NewGuid().ToString(), OrgPersonaId = orgPersonaId, ContentSlug = "no-such-release" }
            : known with
            {
                ReleaseId = Guid.NewGuid().ToString(),
                OrgPersonaId = orgPersonaId,
                ApprovalId = known.ApprovalId is null ? null : Guid.NewGuid().ToString(),
            };
    }

    /// <summary>
    /// A probe for a route that may MUTATE its target (the authorization matrix sends every caller): a fresh draft, a fresh
    /// revised release, a fresh release held for approval, or the settings at their CURRENT version (a controller's PUT in
    /// the previous probe moved it), so one caller's DELETE, publish, approve or save never changes what the next caller
    /// sees. A by-slug route reads <see cref="Published"/>, which no public read changes.
    /// </summary>
    /// <param name="route">The route.</param>
    /// <returns>The probe.</returns>
    public async Task<PressProbe> FreshFor(PressRoute route)
    {
        var kind = KindFor(route);
        if (kind == PressTargetKind.BySlug)
        {
            return For(route);
        }

        if (kind == PressTargetKind.Settings)
        {
            return For(route) with { Settings = World.ApprovalSettings(await World.ApprovalSettingsVersionAsync()) };
        }

        using var author = await World.ClientAsync(PressCaller.PioGranted);
        if (kind == PressTargetKind.PendingApproval)
        {
            var (pending, approvalId) = await World.PendingReleaseAsync(author);
            return new PressProbe(pending.Id, pending.Version, World.Org, ApprovalId: approvalId);
        }

        var release = kind switch
        {
            PressTargetKind.Revised => await World.RevisedReleaseAsync(author),
            _ => await World.CreateDraftAsync(author),
        };
        return new PressProbe(release.Id, release.Version, World.Org);
    }

    /// <summary>
    /// The positive control: every READ (a GET, or an ANY-key route probed with GET) that addresses a target answers its
    /// allowed caller 2xx against these targets, so a 404 elsewhere is the door closing and not a missing target (Gate-3
    /// CR-001, S-1). Story 06's approver reads are in it: their target is pending approval and their caller is the routed
    /// approver, so this proves the approval routing is really in place.
    /// </summary>
    /// <returns>A task.</returns>
    public async Task AssertLiveAsync()
    {
        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Method is "GET" or "ANY" && (r.Target == PressRouteTarget.Release || r.IsBySlug)))
        {
            using var caller = await World.ClientAsync(CallerFor(route.Audience));
            using var response = await SendAsync(caller, route, For(route));
            if (!response.IsSuccessStatusCode)
            {
                failures.Add($"{route.Key} as {CallerFor(route.Audience)}: {(int)response.StatusCode} '{await response.Content.ReadAsStringAsync()}'");
            }
        }

        failures.Should().BeEmpty("the positive control: each read's own target answers its allowed caller, so a later 404 proves the door");
    }
}

/// <summary>The kind of target a route is probed against (<see cref="PressProbeTargets.KindFor"/>).</summary>
internal enum PressTargetKind
{
    /// <summary>A draft (the default for an id-addressed route).</summary>
    Draft,

    /// <summary>The published release, by its public slugs.</summary>
    BySlug,

    /// <summary>A release published then revised once, so revision 1 exists.</summary>
    Revised,

    /// <summary>A release held for approval and routed to the approver (story 06).</summary>
    PendingApproval,

    /// <summary>The approval settings at their current version (story 06).</summary>
    Settings,
}
