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
/// this type, so a route flag such as <see cref="PressRoute.NeedsRevision"/> is honoured everywhere or nowhere.
/// </summary>
/// <remarks>
/// A route addressing a release by its public slugs probes <see cref="Published"/>; a <see cref="PressRoute.NeedsRevision"/>
/// route probes <see cref="Revised"/> (published, then revised once, so revision 1 exists); every other route probes
/// <see cref="Draft"/>. <see cref="AssertLiveAsync"/> is the positive control: each read that addresses a target answers its
/// allowed caller 2xx, so a later 404 can only be the door closing, never a missing target. F20 can lift this with the
/// registry.
/// </remarks>
/// <param name="World">The world the targets live in.</param>
/// <param name="Draft">A draft.</param>
/// <param name="Published">A published release.</param>
/// <param name="Revised">A published release revised once.</param>
internal sealed record PressProbeTargets(
    PressConformanceWorld World, ReleaseAuthorDto Draft, ReleaseAuthorDto Published, ReleaseAuthorDto Revised)
{
    /// <summary>The published release's newsroom slug.</summary>
    public string OutletSlug => PressIsolationConformanceTests.Slugs(Published).Outlet;

    /// <summary>The published release's content slug.</summary>
    public string ContentSlug => PressIsolationConformanceTests.Slugs(Published).Content;

    /// <summary>Every target's release id.</summary>
    public IReadOnlyList<string> Ids => [Draft.Id, Published.Id, Revised.Id];

    /// <summary>Creates one target of each kind as <paramref name="author"/> (the world's granted author).</summary>
    /// <param name="world">The world.</param>
    /// <param name="author">The granted author's client.</param>
    /// <param name="label">A headline prefix (the headlines are "{label} draft marker", "… wire marker", "… revised marker").</param>
    /// <returns>The targets.</returns>
    public static async Task<PressProbeTargets> CreateAsync(PressConformanceWorld world, HttpClient author, string label)
    {
        ArgumentNullException.ThrowIfNull(world);
        ArgumentNullException.ThrowIfNull(author);
        var draft = await world.CreateDraftAsync(author, world.Write(headline: $"{label} draft marker"));
        var published = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author, world.Write(headline: $"{label} wire marker")));
        var revised = await world.RevisedReleaseAsync(author, $"{label} revised marker");
        return new PressProbeTargets(world, draft, published, revised);
    }

    /// <summary>The caller a route is probed as: the one its audience ALLOWS in its own exercise.</summary>
    /// <param name="audience">The audience.</param>
    /// <returns>The caller.</returns>
    public static PressCaller CallerFor(PressRouteAudience audience) => audience switch
    {
        PressRouteAudience.Author => PressCaller.PioGranted,
        PressRouteAudience.PublicRead => PressCaller.Citizen,
        PressRouteAudience.Approver => PressCaller.PioGranted,
        _ => PressCaller.Controller,
    };

    /// <summary>
    /// THE target decision: which kind of release a route is probed against. <see cref="ReleaseFor"/> and
    /// <see cref="FreshFor"/> both map this, so a new route flag (e.g. story 06's pending approval) is one edit here plus
    /// one arm in each map.
    /// </summary>
    /// <param name="route">The route.</param>
    /// <returns>The kind.</returns>
    public static PressTargetKind KindFor(PressRoute route)
    {
        ArgumentNullException.ThrowIfNull(route);
        return route.IsBySlug ? PressTargetKind.BySlug : route.NeedsRevision ? PressTargetKind.Revised : PressTargetKind.Draft;
    }

    /// <summary>The release a route addresses (by id or by slug).</summary>
    /// <param name="route">The route.</param>
    /// <returns>The release.</returns>
    public ReleaseAuthorDto ReleaseFor(PressRoute route) => KindFor(route) switch
    {
        PressTargetKind.BySlug => Published,
        PressTargetKind.Revised => Revised,
        _ => Draft,
    };

    /// <summary>The probe for <paramref name="route"/> against these targets.</summary>
    /// <param name="route">The route.</param>
    /// <returns>The probe.</returns>
    public PressProbe For(PressRoute route)
    {
        var release = ReleaseFor(route);
        return route.IsBySlug
            ? new PressProbe(release.Id, release.Version, World.Org, OutletSlug, ContentSlug)
            : new PressProbe(release.Id, release.Version, World.Org);
    }

    /// <summary>The same probe for an id (or slug) that never existed — the 404 a refusal must be identical to.</summary>
    /// <param name="route">The route.</param>
    /// <param name="orgPersonaId">The org the probe names.</param>
    /// <returns>The probe.</returns>
    public PressProbe UnknownFor(PressRoute route, Guid orgPersonaId)
    {
        var known = For(route);
        return route.IsBySlug
            ? known with { ReleaseId = Guid.NewGuid().ToString(), OrgPersonaId = orgPersonaId, ContentSlug = "no-such-release" }
            : known with { ReleaseId = Guid.NewGuid().ToString(), OrgPersonaId = orgPersonaId };
    }

    /// <summary>
    /// A probe for a route that may MUTATE its target (the authorization matrix sends every caller): a fresh draft, or a
    /// fresh revised release for a <see cref="PressRoute.NeedsRevision"/> route, so one caller's DELETE or publish never
    /// changes what the next caller sees. A by-slug route reads <see cref="Published"/>, which no public read changes.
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

        using var author = await World.ClientAsync(PressCaller.PioGranted);
        var release = kind switch
        {
            PressTargetKind.Revised => await World.RevisedReleaseAsync(author),
            _ => await World.CreateDraftAsync(author),
        };
        return new PressProbe(release.Id, release.Version, World.Org);
    }

    /// <summary>
    /// The positive control: every participant-facing READ (GET) that addresses a target answers its allowed caller 2xx
    /// against these targets, so a 404 elsewhere is the door closing and not a missing target (Gate-3 CR-001, S-1).
    /// </summary>
    /// <remarks>
    /// When story 06's approver reads are uncommented they join this control: their targets must then be pending approval
    /// and their caller a routed approver, or this fails — by design.
    /// </remarks>
    /// <returns>A task.</returns>
    public async Task AssertLiveAsync()
    {
        var failures = new List<string>();
        // A read is a GET, or a verb-less Map() under the guard's ANY key (probed with GET by SendAsync).
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.IsParticipantFacing && r.Method is "GET" or "ANY" && (r.Target == PressRouteTarget.Release || r.IsBySlug)))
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

/// <summary>The kind of release a route is probed against (<see cref="PressProbeTargets.KindFor"/>).</summary>
internal enum PressTargetKind
{
    /// <summary>A draft (the default for an id-addressed route).</summary>
    Draft,

    /// <summary>The published release, by its public slugs.</summary>
    BySlug,

    /// <summary>A release published then revised once, so revision 1 exists.</summary>
    Revised,
}
