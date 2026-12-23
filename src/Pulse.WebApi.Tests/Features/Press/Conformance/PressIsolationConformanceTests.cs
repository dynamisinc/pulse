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
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using static Pulse.WebApi.Tests.Features.Press.Conformance.PressConformanceAssertions;

/// <summary>
/// Press-room story 15 (#751) AC "Standing isolation suite (XC-001/002)", over every route in
/// <see cref="PressRouteRegistry"/> against the REAL pipeline (<see cref="PressConformanceHost"/>) with a second exercise
/// on the same host: another exercise's id or slug is the same bare 404 as an unknown one and its listings name nothing
/// of this exercise; no route takes an exercise id from the URL, query or body (the stamp is the session's); a
/// press-disabled exercise answers every participant route with the same bare 404 as an unknown id. Each "zero" is shown
/// to be the filter closing the door: the target rows exist and are untouched afterwards.
/// </summary>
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
            var target = route.Target == PressRouteTarget.Permalink
                ? new PressProbe(published.Id, published.Version, a.Org, outletSlug, contentSlug)
                : new PressProbe(draft.Id, draft.Version, a.Org);
            using var cross = await SendAsync(callerB, route, target);
            var crossBody = await cross.Content.ReadAsStringAsync();

            if (route.Target is PressRouteTarget.Release or PressRouteTarget.Permalink)
            {
                var unknownProbe = route.Target == PressRouteTarget.Permalink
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
            var probe = route.Target == PressRouteTarget.Permalink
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
