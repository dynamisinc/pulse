namespace Pulse.WebApi.Tests.Features.Evaluation;

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Alerts;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Tests.Data;
using Xunit;
using Xunit.Abstractions;

/// <summary>
/// Evaluation-timeline story 05: <c>GET /api/evaluation/timeline</c> against the REAL <c>Program</c> pipeline (host
/// resolution, session authentication, the evaluator gate) and real SQL Server (Docker, or LocalDB through
/// <c>PULSE_TEST_SQL_CONNECTION</c>). Every exercise is fresh, so tests are independent without truncation.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class TimelineEndpointSqlTests
{
    private const string Route = EvaluationEndpoints.TimelineRoute;

    private readonly TimelineSeeder _seed;
    private readonly ITestOutputHelper _output;

    public TimelineEndpointSqlTests(MsSqlContainerFixture fixture, ITestOutputHelper output)
    {
        _seed = new TimelineSeeder(fixture);
        _output = output;
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-2: the role matrix (staff only)
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task OnlyAnEnrolledEvaluatorOrController_ReadsTheTimeline_AndNoRefusalCarriesRowData()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);

        var (controllerToken, _) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)]);
        foreach (var (who, token) in new[] { ("evaluator", world.EvaluatorToken), ("controller", controllerToken) })
        {
            using var client = factory.Client(world.Host, token);
            var response = await client.GetAsync(Route);
            response.StatusCode.Should().Be(HttpStatusCode.OK, $"an enrolled {who} reads the timeline");
            response.Headers.CacheControl?.NoStore.Should().BeTrue("the staff timeline is never cached");
            (await response.Content.ReadAsStringAsync()).Should().Contain(world.Marker);
        }

        var otherExercise = (await _seed.ExerciseAsync()).ExerciseId;
        var refused = new (string Who, string? Token, HttpStatusCode Status)[]
        {
            ("a participant", await _seed.NonStaffSessionAsync(world.ExerciseId, "participant"), HttpStatusCode.Forbidden),
            ("a PIO", await _seed.NonStaffSessionAsync(world.ExerciseId, "participant", EnrollmentRoles.Pio), HttpStatusCode.Forbidden),
            ("a shared read-only session", await _seed.NonStaffSessionAsync(world.ExerciseId, "readonly"), HttpStatusCode.Forbidden),
            ("a planner", (await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Planner)])).Token, HttpStatusCode.Forbidden),
            ("an evaluator of another exercise", (await _seed.StaffAsync(world.ExerciseId, [(otherExercise, EnrollmentRoles.Evaluator)])).Token, HttpStatusCode.Forbidden),
            ("an org admin with no enrollment", (await _seed.StaffAsync(world.ExerciseId, [], orgAdmin: true)).Token, HttpStatusCode.Forbidden),
            ("an org-scope staff session", (await _seed.StaffAsync(null, [(world.ExerciseId, EnrollmentRoles.Evaluator)], orgAdmin: true)).Token, HttpStatusCode.Unauthorized),
            ("no session", null, HttpStatusCode.Unauthorized),
        };

        foreach (var (who, token, status) in refused)
        {
            using var client = factory.Client(world.Host, token);
            var response = await client.GetAsync(Route);
            response.StatusCode.Should().Be(status, who);
            var body = await response.Content.ReadAsStringAsync();
            body.Should().NotContain(world.Marker, $"a refusal ({who}) discloses no row data");
            body.Should().NotContain(world.ParticipantPostId.ToString());
        }
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-1: every source, merged in the documented order
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task EverySource_IsMerged_NewestFirst_WithStaffAttribution_AndDraftsNeverListed()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);

        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        page.TimeZone.Should().Be("America/New_York");
        page.NextBefore.Should().BeNull("17 rows fit in the default page");
        page.Items.Select(item => item.GetProperty("kind").GetString()).Distinct().Should().BeEquivalentTo(
            [
                TimelineVocabulary.KindPost, TimelineVocabulary.KindReply, TimelineVocabulary.KindTakedown,
                TimelineVocabulary.KindContentPublished, TimelineVocabulary.KindContentRevised, TimelineVocabulary.KindContentRetracted,
                TimelineVocabulary.KindAlertIssued, TimelineVocabulary.KindAlertCleared, TimelineVocabulary.KindAlertExpired,
                TimelineVocabulary.KindInjectFired,
            ],
            "a row comes from every source in the table");
        page.Items.Should().HaveCount(17);

        page.Ids.Should().Equal(SortedIds(page.Items), "rows are newest first by (scenarioTime, wallClockTime null first, id descending)");

        // Never listed: drafts, silent rewrites, soft-deleted content, noise and background (default), A's nothing.
        page.Body.Should().NotContain(world.DraftItemId.ToString()).And.NotContain($"draft headline {world.Marker}");
        page.Body.Should().NotContain(world.SilentRevisionId.ToString()).And.NotContain("silent note");
        page.Body.Should().NotContain(world.DeletedItemId.ToString());

        var participant = page.Row($"post:{world.ParticipantPostId:D}");
        participant.GetProperty("channel").GetString().Should().Be("social");
        participant.GetProperty("origin").GetString().Should().Be("participant");
        participant.GetProperty("actorName").GetString().Should().Be($"Persona {world.Marker}");
        participant.GetProperty("personaHandle").GetString().Should().Be($"h_{world.Marker}");
        participant.GetProperty("actingHumanName").GetString().Should().Be($"Account {world.Marker}", "COR-018: the account behind the post");
        participant.GetProperty("mediaCount").GetInt32().Should().Be(1);
        participant.GetProperty("target").GetProperty("type").GetString().Should().Be("post");
        participant.GetProperty("target").TryGetProperty("parentId", out _).Should().BeFalse("a top-level post has no parent");

        var reply = page.Row($"reply:{world.ReplyId:D}");
        reply.GetProperty("origin").GetString().Should().Be("persona", "controller-as-persona normalises to persona");
        reply.GetProperty("actingHumanName").GetString().Should().Be($"Staff {world.Marker}");
        reply.GetProperty("target").GetProperty("parentId").GetString().Should().Be(world.ParticipantPostId.ToString("D"));

        page.Row($"post:{world.EnginePostId:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "an engine row never names a human, whatever its stored acting-human id");

        var published = page.Row($"content_published:{world.PublishedItemId:D}");
        published.GetProperty("channel").GetString().Should().Be("news");
        published.GetProperty("origin").GetString().Should().Be("persona", "content controller normalises to persona");
        published.GetProperty("actorName").GetString().Should().Be($"Outlet {world.Marker}");
        published.GetProperty("personaHandle").ValueKind.Should().Be(JsonValueKind.Null);
        published.GetProperty("actingHumanName").GetString().Should().Be($"Staff {world.Marker}");
        published.GetProperty("mediaCount").ValueKind.Should().Be(JsonValueKind.Null, "media counts are for posts only");
        published.GetProperty("flags").GetProperty("revised").GetBoolean().Should().BeTrue("it has a visible revision");
        published.GetProperty("target").GetProperty("type").GetString().Should().Be("contentItem");
        published.GetProperty("wallClockTime").GetString().Should().NotBeNull();

        var revised = page.Row($"content_revised:{world.VisibleRevisionId:D}");
        revised.GetProperty("text").GetString().Should().Be($"update note {world.Marker}");
        revised.GetProperty("target").GetProperty("id").GetString().Should().Be(world.PublishedItemId.ToString("D"));

        var issued = page.Row($"alert_issued:{world.ClearedAlertId:D}");
        issued.GetProperty("channel").GetString().Should().Be("weather");
        issued.GetProperty("actorName").GetString().Should().Be("Emergency alert");
        issued.GetProperty("wallClockTime").ValueKind.Should().Be(JsonValueKind.Null, "alerts keep no wall clock");
        issued.GetProperty("target").GetProperty("type").GetString().Should().Be("alert");
        page.Has($"alert_cleared:{world.ClearedAlertId:D}").Should().BeTrue();
        page.Has($"alert_expired:{world.ExpiredAlertId:D}").Should().BeTrue("uncleared, and expired before the stored scenario now");
        page.Has($"alert_expired:{world.ClearedAlertId:D}").Should().BeFalse();

        var inject = page.Row($"inject_fired:{world.InjectItemId:D}");
        inject.GetProperty("channel").GetString().Should().Be("system");
        inject.GetProperty("origin").GetString().Should().Be("inject");
        inject.GetProperty("actorName").GetString().Should().Be($"Inject INJ-{world.Marker}");
        inject.GetProperty("text").GetString().Should().Be($"inject title {world.Marker}");
        inject.GetProperty("actingHumanName").GetString().Should().Be($"Staff {world.Marker}", "who fired it");
        Instant(inject.GetProperty("wallClockTime")).Should().Be(TimelineWorld.WallStart.AddMinutes(14), "the first release's wall clock");
        inject.GetProperty("target").GetProperty("type").GetString().Should().Be("injectItem");

        var deletedInject = page.Row($"inject_fired:{world.DeletedInjectItemId:D}");
        deletedInject.GetProperty("wallClockTime").ValueKind.Should().Be(JsonValueKind.Null, "no release and no child wall clock");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-3: isolation (XC-001 / COR-001)
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task ExerciseBsEvaluator_SeesNoTraceOfExerciseA_UnderAnyParameters_IncludingACursorFromA()
    {
        var a = await _seed.WorldAsync();
        var b = await _seed.WorldAsync();

        // B also holds a post whose acting human is A's staff user and one whose acting human is A's participant account:
        // a name lookup confined to B resolves neither.
        var foreignStaffPost = TimelineSeeder.Post(b.ExerciseId, b.PersonaId, 30, "b post by a's staff id", TimelineVocabulary.StoredControllerAsPersona, a.StaffUserId.ToString());
        var foreignAccountPost = TimelineSeeder.Post(b.ExerciseId, b.PersonaId, 31, "b post by a's human id", "participant", $"human-{a.Marker}");

        // A reply in B whose parent id is A's post: the parent is not named.
        var foreignReply = TimelineSeeder.Post(b.ExerciseId, b.PersonaId, 32, "b reply to a's post", "participant", string.Empty);
        foreignReply.ParentPostId = a.ParticipantPostId;
        await _seed.AddAsync(b.ExerciseId, db => db.Posts.AddRange(foreignStaffPost, foreignAccountPost, foreignReply));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var evaluatorA = factory.Client(a.Host, a.EvaluatorToken);
        using var evaluatorB = factory.Client(b.Host, b.EvaluatorToken);

        var cursorFromA = TimelinePage.Parse(await evaluatorA.GetStringAsync($"{Route}?limit=2")).NextBefore;
        cursorFromA.Should().NotBeNull("A has more than two rows");

        var queries = new List<string>
        {
            string.Empty,
            "?includeNoise=true",
            $"?q={a.Marker}",
            $"?q=h_{a.Marker}&includeNoise=true",
            "?q=Persona&includeNoise=true",
            "?q=alert",
            "?q=inject",
            $"?before={Uri.EscapeDataString(cursorFromA!)}",
            $"?before={Uri.EscapeDataString(cursorFromA!)}&includeNoise=true&limit=500",
            $"?exerciseId={a.ExerciseId}&includeNoise=true",
            $"?from={Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddDays(-1).ToString("O"))}&to={Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddDays(1).ToString("O"))}&includeNoise=true",
        };
        queries.AddRange(TimelineVocabulary.Channels.Select(channel => $"?channel={channel}&includeNoise=true"));
        queries.AddRange(TimelineVocabulary.Origins.Select(origin => $"?origin={origin}&includeNoise=true"));

        foreach (var query in queries)
        {
            var response = await evaluatorB.GetAsync(Route + query);
            response.StatusCode.Should().Be(HttpStatusCode.OK, query);
            AssertNoTraceOf(a, await response.Content.ReadAsStringAsync(), query);
        }

        // Paging B one row at a time from the top never reaches A.
        var seen = new List<string>();
        string? cursor = null;
        do
        {
            var body = await evaluatorB.GetStringAsync($"{Route}?limit=1&includeNoise=true" + (cursor is null ? string.Empty : $"&before={Uri.EscapeDataString(cursor)}"));
            AssertNoTraceOf(a, body, "paging");
            var page = TimelinePage.Parse(body);
            seen.AddRange(page.Ids);
            cursor = page.NextBefore;
        }
        while (cursor is not null);
        seen.Should().OnlyHaveUniqueItems().And.HaveCount(23, "B's own 17 rows, its 3 noise rows (post, takedown, background item) and its 3 extra posts");

        // Non-vacuous: B sees its own rows, with names only from B.
        var own = TimelinePage.Parse(await evaluatorB.GetStringAsync(Route));
        own.Body.Should().Contain(b.Marker);
        own.Row($"post:{foreignStaffPost.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "A's staff user is not a human of exercise B");
        own.Row($"post:{foreignAccountPost.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "A's participant account is not a human of exercise B");
        var reply = own.Row($"reply:{foreignReply.Id:D}");
        reply.GetProperty("target").TryGetProperty("parentId", out _).Should().BeFalse("the parent is not in exercise B");
    }

    [RequiresDockerFact]
    public async Task AStaffUserOfAnotherOrganization_IsNeverNamed_EvenWhenEnrolledOnTheExercise()
    {
        var world = await _seed.WorldAsync();
        var otherOrganization = await _seed.OrganizationAsync();
        var (_, outsider) = await _seed.StaffAsync(world.ExerciseId, [(world.ExerciseId, EnrollmentRoles.Controller)], "Outsider Name", otherOrganization);
        var post = TimelineSeeder.Post(world.ExerciseId, world.PersonaId, 40, "post by an outsider", TimelineVocabulary.StoredControllerAsPersona, outsider.ToString());
        await _seed.AddAsync(world.ExerciseId, db => db.Posts.Add(post));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        page.Row($"post:{post.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "staff users resolve only inside the exercise's own organization");
        page.Body.Should().NotContain("Outsider Name");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-4: taken-down and retracted rows carry the original text with flags
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task TakenDownAndRetractedContent_KeepTheirOriginalText_Flagged_WithASeparateRow()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        var original = page.Row($"post:{world.TakenDownPostId:D}");
        original.GetProperty("flags").GetProperty("takenDown").GetBoolean().Should().BeTrue();
        original.GetProperty("text").GetString().Should().Be($"taken down original {world.Marker}", "decision 2: the original text");
        Instant(original.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(3));

        var takedown = page.Row($"takedown:{world.TakenDownPostId:D}");
        Instant(takedown.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(5), "at DeletedAt");
        takedown.GetProperty("wallClockTime").ValueKind.Should().Be(JsonValueKind.Null);
        takedown.GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "a takedown with no server post_taken_down record (story 07) names nobody");
        takedown.TryGetProperty("takedownCategory", out _).Should().BeFalse("and carries no category");
        takedown.GetProperty("target").GetProperty("id").GetString().Should().Be(world.TakenDownPostId.ToString("D"));

        var retracted = page.Row($"content_published:{world.RetractedItemId:D}");
        retracted.GetProperty("flags").GetProperty("retracted").GetBoolean().Should().BeTrue();
        retracted.GetProperty("text").GetString().Should().Be($"retracted headline {world.Marker}");
        var retraction = page.Row($"content_retracted:{world.RetractedItemId:D}");
        Instant(retraction.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(8));
        retraction.GetProperty("wallClockTime").ValueKind.Should().Be(JsonValueKind.Null);

        var edited = page.Row($"post:{world.EditedPostId:D}");
        edited.GetProperty("flags").GetProperty("edited").GetBoolean().Should().BeTrue();
        edited.GetProperty("text").GetString().Should().Be($"first posted {world.Marker}", "an edited post shows the text as first posted");

        page.Row($"post:{world.SetupPostId:D}").GetProperty("flags").GetProperty("setup").GetBoolean().Should().BeTrue();
        page.Row($"post:{world.ParticipantPostId:D}").GetProperty("flags").GetProperty("setup").GetBoolean().Should().BeFalse();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-5: pre-start rule; wall clock is never passed off as scenario time (COR-053)
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task PreStart_FollowsFirstLiveAt_AndScenarioTimeIsAlwaysTheStoredScenarioInstant()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        bool PreStart(string id) => page.Row(id).GetProperty("flags").GetProperty("preStart").GetBoolean();

        PreStart($"post:{world.ParticipantPostId:D}").Should().BeTrue("wall minute 1 is before first go-live (minute 3.5)");
        PreStart($"post:{world.SetupPostId:D}").Should().BeTrue();
        PreStart($"post:{world.EditedPostId:D}").Should().BeFalse("wall minute 4 is after first go-live");
        PreStart($"inject_fired:{world.InjectItemId:D}").Should().BeFalse("wall minute 14 is after first go-live");
        PreStart($"takedown:{world.TakenDownPostId:D}").Should().BeFalse("a row with no wall clock is never pre-start (documented limit)");
        PreStart($"alert_issued:{world.ClearedAlertId:D}").Should().BeFalse();
        PreStart($"inject_fired:{world.DeletedInjectItemId:D}").Should().BeFalse();

        // Scenario and wall instants are years apart in the seed, so a copied wall clock cannot pass for scenario time.
        foreach (var item in page.Items)
        {
            var scenario = Instant(item.GetProperty("scenarioTime"));
            scenario.Year.Should().BeLessThan(2030 + 10).And.BeGreaterThan(2030, $"{item.GetProperty("id")} carries its scenario instant");
            if (item.GetProperty("wallClockTime").ValueKind != JsonValueKind.Null)
            {
                Instant(item.GetProperty("wallClockTime")).Should().NotBe(scenario);
            }
        }

        var participant = page.Row($"post:{world.ParticipantPostId:D}");
        Instant(participant.GetProperty("scenarioTime")).Should().Be(TimelineWorld.ScenarioStart.AddMinutes(1));
        participant.GetProperty("scenarioTime").GetString().Should().EndWith("-04:00", "scenario time is written in the exercise zone (EDT in September)");
        Instant(participant.GetProperty("wallClockTime")).Should().Be(TimelineWorld.WallStart.AddMinutes(1));

        // An exercise that never went live: every row is pre-start, including rows without a wall clock.
        var never = await _seed.WorldAsync(neverLive: true);
        using var neverClient = factory.Client(never.Host, never.EvaluatorToken);
        var neverPage = TimelinePage.Parse(await neverClient.GetStringAsync(Route));
        neverPage.Items.Should().NotBeEmpty();
        neverPage.Items.Should().OnlyContain(item => item.GetProperty("flags").GetProperty("preStart").GetBoolean());
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-6: paging never splits a same-scenario-time group
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Paging_ReturnsEveryRowExactlyOnce_AcrossATieGroupLargerThanTheLimit()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, staffUserId) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var personaId = Guid.NewGuid();
        var freeze = TimelineWorld.ScenarioStart.AddMinutes(30);

        await _seed.AddAsync(exerciseId, db =>
        {
            // 25 posts at ONE scenario instant (as after Freeze), some sharing a wall clock too, scrambled on insert.
            for (var i = 0; i < 25; i++)
            {
                var post = TimelineSeeder.Post(exerciseId, personaId, 30, $"frozen {i}", "participant", string.Empty);
                post.CreatedWallClock = TimelineWorld.WallStart.AddSeconds(i % 4);
                db.Posts.Add(post);
            }

            // Takedowns and alerts (no wall clock) in the same instant: null wall sorts first inside the group.
            for (var i = 0; i < 3; i++)
            {
                var post = TimelineSeeder.Post(exerciseId, personaId, 10 + i, $"later down {i}", "participant", string.Empty);
                post.DeletedAt = freeze;
                db.Posts.Add(post);
                db.ChannelAlerts.Add(TimelineSeeder.Alert(exerciseId, $"frozen alert {i}", ChannelVocabulary.SeverityInfo, 30, staffUserId));
            }

            for (var i = 0; i < 6; i++)
            {
                db.Posts.Add(TimelineSeeder.Post(exerciseId, personaId, 40 + i, $"after {i}", "participant", string.Empty));
                db.Posts.Add(TimelineSeeder.Post(exerciseId, personaId, 20 - i, $"before {i}", "participant", string.Empty));
            }
        });

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);

        var all = TimelinePage.Parse(await client.GetStringAsync($"{Route}?limit=500"));
        all.Items.Should().HaveCount(25 + 3 + 3 + 3 + 12);
        all.NextBefore.Should().BeNull();
        all.Ids.Should().Equal(SortedIds(all.Items));

        foreach (var limit in new[] { 1, 4, 7, 26 })
        {
            var collected = new List<string>();
            string? cursor = null;
            var pages = 0;
            do
            {
                var page = TimelinePage.Parse(await client.GetStringAsync(
                    $"{Route}?limit={limit}" + (cursor is null ? string.Empty : $"&before={Uri.EscapeDataString(cursor)}")));
                page.Items.Count.Should().BeLessThanOrEqualTo(limit);
                if (page.NextBefore is not null)
                {
                    page.Items.Should().HaveCount(limit, "a page with a next cursor is full");
                }

                collected.AddRange(page.Ids);
                cursor = page.NextBefore;
                (++pages).Should().BeLessThan(200, "paging terminates");
            }
            while (cursor is not null);

            collected.Should().Equal(all.Ids, $"limit {limit}: every row exactly once, in order");
        }
    }

    [RequiresDockerFact]
    public async Task DuringAFreeze_ATakedownInTheNewestInstant_LandsOnTheFirstPage_AndPagingStillReturnsEveryRowOnce()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, staffUserId) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var personaId = Guid.NewGuid();
        var freeze = TimelineWorld.ScenarioStart.AddMinutes(50);
        Guid takenDownId = Guid.Empty;
        Guid alertId = Guid.Empty;

        await _seed.AddAsync(exerciseId, db =>
        {
            // The clock is frozen at minute 50: 12 posts land in that one instant, the newest instant of the exercise.
            for (var i = 0; i < 12; i++)
            {
                var post = TimelineSeeder.Post(exerciseId, personaId, 50, $"frozen {i}", "participant", string.Empty);
                post.CreatedWallClock = TimelineWorld.WallStart.AddMinutes(60 + i);
                db.Posts.Add(post);
            }

            // Then a controller takes down an older post and raises an alert, both stamped with the frozen instant.
            var older = TimelineSeeder.Post(exerciseId, personaId, 5, "older post, taken down during the freeze", "participant", string.Empty);
            older.DeletedAt = freeze;
            takenDownId = older.Id;
            db.Posts.Add(older);
            var alert = TimelineSeeder.Alert(exerciseId, "frozen alert", ChannelVocabulary.SeverityEmergency, 50, staffUserId);
            alertId = alert.Id;
            db.ChannelAlerts.Add(alert);
        });

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);

        var first = TimelinePage.Parse(await client.GetStringAsync($"{Route}?limit=5"));
        first.Ids.Take(2).Should().BeEquivalentTo(
            [$"takedown:{takenDownId:D}", $"alert_issued:{alertId:D}"],
            "rows without a wall clock are the newest of their instant, so a newest-page poll sees the takedown and the alert");
        first.NextBefore.Should().NotBeNull("the frozen instant alone holds 14 rows");

        var collected = new List<string>(first.Ids);
        var cursor = first.NextBefore;
        while (cursor is not null)
        {
            var page = TimelinePage.Parse(await client.GetStringAsync($"{Route}?limit=5&before={Uri.EscapeDataString(cursor)}"));
            collected.AddRange(page.Ids);
            cursor = page.NextBefore;
        }

        var all = TimelinePage.Parse(await client.GetStringAsync($"{Route}?limit=500"));
        all.Items.Should().HaveCount(15, "12 frozen posts, the takedown, the alert and the older post itself");
        all.Ids.Should().Equal(SortedIds(all.Items));
        collected.Should().Equal(all.Ids, "every row exactly once, in order, across the frozen tie group");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // AC-7: noise switch, filters, 400s
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task NoiseAndBackgroundContent_AreHiddenUnlessIncludeNoise()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);

        var hidden = TimelinePage.Parse(await client.GetStringAsync(Route));
        hidden.Has($"post:{world.NoisePostId:D}").Should().BeFalse();
        hidden.Has($"takedown:{world.NoisePostId:D}").Should().BeFalse("a noise post's takedown follows the switch");
        hidden.Has($"content_published:{world.BackgroundItemId:D}").Should().BeFalse("background content follows the switch");

        var shown = TimelinePage.Parse(await client.GetStringAsync($"{Route}?includeNoise=true"));
        shown.Row($"post:{world.NoisePostId:D}").GetProperty("origin").GetString().Should().Be("noise");
        shown.Row($"post:{world.NoisePostId:D}").GetProperty("actingHumanName").ValueKind.Should().Be(JsonValueKind.Null);
        shown.Has($"takedown:{world.NoisePostId:D}").Should().BeTrue();
        shown.Has($"content_published:{world.BackgroundItemId:D}").Should().BeTrue();
        shown.Items.Should().HaveCount(hidden.Items.Count + 3);

        TimelinePage.Parse(await client.GetStringAsync($"{Route}?origin=noise")).Items.Should().BeEmpty(
            "noise is listed only with includeNoise=true; the origin filter narrows, it does not widen");
        TimelinePage.Parse(await client.GetStringAsync($"{Route}?origin=noise&includeNoise=true")).Ids.Should().BeEquivalentTo(
            [$"post:{world.NoisePostId:D}", $"takedown:{world.NoisePostId:D}"]);
    }

    [RequiresDockerFact]
    public async Task Filters_NarrowByChannelOriginSearchAndInclusiveScenarioBounds()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);

        async Task<TimelinePage> Read(string query) => TimelinePage.Parse(await client.GetStringAsync(Route + query));

        (await Read("?channel=news")).Items.Should().HaveCount(4).And.OnlyContain(item => item.GetProperty("channel").GetString() == "news");
        (await Read("?channel=weather&channel=system")).Items.Select(item => item.GetProperty("channel").GetString()).Distinct()
            .Should().BeEquivalentTo(["weather", "system"]);
        (await Read("?origin=participant")).Ids.Should().BeEquivalentTo(
            [$"post:{world.ParticipantPostId:D}", $"post:{world.EditedPostId:D}"]);
        (await Read("?origin=inject")).Items.Should().HaveCount(2).And.OnlyContain(item => item.GetProperty("kind").GetString() == "inject_fired");
        (await Read("?origin=engine")).Ids.Should().BeEquivalentTo([$"post:{world.EnginePostId:D}"]);

        // q: text, actor name, handle; an edited post also matches on its text as first posted.
        (await Read($"?q=update note {world.Marker}")).Ids.Should().BeEquivalentTo([$"content_revised:{world.VisibleRevisionId:D}"]);
        (await Read($"?q=first posted {world.Marker}")).Ids.Should().BeEquivalentTo([$"post:{world.EditedPostId:D}"]);
        (await Read($"?q=@h_{world.Marker}")).Items.Should().HaveCount(7, "the persona's six posts and the takedown");
        (await Read($"?q=Outlet {world.Marker}")).Items.Should().HaveCount(4, "the outlet's two publishes, one revision and one retraction");
        (await Read("?q=EMERGENCY")).Ids.Should().BeEquivalentTo(
            [$"alert_issued:{world.ClearedAlertId:D}", $"alert_cleared:{world.ClearedAlertId:D}"], "case-insensitive, on the alert label");
        (await Read($"?q=INJ-{world.Marker}")).Ids.Should().BeEquivalentTo([$"inject_fired:{world.InjectItemId:D}"]);
        (await Read($"?q=Inject INJ-{world.Marker}")).Ids.Should().BeEquivalentTo(
            [$"inject_fired:{world.InjectItemId:D}"], "q matches the whole inject actor name");

        // from / to are inclusive scenario-time bounds.
        var from = Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddMinutes(6).ToString("O"));
        var to = Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddMinutes(8).ToString("O"));
        (await Read($"?from={from}&to={to}")).Ids.Should().BeEquivalentTo(
            [$"content_published:{world.PublishedItemId:D}", $"content_published:{world.RetractedItemId:D}", $"content_retracted:{world.RetractedItemId:D}"]);
    }

    [RequiresDockerFact]
    public async Task OutOfRangeLimit_BadCursor_AndUnknownFilterValues_Are400_WithNoRowData()
    {
        var world = await _seed.WorldAsync();
        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(world.Host, world.EvaluatorToken);

        foreach (var query in new[]
        {
            "?limit=0", "?limit=501", "?limit=-1", "?limit=abc", "?limit=1&limit=2",
            "?before=not-a-cursor", "?before=", "?channel=tv", "?channel=News", "?origin=controller", "?origin=controller-as-persona",
            "?includeNoise=maybe", $"?q={new string('x', 101)}", "?from=yesterday",
            $"?from={Uri.EscapeDataString(TimelineWorld.ScenarioStart.AddMinutes(9).ToString("O"))}&to={Uri.EscapeDataString(TimelineWorld.ScenarioStart.ToString("O"))}",
        })
        {
            var response = await client.GetAsync(Route + query);
            response.StatusCode.Should().Be(HttpStatusCode.BadRequest, query);
            response.Headers.CacheControl?.NoStore.Should().BeTrue();
            (await response.Content.ReadAsStringAsync()).Should().NotContain(world.Marker, query);
        }

        (await client.GetAsync($"{Route}?limit=500")).StatusCode.Should().Be(HttpStatusCode.OK, "500 is the cap, inclusive");
        (await client.GetAsync($"{Route}?q={new string('x', 100)}")).StatusCode.Should().Be(HttpStatusCode.OK);
        var two = TimelinePage.Parse(await client.GetStringAsync($"{Route}?limit=2"));
        two.Items.Should().HaveCount(2);
        two.NextBefore.Should().NotBeNull();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Manual check from the story: one first page against about 50k posts.
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task FirstPage_Over50kPosts_IsTimed()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        await _seed.BulkPostsAsync(exerciseId, 50_000);

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        (await client.GetAsync($"{Route}?limit=1")).StatusCode.Should().Be(HttpStatusCode.OK, "warm-up");

        var timings = new List<long>();
        TimelinePage? page = null;
        for (var run = 0; run < 3; run++)
        {
            var watch = Stopwatch.StartNew();
            page = TimelinePage.Parse(await client.GetStringAsync(Route));
            watch.Stop();
            timings.Add(watch.ElapsedMilliseconds);
        }

        var q = Stopwatch.StartNew();
        await client.GetStringAsync($"{Route}?q=bulk");
        q.Stop();

        _output.WriteLine(
            $"50,000 posts: first page (200 rows) in {string.Join(" / ", timings)} ms; with q=bulk {q.ElapsedMilliseconds} ms.");
        page!.Items.Should().HaveCount(TimelineQuery.DefaultLimit);
        page.NextBefore.Should().NotBeNull();
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Cold review folds: alert end rows, setup-history removals, inject wall clock, acting human per action.
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task AnExpiredAlert_KeepsOneStableRow_AcrossTheRealExpirySweep_AndAStaffClearStaysCleared()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, staffUserId) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var lapsing = TimelineSeeder.Alert(exerciseId, "lapsing alert", ChannelVocabulary.SeverityAdvisory, 10, staffUserId);
        lapsing.ExpiresScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(13);
        var clearedEarly = TimelineSeeder.Alert(exerciseId, "cleared early", ChannelVocabulary.SeverityInfo, 10, staffUserId);
        clearedEarly.ExpiresScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(30);
        clearedEarly.ClearedScenarioTime = TimelineWorld.ScenarioStart.AddMinutes(12);
        await _seed.AddAsync(exerciseId, db => db.ChannelAlerts.AddRange(lapsing, clearedEarly));

        // The host's own sweeper waits one interval before its first sweep; an hour keeps it out of this test, so the read
        // below is deterministically the lapsed-but-unswept state.
        using var factory = new TimelineApiFactory(
            _seed.ConnectionString,
            services => services.PostConfigure<ChannelAlertOptions>(options => options.SweepInterval = TimeSpan.FromHours(1)));
        using var client = factory.Client(host, token);
        var ends = new[]
        {
            $"alert_expired:{lapsing.Id:D}", $"alert_cleared:{lapsing.Id:D}",
            $"alert_expired:{clearedEarly.Id:D}", $"alert_cleared:{clearedEarly.Id:D}",
        };
        List<string> EndRows(TimelinePage page) => page.Ids.Where(ends.Contains).ToList();

        // Before the sweep: the lapsed alert is not cleared (ClearedScenarioTime null, ExpiresScenarioTime <= now).
        var before = TimelinePage.Parse(await client.GetStringAsync(Route));
        EndRows(before).Should().BeEquivalentTo([$"alert_expired:{lapsing.Id:D}", $"alert_cleared:{clearedEarly.Id:D}"]);
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = exerciseId;
            (await scope.ServiceProvider.GetRequiredService<PulseDbContext>().ChannelAlerts.AsNoTracking()
                .SingleAsync(alert => alert.Id == lapsing.Id)).ClearedScenarioTime.Should().BeNull(
                    "the read above must have seen the unswept state; if the host's sweeper won the race this test proves nothing");
        }

        // The real sweep, in the exercise's own scope, exactly as AlertExpirySweeper runs it.
        await using (var scope = factory.Services.CreateAsyncScope())
        {
            ((ExerciseContext)scope.ServiceProvider.GetRequiredService<IExerciseContext>()).CurrentExerciseId = exerciseId;
            await scope.ServiceProvider.GetRequiredService<AlertService>().ExpireDueAsync();
            var swept = await scope.ServiceProvider.GetRequiredService<PulseDbContext>().ChannelAlerts.AsNoTracking()
                .SingleAsync(alert => alert.Id == lapsing.Id);
            swept.ClearedScenarioTime.Should().Be(lapsing.ExpiresScenarioTime, "the sweep stamps the clear AT the expiry instant");
        }

        var after = TimelinePage.Parse(await client.GetStringAsync(Route));
        EndRows(after).Should().Equal(EndRows(before), "the lapse keeps its kind and id after the sweep; a client never holds both");
        Instant(after.Row($"alert_expired:{lapsing.Id:D}").GetProperty("scenarioTime")).Should().Be(lapsing.ExpiresScenarioTime!.Value);
        after.Row($"alert_cleared:{clearedEarly.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "a staff clear persists no clearer on the alert (only in telemetry, which the timeline never reads)");
    }

    [RequiresDockerFact]
    public async Task ASetupPostRemovedDuringPrep_IsListedAsASetupTakedown_LikeATakedownOfASetupPostDuringTheExercise()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var personaId = Guid.NewGuid();
        var removed = TimelineSeeder.Post(exerciseId, personaId, -600, "removed in prep", TimelineVocabulary.StoredControllerAsPersona, string.Empty);
        removed.IsSetupContent = true;
        removed.DeletedAt = removed.CreatedScenarioTime; // as PersonaHistoryService's remove stamps it
        var takenDown = TimelineSeeder.Post(exerciseId, personaId, -500, "taken down live", TimelineVocabulary.StoredControllerAsPersona, string.Empty);
        takenDown.IsSetupContent = true;
        takenDown.DeletedAt = TimelineWorld.ScenarioStart.AddMinutes(20);
        await _seed.AddAsync(exerciseId, db => db.Posts.AddRange(removed, takenDown));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        // No stored marker tells a prep removal from a real takedown (a takedown with no clock loaded stores the post's own
        // time too), so neither is hidden: both show the post and its takedown, flagged setup.
        page.Ids.Should().BeEquivalentTo(
            [$"post:{removed.Id:D}", $"takedown:{removed.Id:D}", $"post:{takenDown.Id:D}", $"takedown:{takenDown.Id:D}"]);
        page.Items.Should().OnlyContain(item => item.GetProperty("flags").GetProperty("setup").GetBoolean(), "every row is setup content");
        page.Row($"post:{removed.Id:D}").GetProperty("flags").GetProperty("takenDown").GetBoolean().Should().BeTrue();
        Instant(page.Row($"takedown:{removed.Id:D}").GetProperty("scenarioTime")).Should().Be(removed.CreatedScenarioTime);
    }

    [RequiresDockerFact]
    public async Task InjectFired_WallClockIsTheFirstRelease_ElseTheEarliestChildPost()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, staffUserId) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var personaId = Guid.NewGuid();
        var released = TimelineSeeder.Inject(exerciseId, "released", "INJ-1", 30, staffUserId, personaId, wall: TimelineWorld.WallStart.AddMinutes(31));
        released.ReleasedAt = TimelineWorld.WallStart.AddMinutes(30);
        var legacy = TimelineSeeder.Inject(exerciseId, "no release stamp", "INJ-2", 40, staffUserId, personaId, wall: TimelineWorld.WallStart.AddMinutes(41));
        await _seed.AddAsync(exerciseId, db => db.InjectItems.AddRange(released, legacy));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        Instant(page.Row($"inject_fired:{released.Id:D}").GetProperty("wallClockTime")).Should().Be(
            TimelineWorld.WallStart.AddMinutes(30), "ReleasedAt, stamped with FiredScenarioTime, not the later child post");
        Instant(page.Row($"inject_fired:{legacy.Id:D}").GetProperty("wallClockTime")).Should().Be(
            TimelineWorld.WallStart.AddMinutes(41), "no release stamp: the earliest child post's wall clock");
    }

    [RequiresDockerFact]
    public async Task AVisibleRevisionOfAnEngineItem_NamesTheControllerWhoMadeIt_WhileAnEnginePostNamesNobody()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        var (_, controllerId) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Controller)], "Reviser Ruth");
        var outlet = TimelineSeeder.NewsOutlet(exerciseId, "rev");
        var item = TimelineSeeder.Item(outlet, "engine-item", ChannelVocabulary.StatusPublished, 6, "engine headline", controllerId);
        item.Origin = ChannelVocabulary.OriginEngine;
        var revision = TimelineSeeder.Revision(item, 1, ChannelVocabulary.RevisionUpdate, "controller update", visible: true, minute: 9, controllerId);
        var enginePost = TimelineSeeder.Post(exerciseId, Guid.NewGuid(), 7, "engine post", "engine", controllerId.ToString());
        await _seed.AddAsync(exerciseId, db =>
        {
            db.Outlets.Add(outlet);
            db.ContentItems.Add(item);
            db.ContentItemRevisions.Add(revision);
            db.Posts.Add(enginePost);
        });

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        var revised = page.Row($"content_revised:{revision.Id:D}");
        revised.GetProperty("origin").GetString().Should().Be("engine", "the row keeps the item's origin");
        revised.GetProperty("actingHumanName").GetString().Should().Be("Reviser Ruth", "the revision is the controller's own action");
        page.Row($"content_published:{item.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(JsonValueKind.Null);
        page.Row($"post:{enginePost.Id:D}").GetProperty("actingHumanName").ValueKind.Should().Be(
            JsonValueKind.Null, "an engine post names no human, even with an acting-human id stored");
    }

    [RequiresDockerFact]
    public async Task AnUnresolvableStoredZone_IsSentAsUtc_MatchingTheOffsets()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync(timeZone: "Nowhere/Atlantis");
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        await _seed.AddAsync(exerciseId, db => db.Posts.Add(
            TimelineSeeder.Post(exerciseId, Guid.NewGuid(), 5, "zone check", "participant", string.Empty)));

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        var page = TimelinePage.Parse(await client.GetStringAsync(Route));

        page.TimeZone.Should().Be("UTC", "the offsets fall back to UTC, so the zone name must say so too");
        page.Items.Should().ContainSingle().Which.GetProperty("scenarioTime").GetString().Should().EndWith("+00:00");
    }

    // ---------------------------------------------------------------------------------------------------------------
    // Gate 1 W-001: a long freeze puts every row in one scenario instant.
    // ---------------------------------------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task TenThousandPostsInOneScenarioInstant_FirstPageAndALaterPage_AreTimed()
    {
        var (exerciseId, host) = await _seed.ExerciseAsync();
        var (token, _) = await _seed.StaffAsync(exerciseId, [(exerciseId, EnrollmentRoles.Evaluator)]);
        await _seed.BulkPostsAsync(exerciseId, 10_000, scenarioSpreadSeconds: 1);

        using var factory = new TimelineApiFactory(_seed.ConnectionString);
        using var client = factory.Client(host, token);
        (await client.GetAsync($"{Route}?limit=1")).StatusCode.Should().Be(HttpStatusCode.OK, "warm-up");

        var firstTimings = new List<long>();
        TimelinePage? first = null;
        for (var run = 0; run < 3; run++)
        {
            var watch = Stopwatch.StartNew();
            first = TimelinePage.Parse(await client.GetStringAsync(Route));
            watch.Stop();
            firstTimings.Add(watch.ElapsedMilliseconds);
        }

        // Walk 10 pages in, then time the next page (a poll deep inside the frozen group).
        var cursor = first!.NextBefore;
        for (var page = 0; page < 10; page++)
        {
            cursor = TimelinePage.Parse(await client.GetStringAsync($"{Route}?before={Uri.EscapeDataString(cursor!)}")).NextBefore;
        }

        var laterTimings = new List<long>();
        TimelinePage? later = null;
        for (var run = 0; run < 3; run++)
        {
            var watch = Stopwatch.StartNew();
            later = TimelinePage.Parse(await client.GetStringAsync($"{Route}?before={Uri.EscapeDataString(cursor!)}"));
            watch.Stop();
            laterTimings.Add(watch.ElapsedMilliseconds);
        }

        _output.WriteLine(
            $"10,000 posts in one scenario instant: first page (200 rows) in {string.Join(" / ", firstTimings)} ms; "
            + $"page 12 in {string.Join(" / ", laterTimings)} ms.");

        first.Items.Should().HaveCount(TimelineQuery.DefaultLimit);
        first.Ids.Should().Equal(SortedIds(first.Items));
        later!.Items.Should().HaveCount(TimelineQuery.DefaultLimit);
        later.Ids.Should().Equal(SortedIds(later.Items));
        Instant(later.Items[0].GetProperty("wallClockTime")).Should().BeBefore(
            Instant(first.Items[^1].GetProperty("wallClockTime")), "page 12 continues strictly after page 1, wall clock descending");
    }

    private static void AssertNoTraceOf(TimelineWorld other, string body, string because)
    {
        foreach (var secret in other.Secrets())
        {
            body.Should().NotContain(secret, $"exercise B's response ({because}) must carry nothing of exercise A");
        }
    }

    private static DateTimeOffset Instant(JsonElement element) =>
        DateTimeOffset.Parse(element.GetString()!, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind);

    private static List<string> SortedIds(IEnumerable<JsonElement> items) => items
        .Select(item => new TimelineKey(
            Instant(item.GetProperty("scenarioTime")).UtcTicks,
            item.GetProperty("wallClockTime").ValueKind == JsonValueKind.Null ? null : Instant(item.GetProperty("wallClockTime")).UtcTicks,
            item.GetProperty("id").GetString()!))
        .OrderBy(key => key, TimelineCursor.NewestFirst)
        .Select(key => key.Id)
        .ToList();
}
