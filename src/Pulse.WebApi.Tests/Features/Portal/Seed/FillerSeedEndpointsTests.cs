namespace Pulse.WebApi.Tests.Features.Portal.Seed;

using System;
using System.Linq;
using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Portal.Seed;
using Pulse.WebApi.Tests.Data;
using Xunit;

/// <summary>
/// <c>POST /api/portal/filler/seed</c> over HTTP (exercise-portal story 21, #784), real SQL, the REAL publish funnel and
/// article kind: the pack is created through the funnel as controller-origin background articles, the first few published
/// and the rest scheduled at spread scenario times; repeat and concurrent calls never duplicate; edits, retractions and
/// deletions survive a re-seed; the seed in A never reaches B; participants never see the staff-only tag.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class FillerSeedEndpointsTests
{
    private static readonly int PackSize = FillerPack.Current.Items.Count;

    private static readonly int ScheduledCount = PackSize - FillerSeedService.PublishNowCount;

    private readonly MsSqlContainerFixture _fixture;

    public FillerSeedEndpointsTests(MsSqlContainerFixture fixture)
    {
        _fixture = fixture;
    }

    // ---- AC "Seed action" ------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Seed_CreatesThePackThroughTheFunnel_AsControllerBackgroundArticles()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.EnumerateObject().Select(p => p.Name).Should().Equal(["created", "skipped", "published", "scheduled"], "the frozen contract");
        body.GetProperty("created").GetInt32().Should().Be(PackSize);
        body.GetProperty("skipped").GetInt32().Should().Be(0);
        body.GetProperty("published").GetInt32().Should().Be(FillerSeedService.PublishNowCount);
        body.GetProperty("scheduled").GetInt32().Should().Be(ScheduledCount);

        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Select(i => i.ExternalRef).Should().BeEquivalentTo(FillerPack.Current.Items.Select(i => i.Ref));
        items.Should().OnlyContain(i => i.ExternalSource == "pulse-filler-v1");
        items.Should().OnlyContain(i => i.Background, "every pack article is tagged background (PRT-031)");
        items.Should().OnlyContain(i => i.Origin == "controller" && i.ActingHumanId == seeded.StaffUserId.ToString());
        items.Should().OnlyContain(i => i.ChannelId == "news" && i.Kind == "article");
        items.Should().OnlyContain(i => i.PairedPostId == null && i.AlertId == null, "a starter story never cross-posts or raises an alert");
        var emptyOptions = PublishOptionsResolver.Serialize(new PublishOptions());
        items.Where(i => i.Status == "scheduled").Should().OnlyContain(
            i => i.PublishOptionsJson == emptyOptions,
            "each schedule persists the explicitly empty options, so the runner's replay never cross-posts or raises an alert");
        var replayed = PublishOptionsResolver.Deserialize(emptyOptions);
        replayed.Should().NotBeNull();
        replayed!.PairedPost.Should().BeNull();
        replayed.Alert.Should().BeNull();
        items.Count(i => i.Status == "published").Should().Be(FillerSeedService.PublishNowCount);
        items.Count(i => i.Status == "scheduled").Should().Be(ScheduledCount);
    }

    [RequiresDockerFact]
    public async Task Seed_PublishesTheFirstItemsNow_AndSpreadsTheRestHourlyInScenarioTime()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        var byRef = (await host.ItemsAsync(seeded.ExerciseId)).ToDictionary(i => i.ExternalRef!);
        var start = FillerSeedTestHost.ScenarioStart;
        for (var index = 0; index < PackSize; index++)
        {
            var item = byRef[FillerPack.Current.Items[index].Ref];
            if (index < FillerSeedService.PublishNowCount)
            {
                item.Status.Should().Be("published");
                item.PublishedScenarioTime.Should().Be(start, "published at the exercise's scenario now, never the wall clock (COR-053)");
            }
            else
            {
                item.Status.Should().Be("scheduled");
                item.ScheduledScenarioTime.Should().Be(
                    start + TimeSpan.FromHours(index - FillerSeedService.PublishNowCount + 1),
                    "item {0} is scheduled one scenario hour after the previous one",
                    index);
            }
        }
    }

    [RequiresDockerFact]
    public async Task Seed_UsesThePortalCityName_OrStaysPlaceNeutral_AndSanitizesTheBody()
    {
        await using var host = await StartAsync();
        var named = await host.SeedExerciseAsync();
        var neutral = await host.SeedExerciseAsync();
        await host.SetCityNameAsync(named.ExerciseId, "Fairhaven & Co");

        host.ActAs(named.ExerciseId, named.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);
        host.ActAs(neutral.ExerciseId, neutral.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        var garden = (await host.ItemsAsync(named.ExerciseId)).Single(i => i.ExternalRef == "community-garden-plots");
        garden.BodyHtml.Should().Contain("across Fairhaven &amp; Co", "the city name is plain text, encoded into the body");
        var plain = (await host.ItemsAsync(neutral.ExerciseId)).Single(i => i.ExternalRef == "community-garden-plots");
        plain.BodyHtml.Should().Contain("across town");
        (await host.ItemsAsync(neutral.ExerciseId)).Should().OnlyContain(
            i => !i.BodyHtml.Contains("{{", StringComparison.Ordinal) && !i.BodyHtml.Contains("<script", StringComparison.OrdinalIgnoreCase));
    }

    [RequiresDockerFact]
    public async Task NewsChannelOff_StillSeeds_SoThePackIsReadyWhenNewsIsTurnedOn()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync(enabledChannels: "social,portal,press,weather");
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.OK);
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(PackSize);
    }

    [RequiresDockerFact]
    public async Task Seed_InStagedWithTheClockNotStarted_StillSeeds_CountingFromWhereTheClockWillStart()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync(startClock: false, status: "staged");
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        AssertSpreadFrom(await host.ItemsAsync(seeded.ExerciseId), host.Time.GetUtcNow(), "nothing stored and the clock unstarted: the cold-start instant");
    }

    [RequiresDockerFact]
    public async Task Seed_WithAStoredScenarioTimeAndTheClockNotStarted_CountsFromTheStoredInstant()
    {
        var stored = new DateTimeOffset(2031, 3, 10, 6, 30, 0, TimeSpan.Zero);
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync(startClock: false, status: "staged", storedScenarioTime: stored);
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        AssertSpreadFrom(await host.ItemsAsync(seeded.ExerciseId), stored, "the stored scenario instant, never the wall clock");
    }

    [RequiresDockerFact]
    public async Task NoNewsOutlet_Is409WithAReadableDetail_AndWritesNothing()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync(withNewsOutlet: false);
        await host.AddOutletAsync(seeded.ExerciseId, "wire-room", "press"); // a press outlet is not a news outlet
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.Conflict);
        response.Content.Headers.ContentType!.MediaType.Should().Be("application/problem+json");
        (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString()
            .Should().Be(FillerSeedService.NoNewsOutletMessage);
        (await host.ItemsAsync(seeded.ExerciseId)).Should().BeEmpty();
    }

    [RequiresDockerFact]
    public async Task PlannerMaySeedInBuildOnly_EvaluatorAndParticipantAreRefused_AndWriteNothing()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        var evaluator = await host.AddStaffAsync(seeded.ExerciseId, "evaluator");
        var planner = await host.AddStaffAsync(seeded.ExerciseId, "planner");

        host.ActAs(seeded.ExerciseId, evaluator);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        host.ActAs(seeded.ExerciseId, staffUserId: null);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await host.ItemsAsync(seeded.ExerciseId)).Should().BeEmpty();

        host.ActAs(seeded.ExerciseId, planner);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.Forbidden, "the exercise is live, so a controller adds them");
        (await host.ItemsAsync(seeded.ExerciseId)).Should().BeEmpty();

        var building = await host.SeedExerciseAsync(status: "build");
        host.ActAs(building.ExerciseId, await host.AddStaffAsync(building.ExerciseId, "planner"));
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK, "the planner sets the content up in build");
    }

    // ---- AC "Idempotent" -------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task SecondCall_CreatesNothing_AndNeverOverwritesAControllersEdit()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        await using (var db = host.Db(seeded.ExerciseId))
        {
            var edited = await db.ContentItems.SingleAsync(i => i.ExternalRef == "youth-chess-club");
            edited.Headline = "Edited by a controller";
            await db.SaveChangesAsync();
        }

        var again = await host.SeedAsync();

        again.StatusCode.Should().Be(HttpStatusCode.OK);
        var body = await again.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(0);
        body.GetProperty("skipped").GetInt32().Should().Be(PackSize);
        body.GetProperty("published").GetInt32().Should().Be(0);
        body.GetProperty("scheduled").GetInt32().Should().Be(0);
        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Single(i => i.ExternalRef == "youth-chess-club").Headline.Should().Be("Edited by a controller");
    }

    [RequiresDockerFact]
    public async Task TwoCallsAtOnce_NeverDuplicate_AndNeitherFails()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        // Both calls read "nothing claimed yet", then wait for each other at their first create, so both try to create the
        // same article at the same moment and one of them certainly loses the unique-index race.
        host.Faults.CreateBarrierParties = 2;
        var responses = await Task.WhenAll(host.SeedAsync(), host.SeedAsync());

        foreach (var response in responses)
        {
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        }

        var bodies = await Task.WhenAll(responses.Select(r => r.Content.ReadFromJsonAsync<JsonElement>()));
        bodies.Sum(b => b.GetProperty("created").GetInt32()).Should().Be(PackSize, "each pack article is created by exactly one call");
        bodies.Sum(b => b.GetProperty("skipped").GetInt32()).Should().Be(PackSize, "and is a skip for the other");
        bodies.Should().OnlyContain(b => b.GetProperty("published").GetInt32() + b.GetProperty("scheduled").GetInt32()
            == b.GetProperty("created").GetInt32());
        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Select(i => i.ExternalRef).Should().OnlyHaveUniqueItems();
        items.Should().OnlyContain(i => i.Status == "published" || i.Status == "scheduled", "no draft is left behind by the loser");
        host.Faults.RefusedCreates.Should().BeGreaterThan(0, "the lost-race path really ran: the funnel refused the loser's create");
        items.Count(i => i.Status == "published").Should().Be(FillerSeedService.PublishNowCount);
    }

    // ---- C1 (cold review): a stopped seed is finished by the next call, and only untouched drafts are resumed ----------

    [RequiresDockerFact]
    public async Task AStoppedSeed_IsFinishedByTheNextCall_WithTheLeadPublished_AndNothingDuplicated()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        host.Faults.FailPublishOnCall = 2; // the second lead article's publish is refused: it is left as a draft

        var stopped = await host.SeedAsync();

        stopped.StatusCode.Should().Be(HttpStatusCode.InternalServerError);
        stopped.Content.Headers.ContentType!.MediaType.Should().Be("application/problem+json");
        (await stopped.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("detail").GetString().Should().Be(FillerSeedService.FailedMessage);
        var afterStop = await host.ItemsAsync(seeded.ExerciseId);
        afterStop.Should().HaveCount(2, "articles are finished one at a time, so the seed stopped at the article in hand");
        afterStop.Count(i => i.Status == "published").Should().Be(1);
        afterStop.Should().ContainSingle(i => i.Status == "draft" && i.Version == 1, "only the refused article is a stranded draft");

        host.Faults.Disarm();
        var resumed = await host.SeedAsync();

        resumed.StatusCode.Should().Be(HttpStatusCode.OK, await resumed.Content.ReadAsStringAsync());
        var body = await resumed.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(PackSize - 1, "the stranded draft counts as created when it is finished");
        body.GetProperty("skipped").GetInt32().Should().Be(1, "the article the first call finished");
        body.GetProperty("published").GetInt32().Should().Be(FillerSeedService.PublishNowCount - 1);
        body.GetProperty("scheduled").GetInt32().Should().Be(ScheduledCount);

        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Select(i => i.ExternalRef).Should().OnlyHaveUniqueItems();
        items.Should().NotContain(i => i.Status == "draft", "no pack article is left as an untouched draft");
        items.Where(i => i.Status == "published").Select(i => i.ExternalRef).Should().BeEquivalentTo(
            FillerPack.Current.Items.Take(FillerSeedService.PublishNowCount).Select(i => i.Ref), "the four lead articles are live");
    }

    [RequiresDockerFact]
    public async Task AReSeed_NeverRepublishesADraftAControllerEdited_OrUnscheduled()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        host.Faults.FailScheduleOnCall = 1; // the first scheduled article (pack item 5) is left as a draft
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.InternalServerError);
        host.Faults.Disarm();

        var stranded = (await host.ItemsAsync(seeded.ExerciseId)).Single(i => i.Status == "draft");
        stranded.ExternalRef.Should().Be(FillerPack.Current.Items[FillerSeedService.PublishNowCount].Ref);
        var caller = new ContentCaller { Origin = "controller", ActingHumanId = seeded.StaffUserId.ToString() };
        await using (var scope = host.Services.CreateAsyncScope())
        {
            var funnel = scope.ServiceProvider.GetRequiredService<IContentPublishService>();
            var edit = new ContentWriteRequest
            {
                Kind = "article",
                OutletId = stranded.OutletId.ToString(),
                Headline = "Edited by a controller",
                BodyHtml = stranded.BodyHtml,
                Payload = new System.Text.Json.Nodes.JsonObject { ["storyType"] = "human_interest" },
                Background = true,
                Version = stranded.Version,
            };
            (await funnel.UpdateDraftAsync(stranded.Id, edit, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var second = await host.SeedAsync();

        second.StatusCode.Should().Be(HttpStatusCode.OK);
        (await second.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(ScheduledCount - 1);
        var edited = (await host.ItemsAsync(seeded.ExerciseId)).Single(i => i.Id == stranded.Id);
        edited.Status.Should().Be("draft", "an edited draft is the controller's, never resumed");
        edited.Headline.Should().Be("Edited by a controller");

        // A scheduled article a controller deliberately unschedules is a draft again, and stays one.
        var unscheduledId = (await host.ItemsAsync(seeded.ExerciseId)).First(i => i.Status == "scheduled").Id;
        await using (var scope = host.Services.CreateAsyncScope())
        {
            var funnel = scope.ServiceProvider.GetRequiredService<IContentPublishService>();
            (await funnel.UnscheduleAsync(unscheduledId, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var third = await host.SeedAsync();

        (await third.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(0);
        var unscheduled = (await host.ItemsAsync(seeded.ExerciseId)).Single(i => i.Id == unscheduledId);
        unscheduled.Status.Should().Be("draft", "unscheduling bumps the version, so the draft is never re-scheduled");
        unscheduled.Version.Should().BeGreaterThan(1);
        (await host.ItemsAsync(seeded.ExerciseId)).Should().HaveCount(PackSize);
    }

    [RequiresDockerFact]
    public async Task ALockVictimCreateOrPublish_IsRetried_AndTheSeedCompletes()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        host.Faults.ConflictOnCreateCall = 1;  // the first create loses a lock race, the ref is still free: retried
        host.Faults.ConflictOnPublishCall = 1; // so does the first publish: retried

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(PackSize);
        body.GetProperty("published").GetInt32().Should().Be(FillerSeedService.PublishNowCount);
        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Should().NotContain(i => i.Status == "draft");
    }

    [RequiresDockerFact]
    public async Task ACreateLostToAConcurrentSeed_IsASkip_AndTheDraftItLeavesIsFinishedLater()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        host.Faults.LoseRaceOnCreateCalls.Add(1); // the first article is claimed "by another seed" just as this one creates it

        var first = await host.SeedAsync();

        first.StatusCode.Should().Be(HttpStatusCode.OK, await first.Content.ReadAsStringAsync());
        var body = await first.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(PackSize - 1);
        body.GetProperty("skipped").GetInt32().Should().Be(1, "the loser of the unique-index race reports a skip, not a 500");
        (await host.ItemsAsync(seeded.ExerciseId)).Should().HaveCount(PackSize, "nothing is duplicated");

        host.Faults.Disarm();
        var second = await host.SeedAsync();

        (await second.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(
            1, "the other seed never finished its draft, so the next call does");
        (await host.ItemsAsync(seeded.ExerciseId)).Should().NotContain(i => i.Status == "draft");
    }

    [RequiresDockerFact]
    public async Task AStrandedDraftEditedDuringTheReSeed_IsSkipped_AndStaysTheControllersDraft()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        // Two articles are left as untouched drafts "by another seed": the first lead (processed first) and pack item 5.
        host.Faults.LoseRaceOnCreateCalls.Add(1);
        host.Faults.LoseRaceOnCreateCalls.Add(FillerSeedService.PublishNowCount + 1);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);
        host.Faults.Disarm();
        var drafts = (await host.ItemsAsync(seeded.ExerciseId)).Where(i => i.Status == "draft").ToList();
        drafts.Should().HaveCount(2);
        var later = drafts.Single(i => i.ExternalRef == FillerPack.Current.Items[FillerSeedService.PublishNowCount].Ref);

        // Both are untouched when the re-seed reads them. While it finishes the first, a controller edits the second.
        host.Faults.BeforePublishCall = 1;
        host.Faults.BeforePublish = () => EditAsync(host, seeded, later, "Edited mid-seed by a controller");

        var reseed = await host.SeedAsync();

        reseed.StatusCode.Should().Be(HttpStatusCode.OK, await reseed.Content.ReadAsStringAsync());
        var body = await reseed.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(1, "only the still-untouched lead draft is finished");
        body.GetProperty("skipped").GetInt32().Should().Be(PackSize - 1);
        var edited = (await host.ItemsAsync(seeded.ExerciseId)).Single(i => i.Id == later.Id);
        edited.Status.Should().Be("draft", "the draft was re-checked just before finishing it, and it is the controller's now");
        edited.Headline.Should().Be("Edited mid-seed by a controller");
    }

    [RequiresDockerFact]
    public async Task APublishAnotherCallerWins_IsASkip_NotACreateOrA500()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        host.Faults.PublishThenLoseOnCall = 1; // the first lead is published, but this call is told it lost the race

        var response = await host.SeedAsync();

        response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        var body = await response.Content.ReadFromJsonAsync<JsonElement>();
        body.GetProperty("created").GetInt32().Should().Be(PackSize - 1, "the article someone else finished is not this call's");
        body.GetProperty("skipped").GetInt32().Should().Be(1);
        body.GetProperty("published").GetInt32().Should().Be(FillerSeedService.PublishNowCount - 1);
        body.GetProperty("scheduled").GetInt32().Should().Be(ScheduledCount);
        var items = await host.ItemsAsync(seeded.ExerciseId);
        items.Should().HaveCount(PackSize);
        items.Count(i => i.Status == "published").Should().Be(FillerSeedService.PublishNowCount);
    }

    [RequiresDockerFact]
    public async Task TheLeadArticles_ArePublishedInReversePackOrder_SoTheFirstLeadsOnARunningClock()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        host.Broadcaster.Published.Select(p => p.Headline).Should().Equal(
            FillerPack.Current.Items.Take(FillerSeedService.PublishNowCount).Reverse().Select(i => i.Headline),
            "the pack's first article is published last, so it is the newest");
    }

    // ---- AC "Retire" -----------------------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task RetractedAndDeletedItems_AreNotResurrected()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        var items = await host.ItemsAsync(seeded.ExerciseId);
        var published = items.First(i => i.Status == "published");
        var scheduled = items.First(i => i.Status == "scheduled");
        await using (var scope = host.Services.CreateAsyncScope())
        {
            var funnel = scope.ServiceProvider.GetRequiredService<IContentPublishService>();
            var caller = new ContentCaller { Origin = "controller", ActingHumanId = seeded.StaffUserId.ToString() };
            (await funnel.RetractAsync(published.Id, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
            (await funnel.SoftDeleteAsync(scheduled.Id, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
        }

        var again = await host.SeedAsync();

        (await again.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(0);
        var after = await host.ItemsAsync(seeded.ExerciseId);
        after.Should().HaveCount(PackSize, "the ExternalRef stays claimed by the retracted and the deleted item");
        after.Single(i => i.Id == published.Id).Status.Should().Be("retracted");
        after.Single(i => i.Id == scheduled.Id).DeletedAt.Should().NotBeNull();
    }

    // ---- AC "Isolation and telemetry" ------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task SeedInA_NeverAppearsInB_ForStaffOrParticipants()
    {
        await using var host = await StartAsync();
        var a = await host.SeedExerciseAsync();
        var b = await host.SeedExerciseAsync();
        host.ActAs(a.ExerciseId, a.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        (await host.ItemsIgnoringFiltersAsync(b.ExerciseId)).Should().BeEmpty("nothing was written into B");
        (await host.ItemsIgnoringFiltersAsync(a.ExerciseId)).Should().HaveCount(PackSize, "the rows exist, in A");
        (await host.ContentEventsAsync(b.ExerciseId)).Should().BeEmpty();
        host.Broadcaster.Exercises.Should().OnlyContain(id => id == a.ExerciseId);

        host.ActAs(b.ExerciseId, staffUserId: null);
        var participantB = await host.GetAsync("/api/channels/news/content");
        participantB.StatusCode.Should().Be(HttpStatusCode.OK);
        (await participantB.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("items").GetArrayLength()
            .Should().Be(0, "a participant in B never sees A's starter stories");

        host.ActAs(null, staffUserId: null);
        (await host.GetAsync("/api/channels/news/content")).StatusCode.Should().Be(
            HttpStatusCode.NotFound, "an unresolved scope fails closed");

        // B seeds its own pack: A's claims do not count as B's skips.
        host.ActAs(b.ExerciseId, b.StaffUserId);
        var seedB = await host.SeedAsync();
        (await seedB.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("created").GetInt32().Should().Be(PackSize);
    }

    [RequiresDockerFact]
    public async Task EachPublishEmitsContentPublished_AndEachScheduleContentScheduled_WithTheStaffActor()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);

        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        var events = await host.ContentEventsAsync(seeded.ExerciseId);
        events.Count(e => e.EventType == "content_published").Should().Be(FillerSeedService.PublishNowCount);
        events.Count(e => e.EventType == "content_scheduled").Should().Be(ScheduledCount);
        events.Should().OnlyContain(e => e.Actor.Kind == "system" && e.Actor.ActingHumanId == seeded.StaffUserId.ToString());
        events.Should().OnlyContain(e => e.ScenarioTime == FillerSeedTestHost.ScenarioStart);
    }

    // ---- AC "Invisible tag (XC-002)" -------------------------------------------------------------------

    [RequiresDockerFact]
    public async Task Participants_SeeOrdinaryNews_WhileStaffSeeTheBackgroundTag()
    {
        await using var host = await StartAsync();
        var seeded = await host.SeedExerciseAsync();
        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        (await host.SeedAsync()).StatusCode.Should().Be(HttpStatusCode.OK);

        host.ActAs(seeded.ExerciseId, staffUserId: null);
        var list = await host.GetAsync("/api/channels/news/content");
        list.StatusCode.Should().Be(HttpStatusCode.OK);
        var raw = await list.Content.ReadAsStringAsync();
        using var document = JsonDocument.Parse(raw);
        var participantItems = document.RootElement.GetProperty("items").EnumerateArray().ToList();
        participantItems.Should().HaveCount(FillerSeedService.PublishNowCount, "only the published starter stories are live");
        participantItems.Select(i => i.GetProperty("headline").GetString()).Should().BeEquivalentTo(
            FillerPack.Current.Items.Take(FillerSeedService.PublishNowCount).Select(i => i.Headline),
            "the lead and the stories under it are the pack's first, calm articles");
        PropertyNames(document.RootElement).Should().NotIntersectWith(
            StaffOnlyKeys, "a participant read carries no staff-only field (XC-002)");
        foreach (var marker in new[] { "pulse-filler", "human_interest", "filler" })
        {
            raw.Should().NotContainEquivalentOf(marker, "nothing participant-visible marks or explains the starter stories");
        }

        var slug = participantItems[0].GetProperty("slug").GetString();
        var article = await host.GetAsync($"/api/channels/news/content/metro-desk-9/{slug}");
        article.StatusCode.Should().Be(HttpStatusCode.OK);
        var articleRaw = await article.Content.ReadAsStringAsync();
        using (var articleDocument = JsonDocument.Parse(articleRaw))
        {
            PropertyNames(articleDocument.RootElement).Should().NotIntersectWith(StaffOnlyKeys, "the article read is participant-safe too");
        }

        foreach (var marker in new[] { "pulse-filler", "human_interest", "filler" })
        {
            articleRaw.Should().NotContainEquivalentOf(marker);
        }

        host.ActAs(seeded.ExerciseId, seeded.StaffUserId);
        var id = (await host.ItemsAsync(seeded.ExerciseId)).First().Id;
        var staff = await host.Client.GetFromJsonAsync<JsonElement>($"/api/content-items/{id}");
        staff.GetProperty("background").GetBoolean().Should().BeTrue("staff views show the tag (F17), so E10 can separate signal from noise");
    }

    private static readonly string[] StaffOnlyKeys =
        ["background", "externalSource", "externalRef", "origin", "actingHumanId", "storyType", "status", "featuredRank", "createdWallClock"];

    private static System.Collections.Generic.IEnumerable<string> PropertyNames(JsonElement element) => element.ValueKind switch
    {
        JsonValueKind.Object => element.EnumerateObject().SelectMany(p => PropertyNames(p.Value).Prepend(p.Name)),
        JsonValueKind.Array => element.EnumerateArray().SelectMany(PropertyNames),
        _ => [],
    };

    private static async Task EditAsync(FillerSeedTestHost host, SeededExercise seeded, Pulse.WebApi.Data.Entities.ContentItem draft, string headline)
    {
        await using var scope = host.Services.CreateAsyncScope();
        var funnel = scope.ServiceProvider.GetRequiredService<ContentPublishService>();
        var edit = new ContentWriteRequest
        {
            Kind = "article",
            OutletId = draft.OutletId.ToString(),
            Headline = headline,
            BodyHtml = draft.BodyHtml,
            Payload = new System.Text.Json.Nodes.JsonObject { ["storyType"] = "human_interest" },
            Background = true,
            Version = draft.Version,
        };
        var caller = new ContentCaller { Origin = "controller", ActingHumanId = seeded.StaffUserId.ToString() };
        (await funnel.UpdateDraftAsync(draft.Id, edit, caller)).Outcome.Should().Be(ContentPublishOutcome.Ok);
    }

    private static void AssertSpreadFrom(System.Collections.Generic.IReadOnlyList<Pulse.WebApi.Data.Entities.ContentItem> items, DateTimeOffset start, string because)
    {
        var byRef = items.ToDictionary(i => i.ExternalRef!);
        for (var index = 0; index < PackSize; index++)
        {
            var item = byRef[FillerPack.Current.Items[index].Ref];
            if (index < FillerSeedService.PublishNowCount)
            {
                item.PublishedScenarioTime.Should().Be(start, because);
            }
            else
            {
                item.ScheduledScenarioTime.Should().Be(start + TimeSpan.FromHours(index - FillerSeedService.PublishNowCount + 1), because);
            }
        }
    }

    private Task<FillerSeedTestHost> StartAsync() => FillerSeedTestHost.StartAsync(_fixture.ConnectionString!);
}
