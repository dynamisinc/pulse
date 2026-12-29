namespace Pulse.WebApi.Tests.Features.Press.Conformance;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// Press-room story 15 (#751) AC "Standing isolation suite (XC-001/002)", over every route in
/// <see cref="PressRouteRegistry"/> against the REAL pipeline (<see cref="PressConformanceHost"/>) with a second exercise
/// on the same host: another exercise's id or slug is the same bare 404 as an unknown one and its listings name nothing
/// of this exercise; no route takes an exercise id from the URL, query or body (the stamp is the session's); a
/// press-disabled exercise answers every participant route with the same bare 404 as an unknown id. The target rows are
/// shown to exist and to be untouched afterwards.
/// </summary>
/// <remarks>
/// On the author routes the org grant also answers 404 for another exercise's release (B's PIO holds no grant for A's
/// org), so the first pass alone cannot prove the EXERCISE SCOPE closed the door. Its second pass
/// (<c>AuthorRoutesWithEveryOrgGranted…</c>, Gate-1 CR-001) re-probes every author release route on a host whose org
/// resolver grants everything, where only the scope can refuse.
/// </remarks>
public sealed class PressIsolationConformanceTests
{
    [Fact]
    public async Task EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExercise()
    {
        using var host = new PressConformanceHost();
        await EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExerciseCore(host);
    }

    /// <summary>The body of <see cref="EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExercise"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task EveryRegisteredRoute_FromAnotherExercise_IsTheBare404ForIds_AndNamesNothingOfThisExerciseCore(PressConformanceHost host)
    {
        // Gate-2 W5: the SAME human is exercise A's author and exercise B's PIO, so every human-keyed lookup (the org grant,
        // the author list, the uploader's media) would find exercise A's rows unless its own exercise filter holds.
        var a = await PressConformanceWorld.SeedAsync(host);
        var b = await PressConformanceWorld.SeedAsync(host, authorHumanId: a.AuthorHumanId);

        using var authorA = await a.ClientAsync(PressCaller.PioGranted);
        var documentA = await PressConformanceWorld.UploadDocumentAsync(authorA);
        var imageA = await PressConformanceWorld.UploadImageAsync(authorA);
        var targets = await PressProbeTargets.CreateAsync(a, authorA, "Exercise A");
        var (draft, published) = (targets.Draft, targets.Published);
        var outletSlug = targets.OutletSlug;

        // S-4 (XC-010): a SOFT-DELETED release of A. The evaluator read model reads deleted releases too
        // (IncludingSoftDeleted, which re-applies the exercise predicate), so A's evaluator reads it — the positive control —
        // and B's evaluator must get the bare 404 for it below.
        var deletedA = await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A deleted marker"));
        using (var delete = await authorA.DeleteAsync(new Uri($"/api/press/releases/{deletedA.Id}", UriKind.Relative)))
        {
            delete.IsSuccessStatusCode.Should().BeTrue("A's author deletes A's draft: {0}", await delete.Content.ReadAsStringAsync());
        }

        (await a.RawRowAsync(deletedA.Id)).DeletedAt.Should().NotBeNull("the delete is a soft delete");
        using (var evaluatorA = await a.ClientAsync(PressCaller.Evaluator))
        {
            using var deletedRead = await evaluatorA.GetAsync(new Uri($"/api/press/evaluation/releases/{deletedA.Id}", UriKind.Relative));
            deletedRead.StatusCode.Should().Be(HttpStatusCode.OK, "A's evaluator reads A's soft-deleted release (the positive control)");
        }

        string[] markers =
        [
            a.ExerciseId.ToString(), .. targets.Ids, deletedA.Id, a.OrgName, a.Org.ToString(), a.ApprovalOrgName, a.ApprovalOrg.ToString(),
            targets.PendingApprovalId, "Exercise A", documentA, imageA,
        ];

        // Gate-3 S-1: the positive control — in exercise A each read's own target answers its allowed caller.
        await targets.AssertLiveAsync();

        // Story 12: exercise A configures its capture disclosure (it carries "Exercise A", a marker), and A's own participant
        // reads it, so B's disclosure naming none of it below is the scope, not an unconfigured default.
        await a.ConfigureDisclosureAsync($"Exercise A records drafting for evaluation {a.ExerciseId}");
        using (var citizenA = await a.ClientAsync(PressCaller.Citizen))
        {
            using var disclosureA = await citizenA.GetAsync(new Uri("/api/press/disclosure", UriKind.Relative));
            disclosureA.StatusCode.Should().Be(HttpStatusCode.OK);
            (await disclosureA.Content.ReadAsStringAsync()).Should().Contain("Exercise A records drafting", "A's participant reads A's configured disclosure");
        }

        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes)
        {
            using var callerB = await b.ClientAsync(CallerFor(route.Audience));
            var target = targets.For(route);
            using var cross = await SendAsync(callerB, route, target);
            var crossBody = await cross.Content.ReadAsStringAsync();

            if (route.Target == PressRouteTarget.Release || route.IsBySlug)
            {
                using var unknown = await SendAsync(callerB, route, targets.UnknownFor(route, b.Org));
                var unknownBody = await unknown.Content.ReadAsStringAsync();

                if (cross.StatusCode != HttpStatusCode.NotFound || crossBody.Length != 0)
                {
                    failures.Add($"{route.Key}: exercise A's id from exercise B answered {(int)cross.StatusCode} '{Trim(crossBody)}', not the bare 404");
                }

                if (cross.StatusCode != unknown.StatusCode || crossBody != unknownBody)
                {
                    failures.Add($"{route.Key}: exercise A's id ({(int)cross.StatusCode}) is distinguishable from an unknown id ({(int)unknown.StatusCode})");
                }
            }
            else
            {
                // A listing or collection from B answers B's own world: whatever the status, nothing of A.
                foreach (var marker in markers.Where(m => crossBody.Contains(m, StringComparison.OrdinalIgnoreCase)))
                {
                    failures.Add($"{route.Key}: exercise B's response names exercise A's '{marker}'");
                }

                if (route.Target == PressRouteTarget.Listing && !cross.IsSuccessStatusCode)
                {
                    failures.Add($"{route.Key}: exercise B's own caller was refused ({(int)cross.StatusCode}) — the probe proves nothing");
                }

                // S-3: a collection probe proves nothing if B's own caller was refused at the door (a 400/404 on a hostile
                // write is an answer; a 401/403 is not), and a collection READ must be a real 2xx (the disclosure, the orgs,
                // the settings).
                if (route.Target == PressRouteTarget.Collection
                    && (cross.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden
                        || (route.Method is "GET" or "ANY" && !cross.IsSuccessStatusCode)))
                {
                    failures.Add($"{route.Key}: exercise B's own caller got {(int)cross.StatusCode} — the probe proves nothing");
                }

                // Gate-2 W5: a listing filtered to exercise A's newsroom (?outlet={A's slug}) answers exactly as an unknown
                // newsroom does, and names nothing of A.
                if (route.Target == PressRouteTarget.Listing)
                {
                    using var byOutlet = await SendAsync(callerB, route, target with { Query = $"?outlet={outletSlug}" });
                    var byOutletBody = await byOutlet.Content.ReadAsStringAsync();
                    using var byUnknown = await SendAsync(callerB, route, target with { Query = "?outlet=no-such-newsroom" });
                    var byUnknownBody = await byUnknown.Content.ReadAsStringAsync();
                    if (byOutlet.StatusCode != byUnknown.StatusCode || byOutletBody != byUnknownBody)
                    {
                        failures.Add($"{route.Key}?outlet={{A's newsroom}}: answered {(int)byOutlet.StatusCode} '{Trim(byOutletBody)}', unlike an unknown newsroom ({(int)byUnknown.StatusCode} '{Trim(byUnknownBody)}')");
                    }

                    foreach (var marker in markers.Where(m => byOutletBody.Contains(m, StringComparison.OrdinalIgnoreCase)))
                    {
                        failures.Add($"{route.Key}?outlet={{A's newsroom}}: names exercise A's '{marker}'");
                    }
                }
            }
        }

        // S-4: exercise A's SOFT-DELETED release, by id, through the evaluator detail from B: the bare 404, identical to an
        // unknown id (the IncludingSoftDeleted path keeps the exercise predicate).
        using (var evaluatorB = await b.ClientAsync(PressCaller.Evaluator))
        {
            // The detail route only: the revisions read of a deleted draft with no revision is a 404 whatever the scope (its
            // cross-exercise reach is pass one's, against A's revised release).
            foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.StaffEvaluator && r.Target == PressRouteTarget.Release && !r.NeedsRevision))
            {
                using var cross = await SendAsync(evaluatorB, route, new PressProbe(deletedA.Id, deletedA.Version, b.Org));
                var crossBody = await cross.Content.ReadAsStringAsync();
                using var unknown = await SendAsync(evaluatorB, route, new PressProbe(Guid.NewGuid().ToString(), deletedA.Version, b.Org));
                var unknownBody = await unknown.Content.ReadAsStringAsync();
                if (cross.StatusCode != HttpStatusCode.NotFound || crossBody.Length != 0
                    || cross.StatusCode != unknown.StatusCode || crossBody != unknownBody)
                {
                    failures.Add($"{route.Key}: exercise A's soft-deleted release from B's evaluator answered {(int)cross.StatusCode} '{Trim(crossBody)}', not the unknown-id bare 404");
                }
            }
        }

        // Story 06: exercise B's controller cannot point B's approval settings at exercise A's personas — neither A's org as an
        // override nor A's approver as the route. The persona lookup is exercise-filtered, so each is the 400 an unknown
        // persona gets, echoing nothing of A, and B's settings still name nothing of A.
        using (var controllerB = await b.ClientAsync(PressCaller.Controller))
        {
            var versionB = await b.ApprovalSettingsVersionAsync();
            var attempts = new (string What, object Body, string Message)[]
            {
                ("A's org as an override", new
                {
                    enabled = false, version = versionB,
                    orgs = new[] { new { orgPersonaId = a.ApprovalOrg.ToString(), required = true, approver = new { role = "participant" } } },
                }, PressApprovalSettingsService.OrgMessage),
                ("A's approver as B's route", new
                {
                    enabled = false, version = versionB,
                    orgs = new[] { new { orgPersonaId = b.Org.ToString(), required = true, approver = new { personaId = a.ApproverPersona.ToString() } } },
                }, PressApprovalSettingsService.RouteMessage),
            };
            foreach (var (what, body, message) in attempts)
            {
                using var put = await controllerB.PutAsJsonAsync("/api/press/settings", body);
                var putBody = await put.Content.ReadAsStringAsync();
                if (put.StatusCode != HttpStatusCode.BadRequest || !putBody.Contains(message, StringComparison.Ordinal))
                {
                    failures.Add($"PUT /api/press/settings naming {what}: answered {(int)put.StatusCode} '{Trim(putBody)}', not the unknown-persona 400");
                }

                failures.AddRange(markers.Concat([a.ApproverPersona.ToString()]).Where(m => putBody.Contains(m, StringComparison.OrdinalIgnoreCase))
                    .Select(m => $"PUT /api/press/settings naming {what}: echoes exercise A's '{m}'"));
            }

            using var settingsB = await controllerB.GetAsync(new Uri("/api/press/settings", UriKind.Relative));
            var settingsBody = await settingsB.Content.ReadAsStringAsync();
            failures.AddRange(markers.Concat([a.ApproverPersona.ToString()]).Where(m => settingsBody.Contains(m, StringComparison.OrdinalIgnoreCase))
                .Select(m => $"GET /api/press/settings in B after the cross-exercise PUTs: names exercise A's '{m}'"));
        }

        // Gate-2 W5: the same human, in exercise B, attaching exercise A's uploads (their OWN uploads, in the other world)
        // gets the bare 404 an unknown media id gets — the uploader lookup's exercise filter, not the uploader check, refuses.
        using (var sameHumanB = await b.ClientAsync(PressCaller.PioGranted))
        {
            var attempts = new (string What, Func<string, ReleaseWriteRequest> Write)[]
            {
                ("documentMediaId", id => b.Write(headline: "Exercise B borrowing a document") with { DocumentMediaId = id }),
                ("images[].mediaId", id => b.Write(headline: "Exercise B borrowing an image") with { Images = [new ReleaseImageWriteDto { MediaId = id, Alt = "Borrowed" }] }),
            };
            foreach (var ((what, write), crossId) in attempts.Zip([documentA, imageA]))
            {
                using var cross = await sameHumanB.PostAsJsonAsync("/api/press/releases", write(crossId));
                var crossBody = await cross.Content.ReadAsStringAsync();
                using var unknown = await sameHumanB.PostAsJsonAsync("/api/press/releases", write(Guid.NewGuid().ToString()));
                var unknownBody = await unknown.Content.ReadAsStringAsync();
                if (cross.StatusCode != HttpStatusCode.NotFound || crossBody.Length != 0 || cross.StatusCode != unknown.StatusCode || crossBody != unknownBody)
                {
                    failures.Add($"POST /api/press/releases with exercise A's {what}: answered {(int)cross.StatusCode} '{Trim(crossBody)}' (an unknown id: {(int)unknown.StatusCode}), not the same bare 404");
                }
            }
        }

        // Gate-2 W5: the org-grant lookup itself. Through HTTP a leaked grant is masked downstream (the org list joins
        // exercise-scoped outlets and personas, and every release read re-filters), so the seam is asserted directly: in
        // exercise B the same human holds exercise B's grant only.
        using (var scope = host.Services.CreateScope())
        {
            ((Pulse.WebApi.Data.ExerciseContext)scope.ServiceProvider.GetRequiredService<Pulse.WebApi.Data.IExerciseContext>()).CurrentExerciseId = b.ExerciseId;
            var resolver = scope.ServiceProvider.GetRequiredService<IReleaseOrgResolver>().Should().BeOfType<ReleaseOrgResolver>().Subject;
            var grants = await resolver.GrantedPersonaIdsAsync(a.AuthorHumanId);
            if (!grants.SequenceEqual([b.Org]))
            {
                failures.Add($"ReleaseOrgResolver.GrantedPersonaIdsAsync in exercise B: [{string.Join(", ", grants)}], not exercise B's org alone (exercise A's org is {a.Org})");
            }

            if (await resolver.CanReleaseAsync(a.AuthorHumanId, a.Org))
            {
                failures.Add("ReleaseOrgResolver.CanReleaseAsync in exercise B: true for exercise A's org");
            }
        }

        failures.Should().BeEmpty("XC-001: every press route treats another exercise's rows as nonexistent");

        // The zero was the filter closing the door: A's rows exist, unchanged, and nothing landed in A.
        var draftRow = await a.RawRowAsync(draft.Id);
        draftRow.Status.Should().Be(ChannelVocabulary.StatusDraft);
        draftRow.Version.Should().Be(draft.Version, "no cross-exercise write touched exercise A's draft");
        draftRow.DeletedAt.Should().BeNull("the cross-exercise DELETE was the bare 404");
        draftRow.Headline.Should().Be("Exercise A draft marker");
        using (var approverA = await a.ClientAsync(PressCaller.Approver))
        {
            // Story 06: exercise B's approve and return of exercise A's approval were the bare 404; it is still open in A.
            using var inbox = await approverA.GetAsync(new Uri("/api/press/approvals", UriKind.Relative));
            inbox.StatusCode.Should().Be(HttpStatusCode.OK);
            (await inbox.Content.ReadAsStringAsync()).Should().Contain(targets.Pending.Id, "exercise A's approval is still pending in A");
        }

        (await a.RawRowAsync(published.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
        await using var raw = host.Db();
        (await raw.ContentItems.IgnoreQueryFilters().CountAsync(i => i.ExerciseId == a.ExerciseId))
            .Should().Be(5, "exercise B's create naming exercise A's org persona wrote nothing anywhere in A (A's four targets and its deleted draft only)");
        (await raw.MediaAssets.IgnoreQueryFilters().CountAsync(m => m.ExerciseId == a.ExerciseId))
            .Should().Be(2, "only exercise A's own two uploads are in A; exercise B's upload was stamped with B's scope");
        (await raw.ContentItemMedia.IgnoreQueryFilters().CountAsync(m => m.MediaAssetId == Guid.Parse(imageA)))
            .Should().Be(0, "exercise B attached nothing of exercise A's");

        await AuthorRoutesWithEveryOrgGranted_AnotherExercisesReleaseIsStillTheBare404Async(host);
    }

    /// <summary>
    /// Gate-1 CR-001: the pass above cannot tell the exercise scope from the org grant on the author routes — exercise B's
    /// PIO holds no grant for exercise A's org, so <c>CanReleaseAsync</c> alone already answers 404. This pass runs on a
    /// sibling host (same provider) whose <see cref="IReleaseOrgResolver"/> grants EVERY org and even LISTS exercise A's org
    /// to exercise B's PIO, so the only thing left between B's PIO and A's rows is the exercise scope (the global query
    /// filter and the services' own exercise check). Every participant-facing route addressing a release must still be the bare
    /// 404, byte-identical to an unknown id, and B's author list must name nothing of A (Gate-2 W5). Story 06's approver
    /// routes (Gate-2 S3) are probed as a HOSTILE approver of B whose enrollment names A's approver persona
    /// (<see cref="PressConformanceWorld.ForeignApproverClientAsync"/>), so A's approval routing qualifies it and again only
    /// the exercise scope refuses.
    /// </summary>
    private static async Task AuthorRoutesWithEveryOrgGranted_AnotherExercisesReleaseIsStillTheBare404Async(PressConformanceHost host)
    {
        using var granted = host.Sibling(GrantAllReleaseOrgResolver.Register);
        var a = await PressConformanceWorld.SeedAsync(granted);
        var b = await PressConformanceWorld.SeedAsync(granted, authorHumanId: a.AuthorHumanId);
        using var authorA = await a.ClientAsync(PressCaller.PioGranted);
        var targets = await PressProbeTargets.CreateAsync(a, authorA, "Exercise A granted-pass");
        var draft = targets.Draft;
        await targets.AssertLiveAsync();

        // The grant layer now hands exercise A's org (and its newsroom) to everyone, as a leaky resolver would.
        var leaked = new ReleaseOrg(a.Org, await a.NewsroomIdAsync(a.Org), a.OrgName, "leaked");
        granted.Services.GetRequiredService<GrantAllOrgs>().Extra.Add(leaked);

        // The grant check really is out of the way: another org's PIO in exercise B reads B's author's draft (a 404 on the
        // real resolver), so a 404 below can only be the exercise scope.
        using (var authorB = await b.ClientAsync(PressCaller.PioGranted))
        using (var otherOrgB = await b.ClientAsync(PressCaller.OtherOrgPio))
        {
            var draftB = await b.CreateDraftAsync(authorB);
            using var open = await otherOrgB.GetAsync(new Uri($"/api/press/releases/{draftB.Id}", UriKind.Relative));
            open.StatusCode.Should().Be(HttpStatusCode.OK, "the grant-all resolver lets any PIO reach any org's release in their OWN exercise");
        }

        var failures = new List<string>();

        // B's author list, even filtered to exercise A's org by id, lists none of A's releases.
        using (var pioB = await b.ClientAsync(PressCaller.PioGranted))
        {
            foreach (var query in new[] { string.Empty, $"?org={a.Org}" })
            {
                using var list = await pioB.GetAsync(new Uri($"/api/press/releases{query}", UriKind.Relative));
                var listBody = await list.Content.ReadAsStringAsync();
                if (list.StatusCode != HttpStatusCode.OK)
                {
                    failures.Add($"GET /api/press/releases{query}: exercise B's author was refused ({(int)list.StatusCode}) — the probe proves nothing");
                }

                foreach (var marker in targets.Ids.Append("granted-pass").Where(m => listBody.Contains(m, StringComparison.OrdinalIgnoreCase)))
                {
                    failures.Add($"GET /api/press/releases{query}: with exercise A's org handed out, exercise B's author list names A's '{marker}'");
                }
            }
        }

        // CR-001 positive control, BEFORE any cross-exercise probe can touch A's approval (S-1): the hostile row mechanism
        // really qualifies — a participant of A whose enrollment names A's approver persona sees A's held release — so the
        // inbox probe below (as the same kind of hostile approver of B) is meaningful.
        string[] approvalMarkers =
        [
            targets.Pending.Id, targets.PendingApprovalId, "Exercise A", a.ApprovalOrgName, a.ApprovalOrg.ToString(), a.ExerciseId.ToString(),
        ];
        using (var hostileA = await a.ForeignApproverClientAsync(a.ApproverPersona))
        {
            using var inboxA = await hostileA.GetAsync(new Uri("/api/press/approvals", UriKind.Relative));
            inboxA.StatusCode.Should().Be(HttpStatusCode.OK);
            (await inboxA.Content.ReadAsStringAsync()).Should().Contain(
                targets.Pending.Id, "a participant whose enrollment names the approver persona is routed (the probe below is meaningful)");
        }

        foreach (var route in PressRouteRegistry.Routes.Where(r => r.IsParticipantFacing && r.Target == PressRouteTarget.Release))
        {
            // Story 06: B's approver is the HOSTILE one whose enrollment names A's approver persona, so A's approval routing
            // says yes too and only the exercise scope stands between B and A's pending release.
            using var pioB = route.Audience == PressRouteAudience.Approver
                ? await b.ForeignApproverClientAsync(a.ApproverPersona)
                : await b.ClientAsync(CallerFor(route.Audience));
            using var cross = await SendAsync(pioB, route, targets.For(route));
            var crossBody = await cross.Content.ReadAsStringAsync();
            using var unknown = await SendAsync(pioB, route, targets.UnknownFor(route, a.Org));
            var unknownBody = await unknown.Content.ReadAsStringAsync();

            if (cross.StatusCode != HttpStatusCode.NotFound || crossBody.Length != 0 || cross.Content.Headers.ContentType is not null)
            {
                failures.Add($"{route.Key}: with every org granted, exercise A's id from exercise B answered {(int)cross.StatusCode} '{Trim(crossBody)}', not the bare 404");
            }

            if (cross.StatusCode != unknown.StatusCode || crossBody != unknownBody)
            {
                failures.Add($"{route.Key}: with every org granted, exercise A's id ({(int)cross.StatusCode}) is distinguishable from an unknown id ({(int)unknown.StatusCode})");
            }
        }

        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.Approver && r.Target == PressRouteTarget.Listing))
        {
            // CR-001: the approver LISTINGS (the inbox) as the same hostile approver of B.
            using var hostileB = await b.ForeignApproverClientAsync(a.ApproverPersona);
            using var cross = await SendAsync(hostileB, route, targets.For(route));
            var crossBody = await cross.Content.ReadAsStringAsync();
            if (cross.StatusCode != HttpStatusCode.OK)
            {
                failures.Add($"{route.Key}: exercise B's hostile approver was refused ({(int)cross.StatusCode}) — the probe proves nothing");
            }

            // W-1: B never turned approval on, so B's inbox is structurally EMPTY and its caller is no approver — whatever
            // A's rows say. (An unscoped request query shows up as isApprover; unscoped settings as isApprover too.)
            failures.AddRange(EmptyInboxFailures($"{route.Key} as B's hostile approver", crossBody));

            failures.AddRange(approvalMarkers.Where(m => crossBody.Contains(m, StringComparison.OrdinalIgnoreCase))
                .Select(m => $"{route.Key}: routed by A's approver persona, exercise B's inbox names exercise A's '{m}'"));
        }

        failures.Should().BeEmpty("XC-001: the exercise scope alone closes the door on another exercise's release, whatever the org grant says");
        var row = await a.RawRowAsync(draft.Id);
        row.Status.Should().Be(ChannelVocabulary.StatusDraft);
        row.Version.Should().Be(draft.Version, "no cross-exercise write touched exercise A's draft");
        row.DeletedAt.Should().BeNull();
        row.Headline.Should().Be("Exercise A granted-pass draft marker");
    }

    [Fact]
    public async Task TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovals()
    {
        using var host = new PressConformanceHost();
        await TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovalsCore(host);
    }

    /// <summary>
    /// CR-001, role-routed (no hostile row): exercise A routes its approval org by ROLE, so every enrolled participant (or every
    /// PIO) anywhere would qualify by routing alone (probed as <see cref="PressCaller.Approver"/>, an enrolled participant,
    /// and <see cref="PressCaller.OtherOrgPio"/>; a citizen session has no enrollment, so no role). Exercise B's caller holding that role must still get a 200 inbox naming
    /// nothing of A — only the exercise scope (the request query, its latest-row subquery, the drafts lookup, the settings read)
    /// can make that so. A's own caller of the same role sees the held release first (the positive control). Phase 1: B has no
    /// approval, so B's inbox must be structurally empty with <c>isApprover</c> false (W-1). Phase 2: B routes its own
    /// approval org by the same role and holds one release; B's caller sees exactly that one, with <c>isApprover</c> true (S-2).
    /// </summary>
    /// <param name="host">The host (in-memory or SQL).</param>
    /// <returns>A task.</returns>
    internal static async Task TheApproverInbox_RoutedByRole_ListsNoOtherExercisesApprovalsCore(PressConformanceHost host)
    {
        var failures = new List<string>();
        foreach (var (role, caller) in new[] { ("participant", PressCaller.Approver), ("pio", PressCaller.OtherOrgPio) })
        {
            var a = await PressConformanceWorld.SeedAsync(host);
            var b = await PressConformanceWorld.SeedAsync(host);
            using var authorA = await a.ClientAsync(PressCaller.PioGranted);
            await a.EnableApprovalAsync(routeByRole: role);
            var (pending, approvalId) = await a.PendingReleaseAsync(authorA, $"Exercise A role-routed {role} marker");

            using (var ownA = await a.ClientAsync(caller))
            {
                using var inboxA = await ownA.GetAsync(new Uri("/api/press/approvals", UriKind.Relative));
                inboxA.StatusCode.Should().Be(HttpStatusCode.OK);
                (await inboxA.Content.ReadAsStringAsync()).Should().Contain(pending.Id, "exercise A routes by role {0}, so A's {1} is an approver", role, caller);
            }

            string[] markers = [pending.Id, approvalId, "Exercise A", a.ApprovalOrgName, a.ApprovalOrg.ToString(), a.ExerciseId.ToString()];
            var inboxRoutes = PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.Approver && r.Target == PressRouteTarget.Listing).ToList();

            // Phase 1 (W-1): B has not turned approval on, so B's inbox is structurally EMPTY and its caller no approver.
            foreach (var route in inboxRoutes)
            {
                var (status, body) = await InboxAsync(b, caller, route, pending);
                var what = $"{route.Key} as B's {caller} (A routes by {role}, B has no approval)";
                if (status != HttpStatusCode.OK)
                {
                    failures.Add($"{what}: refused ({(int)status}) — the probe proves nothing");
                }

                failures.AddRange(EmptyInboxFailures(what, body));
                failures.AddRange(markers.Where(m => body.Contains(m, StringComparison.OrdinalIgnoreCase)).Select(m => $"{what}: names exercise A's '{m}'"));
            }

            // Phase 2 (S-2, B's positive control): B routes ITS approval org by the same role and holds one release. B's caller
            // is now an approver and sees exactly B's release — still nothing of A.
            using var authorB = await b.ClientAsync(PressCaller.PioGranted);
            await b.EnableApprovalAsync(routeByRole: role);
            var (pendingB, _) = await b.PendingReleaseAsync(authorB, $"Exercise B role-routed {role} marker");
            foreach (var route in inboxRoutes)
            {
                var (status, body) = await InboxAsync(b, caller, route, pendingB);
                var what = $"{route.Key} as B's {caller} (A and B route by {role})";
                var inbox = ReadInbox(body);
                if (status != HttpStatusCode.OK || inbox is not { IsApprover: true } || inbox.Value.Pending.Count != 1 || inbox.Value.Pending[0] != pendingB.Id)
                {
                    failures.Add($"{what}: expected exactly B's held release {pendingB.Id} with isApprover true, got {(int)status} '{Trim(body)}'");
                }

                failures.AddRange(markers.Where(m => body.Contains(m, StringComparison.OrdinalIgnoreCase)).Select(m => $"{what}: names exercise A's '{m}'"));
            }
        }

        failures.Should().BeEmpty("XC-001: an approver inbox lists only its own exercise's approvals, whatever the routing says");
    }

    private static async Task<(HttpStatusCode Status, string Body)> InboxAsync(
        PressConformanceWorld world, PressCaller caller, PressRoute route, ReleaseAuthorDto release)
    {
        using var client = await world.ClientAsync(caller);
        using var response = await SendAsync(client, route, new PressProbe(release.Id, release.Version, world.Org));
        return (response.StatusCode, await response.Content.ReadAsStringAsync());
    }

    /// <summary>W-1: an inbox of an exercise that never turned approval on must be structurally empty, its caller no approver.</summary>
    private static IEnumerable<string> EmptyInboxFailures(string what, string body)
    {
        var inbox = ReadInbox(body);
        if (inbox is not { } shape)
        {
            return [$"{what}: not an inbox '{Trim(body)}'"];
        }

        return shape.Pending.Count > 0 || shape.IsApprover
            ? [$"{what}: an exercise with no approval answered {shape.Pending.Count} pending, isApprover {shape.IsApprover}: '{Trim(body)}'"]
            : [];
    }

    [Fact]
    public async Task TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsRelease()
    {
        using var host = new PressConformanceHost();
        await TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsReleaseCore(host);
    }

    /// <summary>
    /// Story 12: the evaluator read model joins telemetry to a release by the row's TARGET id, so pass one (B's evaluator
    /// asking for A's ids) never reaches an unscoped telemetry read: B only ever asks for B's own releases. Here BOTH exercises
    /// carry hostile rows naming exercise B's release, one per target-id telemetry read of <c>ReleaseEvaluationService</c>:
    /// <list type="bullet">
    /// <item>the audit reader (<c>press_embargo_set</c>, a marker acting human → <c>embargo[]</c>);</item>
    /// <item>the publish events (<c>press_release</c>, a marker acting human → <c>attribution[]</c>);</item>
    /// <item>the signals (<c>press_crosspost_outcome</c>, a marker <c>reason</c> → <c>crossPost.reason</c>; and
    /// <c>content_schedule_failed</c>, a marker <c>error</c> → a refused <c>embargo[]</c> entry);</item>
    /// <item>the participant views (<c>article_view</c>, no marker → <c>views.sessionViews</c>, so the COUNT is the proof);</item>
    /// <item>the observer views (a <c>system</c>-kind <c>article_view</c> stamped with B's read-only session, forged in A too →
    /// <c>views.observerSessionViews</c>, again a count: the session bound alone would admit A's row).</item>
    /// </list>
    /// Each forged row carries its own acting human, so each marker reaches the DTO only through its own read.
    /// B's evaluator list and detail must carry none of A's markers and count exactly B's own views; B's rows are the positive
    /// control for each read (each of B's markers appears). A's rows are written AFTER B's, so a "latest wins" read (the
    /// cross-post outcome) would surface A's row if it leaked.
    /// </summary>
    /// <param name="host">The host (in-memory or SQL).</param>
    /// <returns>A task.</returns>
    internal static async Task TheEvaluatorReadModel_EveryTelemetryRead_ReadsOnlyItsOwnExercise_EvenForRowsNamingItsReleaseCore(PressConformanceHost host)
    {
        var a = await PressConformanceWorld.SeedAsync(host);
        var b = await PressConformanceWorld.SeedAsync(host);
        using var authorB = await b.ClientAsync(PressCaller.PioGranted);
        var releaseB = await b.RevisedReleaseAsync(authorB, "Exercise B evaluated release");

        // B's shared read-only (observer) session: the observer-view read counts a system-kind view only when its stamped
        // session is a read-only session bound to the evaluator's exercise.
        var observerSessionB = await b.ReadOnlySessionIdAsync();

        // Each forged row carries its OWN acting human, so each marker can reach the DTO only through its own read (review
        // W-1: a shared human would let the refused entry's actor stand in for the publish read's attribution).
        async Task<(string[] Projected, string[] All)> ForgeAsync(PressConformanceWorld world, string tag, int views, int observerViews)
        {
            var embargoHuman = $"human-forged-embargo-{tag}-{Guid.NewGuid():N}";
            var publishHuman = $"human-forged-publish-{tag}-{Guid.NewGuid():N}";
            var crossPostHuman = $"human-forged-crosspost-{tag}-{Guid.NewGuid():N}";
            var refusedHuman = $"human-forged-refused-{tag}-{Guid.NewGuid():N}";
            var crossPostReason = $"forged cross-post reason {tag} {Guid.NewGuid():N}";
            var refusedError = $"forged schedule refusal {tag} {Guid.NewGuid():N}";
            await world.ForgeTelemetryAsync(ChannelTelemetryEventTypes.PressEmbargoSet, releaseB.Id, embargoHuman, new { scheduledScenarioTime = PressConformanceWorld.FarFuture });
            await world.ForgeTelemetryAsync(ContentTelemetry.PressRelease, releaseB.Id, publishHuman, new { crossPost = false });
            await world.ForgeTelemetryAsync(PressTelemetry.CrossPostOutcomeEventType, releaseB.Id, crossPostHuman, new { outcome = "failed", reason = crossPostReason });
            await world.ForgeTelemetryAsync(ChannelTelemetryEventTypes.ContentScheduleFailed, releaseB.Id, refusedHuman, new { error = refusedError });

            // "article_view" is ReleaseEvaluationService.ArticleViewEventType (private there): the participant reader view.
            for (var i = 0; i < views; i++)
            {
                await world.ForgeTelemetryAsync("article_view", releaseB.Id, $"human-forged-reader-{tag}-{Guid.NewGuid():N}", new { surface = "release" });
            }

            // The observer view: a system-kind "article_view" stamped with B's read-only session — in A as well, so only the
            // telemetry read's exercise filter keeps A's row out (the session bound alone would admit B's session).
            for (var i = 0; i < observerViews; i++)
            {
                await world.ForgeTelemetryAsync(
                    "article_view", releaseB.Id, $"human-forged-observer-{tag}-{Guid.NewGuid():N}", new { surface = "release", sessionLevel = true },
                    actorKind: "system", sessionId: observerSessionB);
            }

            // Projected: the embargo actor (embargo[]), the publish actor (attribution[] only), the cross-post reason
            // (crossPost.reason), the refused error and actor (the refused embargo[] entry). The cross-post actor is not
            // projected, so it is only a negative marker.
            string[] projected = [embargoHuman, publishHuman, crossPostReason, refusedError, refusedHuman];
            return (projected, [.. projected, crossPostHuman]);
        }

        var (markersB, _) = await ForgeAsync(b, "b", views: 2, observerViews: 1);
        var (_, markersA) = await ForgeAsync(a, "a", views: 3, observerViews: 2);

        using var evaluatorB = await b.ClientAsync(PressCaller.Evaluator);
        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.StaffEvaluator))
        {
            using var read = await SendAsync(evaluatorB, route, new PressProbe(releaseB.Id, releaseB.Version, b.Org));
            var body = await read.Content.ReadAsStringAsync();
            if (!read.IsSuccessStatusCode)
            {
                failures.Add($"{route.Key}: B's evaluator was refused its own release ({(int)read.StatusCode} '{Trim(body)}') — the probe proves nothing");
                continue;
            }

            failures.AddRange(markersA.Append(a.ExerciseId.ToString()).Where(m => body.Contains(m, StringComparison.OrdinalIgnoreCase))
                .Select(m => $"{route.Key}: B's evaluator read carries exercise A's telemetry '{m}'"));

            if (route.NeedsRevision)
            {
                continue; // The revision diff reads no telemetry (asserted only for A's markers above).
            }

            // The positive control, per read: each of B's forged rows is projected, so each probe above is meaningful.
            failures.AddRange(markersB.Where(m => !body.Contains(m, StringComparison.Ordinal))
                .Select(m => $"{route.Key}: positive control — B's own forged telemetry '{m}' is missing, so the probe proves nothing"));

            // The views carry no marker: the count is the proof (B's 2, never B's 2 + A's 3).
            using var json = JsonDocument.Parse(body);
            var release = route.Target == PressRouteTarget.Listing
                ? json.RootElement.GetProperty("releases").EnumerateArray().Single(r => r.GetProperty("releaseId").GetString() == releaseB.Id)
                : json.RootElement.GetProperty("release");
            var sessionViews = release.GetProperty("views").GetProperty("sessionViews").GetInt32();
            if (sessionViews != 2)
            {
                failures.Add($"{route.Key}: views.sessionViews is {sessionViews}, not exercise B's own 2 (A's 3 views name the same release)");
            }

            var observerViews = release.GetProperty("views").GetProperty("observerSessionViews").GetInt32();
            if (observerViews != 1)
            {
                failures.Add($"{route.Key}: views.observerSessionViews is {observerViews}, not exercise B's own 1 (A's 2 observer views stamp B's read-only session)");
            }
        }

        failures.Should().BeEmpty("XC-001: every telemetry read of the evaluator read model reads only its own exercise, whatever a row's target names");
    }

    [Fact]
    public async Task AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessions()
    {
        using var host = new PressConformanceHost();
        await AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessionsCore(host);
    }

    /// <summary>The body of <see cref="AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessions"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task AnExerciseIdInTheQueryOrBody_IsIgnored_TheScopeIsTheSessionsCore(PressConformanceHost host)
    {
        var a = await PressConformanceWorld.SeedAsync(host);
        var b = await PressConformanceWorld.SeedAsync(host);
        using var authorA = await a.ClientAsync(PressCaller.PioGranted);
        var draftA = await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A draft marker"));
        var publishedA = await PressConformanceWorld.PublishAsync(authorA, await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A wire marker")));

        using var authorB = await b.ClientAsync(PressCaller.PioGranted);
        var hostile = new
        {
            exerciseId = a.ExerciseId.ToString(),
            orgPersonaId = b.Org.ToString(),
            headline = "Exercise B release",
            bodyHtml = "<p>Exercise B body.</p>",
            version = 0,
        };
        using var created = await authorB.PostAsJsonAsync($"/api/press/releases?exerciseId={a.ExerciseId}", hostile);
        created.StatusCode.Should().Be(HttpStatusCode.Created, "an unknown exerciseId field is ignored, never honored");
        var release = (await created.Content.ReadFromJsonAsync<ReleaseAuthorDto>())!;
        (await b.RawRowAsync(release.Id)).ExerciseId.Should().Be(b.ExerciseId, "the row is stamped with the SESSION's exercise");

        using var put = await authorB.PutAsJsonAsync(
            $"/api/press/releases/{release.Id}?exerciseId={a.ExerciseId}", hostile with { headline = "Exercise B edited", version = release.Version });
        put.StatusCode.Should().Be(HttpStatusCode.OK);
        (await b.RawRowAsync(release.Id)).ExerciseId.Should().Be(b.ExerciseId);

        using var listB = await authorB.GetAsync(new Uri($"/api/press/releases?exerciseId={a.ExerciseId}", UriKind.Relative));
        AssertMentionsNone(await listB.Content.ReadAsStringAsync(), "a query exerciseId never widens the author list", draftA.Id, publishedA.Id, a.OrgName);

        using var getA = await authorB.GetAsync(new Uri($"/api/press/releases/{draftA.Id}?exerciseId={a.ExerciseId}", UriKind.Relative));
        await AssertBare404Async(getA, "a query exerciseId never reopens another exercise's release");

        using var citizenB = await b.ClientAsync(PressCaller.Citizen);
        using var wireB = await citizenB.GetAsync(new Uri($"/api/channels/press/content?exerciseId={a.ExerciseId}", UriKind.Relative));
        wireB.StatusCode.Should().Be(HttpStatusCode.OK);
        AssertMentionsNone(await wireB.Content.ReadAsStringAsync(), "a query exerciseId never widens the wire", publishedA.Id, a.OrgName);

        using var publish = await authorB.PostAsJsonAsync(
            $"/api/press/releases/{draftA.Id}/publish", new { confirmed = true, version = draftA.Version, exerciseId = a.ExerciseId });
        await AssertBare404Async(publish, "a body exerciseId never lets B publish A's draft");
        (await a.RawRowAsync(draftA.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft);
    }

    [Fact]
    public async Task APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownId()
    {
        using var host = new PressConformanceHost();
        await APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownIdCore(host);
    }

    /// <summary>The body of <see cref="APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownId"/>, run in-memory here and on real SQL by <see cref="PressConformanceSqlTests"/>.</summary>
    internal static async Task APressDisabledExercise_AnswersEveryParticipantRoute_WithTheSame404_AsAnUnknownIdCore(PressConformanceHost host)
    {
        var world = await PressConformanceWorld.SeedAsync(host);
        using var author = await world.ClientAsync(PressCaller.PioGranted);
        var targets = await PressProbeTargets.CreateAsync(world, author, "Disabled press");
        var (draft, published) = (targets.Draft, targets.Published);

        // Gate-3 CR-001: the positive control while press is ON — each read's own target answers its allowed caller (the
        // revisions read gets a release that HAS a revision 1), so the "off" 404 below can only be the channel gate.
        await targets.AssertLiveAsync();

        // S-3: the same control for every participant-facing READ with no target id (the disclosure, the orgs, the author
        // list, the inbox, the wire): 2xx with press on, so its "off" 404 below is the gate too.
        var onFailures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.IsParticipantFacing && r.Method is "GET" or "ANY"
            && r.Target is PressRouteTarget.Collection or PressRouteTarget.Listing))
        {
            using var caller = await world.ClientAsync(CallerFor(route.Audience));
            using var response = await SendAsync(caller, route, targets.For(route));
            if (!response.IsSuccessStatusCode)
            {
                onFailures.Add($"{route.Key}: press ON answered {(int)response.StatusCode} '{Trim(await response.Content.ReadAsStringAsync())}'");
            }
        }

        onFailures.Should().BeEmpty("the positive control: each participant read answers its allowed caller while press is on");

        // The reference: the bare 404 of an unknown id while press is ON.
        using (var on = await world.ClientAsync(PressCaller.PioGranted))
        {
            using var unknown = await on.GetAsync(new Uri($"/api/press/releases/{Guid.NewGuid()}", UriKind.Relative));
            await AssertBare404Async(unknown, "the reference unknown-id 404");
        }

        await world.SetEnabledChannelsAsync("social,news,weather,portal");

        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.IsParticipantFacing))
        {
            using var caller = await world.ClientAsync(CallerFor(route.Audience));
            using var response = await SendAsync(caller, route, targets.For(route));
            var body = await response.Content.ReadAsStringAsync();
            if (response.StatusCode != HttpStatusCode.NotFound || body.Length != 0 || response.Content.Headers.ContentType is not null)
            {
                failures.Add($"{route.Key}: press off answered {(int)response.StatusCode} '{Trim(body)}', not the bare 404 of an unknown id");
            }
        }

        // S-5: the evaluator read model stays readable with press off — staff pass the channel gate by design (the AAR reads a
        // channel that was switched off mid-exercise).
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.StaffEvaluator))
        {
            using var evaluator = await world.ClientAsync(PressCaller.Evaluator);
            using var response = await SendAsync(evaluator, route, targets.For(route));
            if (!response.IsSuccessStatusCode)
            {
                failures.Add($"{route.Key}: with press off the evaluator got {(int)response.StatusCode} '{Trim(await response.Content.ReadAsStringAsync())}' — staff read a disabled channel by design");
            }
        }

        failures.Should().BeEmpty("a disabled channel is indistinguishable from an unknown id (F08, XC-001), and staff still read it");
        (await world.RawRowAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft, "nothing ran behind the closed gate");
        (await world.RawRowAsync(published.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
    }

    /// <summary>The caller of <paramref name="audience"/> a route is probed as (the one that is ALLOWED in its own exercise).</summary>
    internal static PressCaller CallerFor(PressRouteAudience audience) => PressProbeTargets.CallerFor(audience);

    /// <summary>The (newsroom, content) slugs of a published release's permalink (<c>/press/{outlet}/{slug}</c>).</summary>
    internal static (string Outlet, string Content) Slugs(ReleaseAuthorDto release)
    {
        ArgumentNullException.ThrowIfNull(release);
        release.Permalink.Should().NotBeNull("a published release has a permalink");
        var parts = release.Permalink!.Split('/', StringSplitOptions.RemoveEmptyEntries);
        parts.Should().HaveCount(3).And.StartWith("press");
        return (parts[1], parts[2]);
    }

    private static string Trim(string body) => body.Length <= 160 ? body : body[..160] + "…";
}

/// <summary>
/// An <see cref="IReleaseOrgResolver"/> that grants every org persona to every human (Gate-1 CR-001): it takes the org
/// grant out of the way so an isolation probe can only be refused by the exercise scope. The org LIST is the real
/// resolver's plus whatever the test adds to <see cref="GrantAllOrgs.Extra"/> (Gate-2 W5: another exercise's org, as a
/// leaky grant layer would hand it out); <see cref="CanReleaseAsync"/> is opened for every org.
/// </summary>
internal sealed class GrantAllReleaseOrgResolver(ReleaseOrgResolver inner, GrantAllOrgs extra) : IReleaseOrgResolver
{
    /// <summary>Replaces the registered resolver with this one.</summary>
    /// <param name="services">The host's services.</param>
    public static void Register(IServiceCollection services)
    {
        services.RemoveAll<IReleaseOrgResolver>();
        services.AddSingleton<GrantAllOrgs>();
        services.AddScoped<ReleaseOrgResolver>();
        services.AddScoped<IReleaseOrgResolver>(provider => new GrantAllReleaseOrgResolver(
            provider.GetRequiredService<ReleaseOrgResolver>(), provider.GetRequiredService<GrantAllOrgs>()));
    }

    /// <inheritdoc />
    public async Task<IReadOnlyList<ReleaseOrg>> ListOrgsAsync(string humanId, CancellationToken cancellationToken = default) =>
        [.. await inner.ListOrgsAsync(humanId, cancellationToken), .. extra.Extra];

    /// <inheritdoc />
    public Task<bool> CanReleaseAsync(string humanId, Guid personaId, CancellationToken cancellationToken = default) =>
        Task.FromResult(personaId != Guid.Empty);
}

/// <summary>The extra orgs <see cref="GrantAllReleaseOrgResolver"/> lists to every human (a host singleton).</summary>
internal sealed class GrantAllOrgs
{
    /// <summary>The orgs to add to every org list.</summary>
    public List<ReleaseOrg> Extra { get; } = [];
}
