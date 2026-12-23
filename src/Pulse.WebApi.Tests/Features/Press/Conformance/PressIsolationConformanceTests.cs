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
using Pulse.WebApi.Features.Channels.Contracts;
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
        var a = await PressConformanceWorld.SeedAsync(host);
        var b = await PressConformanceWorld.SeedAsync(host);

        using var authorA = await a.ClientAsync(PressCaller.PioGranted);
        var draft = await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A draft marker"));
        var published = await PressConformanceWorld.PublishAsync(authorA, await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A wire marker")));
        var (outletSlug, contentSlug) = Slugs(published);
        string[] markers = [a.ExerciseId.ToString(), draft.Id, published.Id, a.OrgName, a.Org.ToString(), "Exercise A"];

        var failures = new List<string>();
        foreach (var route in PressRouteRegistry.Routes)
        {
            using var callerB = await b.ClientAsync(CallerFor(route.Audience));
            var target = route.IsBySlug
                ? new PressProbe(published.Id, published.Version, a.Org, outletSlug, contentSlug)
                : new PressProbe(draft.Id, draft.Version, a.Org);
            using var cross = await SendAsync(callerB, route, target);
            var crossBody = await cross.Content.ReadAsStringAsync();

            if (route.Target == PressRouteTarget.Release || route.IsBySlug)
            {
                var unknownProbe = route.IsBySlug
                    ? new PressProbe(Guid.NewGuid().ToString(), 0, b.Org, outletSlug, "no-such-release")
                    : new PressProbe(Guid.NewGuid().ToString(), draft.Version, b.Org);
                using var unknown = await SendAsync(callerB, route, unknownProbe);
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
            }
        }

        failures.Should().BeEmpty("XC-001: every press route treats another exercise's rows as nonexistent");

        // The zero was the filter closing the door: A's rows exist, unchanged, and nothing landed in A.
        var draftRow = await a.RawRowAsync(draft.Id);
        draftRow.Status.Should().Be(ChannelVocabulary.StatusDraft);
        draftRow.Version.Should().Be(draft.Version, "no cross-exercise write touched exercise A's draft");
        draftRow.DeletedAt.Should().BeNull("the cross-exercise DELETE was the bare 404");
        draftRow.Headline.Should().Be("Exercise A draft marker");
        (await a.RawRowAsync(published.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
        await using var raw = host.Db();
        (await raw.ContentItems.IgnoreQueryFilters().CountAsync(i => i.ExerciseId == a.ExerciseId))
            .Should().Be(2, "exercise B's create naming exercise A's org persona wrote nothing anywhere in A");
        (await raw.MediaAssets.IgnoreQueryFilters().CountAsync(m => m.ExerciseId == a.ExerciseId))
            .Should().Be(0, "exercise B's upload was stamped with B's scope");

        await AuthorRoutesWithEveryOrgGranted_AnotherExercisesReleaseIsStillTheBare404Async(host);
    }

    /// <summary>
    /// Gate-1 CR-001: the pass above cannot tell the exercise scope from the org grant on the author routes — exercise B's
    /// PIO holds no grant for exercise A's org, so <c>CanReleaseAsync</c> alone already answers 404. This pass runs on a
    /// sibling host (same provider) whose <see cref="IReleaseOrgResolver"/> grants EVERY org, so the only thing left between
    /// B's PIO and A's draft is the exercise scope (the global query filter and the services' own exercise check). Every
    /// author route addressing a release must still be the bare 404, byte-identical to an unknown id.
    /// </summary>
    private static async Task AuthorRoutesWithEveryOrgGranted_AnotherExercisesReleaseIsStillTheBare404Async(PressConformanceHost host)
    {
        using var granted = host.Sibling(GrantAllReleaseOrgResolver.Register);
        var a = await PressConformanceWorld.SeedAsync(granted);
        var b = await PressConformanceWorld.SeedAsync(granted);
        using var authorA = await a.ClientAsync(PressCaller.PioGranted);
        var draft = await a.CreateDraftAsync(authorA, a.Write(headline: "Exercise A granted-pass marker"));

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
        foreach (var route in PressRouteRegistry.Routes.Where(r => r.Audience == PressRouteAudience.Author && r.Target == PressRouteTarget.Release))
        {
            using var pioB = await b.ClientAsync(PressCaller.PioGranted);
            using var cross = await SendAsync(pioB, route, new PressProbe(draft.Id, draft.Version, a.Org));
            var crossBody = await cross.Content.ReadAsStringAsync();
            using var unknown = await SendAsync(pioB, route, new PressProbe(Guid.NewGuid().ToString(), draft.Version, a.Org));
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

        failures.Should().BeEmpty("XC-001: the exercise scope alone closes the door on another exercise's release, whatever the org grant says");
        var row = await a.RawRowAsync(draft.Id);
        row.Status.Should().Be(ChannelVocabulary.StatusDraft);
        row.Version.Should().Be(draft.Version, "no cross-exercise write touched exercise A's draft");
        row.DeletedAt.Should().BeNull();
        row.Headline.Should().Be("Exercise A granted-pass marker");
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
        var draft = await world.CreateDraftAsync(author);
        var published = await PressConformanceWorld.PublishAsync(author, await world.CreateDraftAsync(author));
        var (outletSlug, contentSlug) = Slugs(published);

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
            var probe = route.IsBySlug
                ? new PressProbe(published.Id, published.Version, world.Org, outletSlug, contentSlug)
                : new PressProbe(draft.Id, draft.Version, world.Org);
            using var response = await SendAsync(caller, route, probe);
            var body = await response.Content.ReadAsStringAsync();
            if (response.StatusCode != HttpStatusCode.NotFound || body.Length != 0 || response.Content.Headers.ContentType is not null)
            {
                failures.Add($"{route.Key}: press off answered {(int)response.StatusCode} '{Trim(body)}', not the bare 404 of an unknown id");
            }
        }

        failures.Should().BeEmpty("a disabled channel is indistinguishable from an unknown id (F08, XC-001)");
        (await world.RawRowAsync(draft.Id)).Status.Should().Be(ChannelVocabulary.StatusDraft, "nothing ran behind the closed gate");
        (await world.RawRowAsync(published.Id)).Status.Should().Be(ChannelVocabulary.StatusPublished);
    }

    /// <summary>The caller of <paramref name="audience"/> a route is probed as (the one that is ALLOWED in its own exercise).</summary>
    internal static PressCaller CallerFor(PressRouteAudience audience) => audience switch
    {
        PressRouteAudience.Author => PressCaller.PioGranted,
        PressRouteAudience.PublicRead => PressCaller.Citizen,
        PressRouteAudience.Approver => PressCaller.PioGranted,
        _ => PressCaller.Controller,
    };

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
/// grant out of the way so an isolation probe can only be refused by the exercise scope. The org LIST still comes from the
/// real resolver (so a create files under a real newsroom); only <see cref="CanReleaseAsync"/> is opened.
/// </summary>
internal sealed class GrantAllReleaseOrgResolver(ReleaseOrgResolver inner) : IReleaseOrgResolver
{
    /// <summary>Replaces the registered resolver with this one.</summary>
    /// <param name="services">The host's services.</param>
    public static void Register(IServiceCollection services)
    {
        services.RemoveAll<IReleaseOrgResolver>();
        services.AddScoped<ReleaseOrgResolver>();
        services.AddScoped<IReleaseOrgResolver>(provider => new GrantAllReleaseOrgResolver(provider.GetRequiredService<ReleaseOrgResolver>()));
    }

    /// <inheritdoc />
    public Task<IReadOnlyList<ReleaseOrg>> ListOrgsAsync(string humanId, CancellationToken cancellationToken = default) =>
        inner.ListOrgsAsync(humanId, cancellationToken);

    /// <inheritdoc />
    public Task<bool> CanReleaseAsync(string humanId, Guid personaId, CancellationToken cancellationToken = default) =>
        Task.FromResult(personaId != Guid.Empty);
}
