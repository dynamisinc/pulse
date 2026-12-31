namespace Pulse.WebApi.Tests.Features.CadenceLink;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.CadenceLink;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Injects.Import;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Evaluation;
using Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Tests.Features.Identity.RoleMatrix;
using Xunit;

/// <summary>
/// #529: the Cadence key end to end, on the REAL <c>Program</c> host over real SQL. Who can make a key, what the key opens
/// and stops opening, and what sending and firing do to the run sheet and the feed.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class CadenceLinkTests
{
    private const string Api = "/api/integrations/cadence";

    private readonly MsSqlContainerFixture _fixture;

    public CadenceLinkTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    // ---- the key ----

    [RequiresDockerFact]
    public async Task AController_MakesAKey_ThatOpensOnlyTheirExercise_AndIsStoredHashed()
    {
        await using var scene = await SceneAsync();

        var linked = await scene.Cadence.GetFromJsonAsync<JsonElement>(Api);
        linked.GetProperty("exerciseName").GetString().Should().Be($"Matrix Exercise {scene.World.ExerciseId:N}");

        await using var db = scene.Db();
        var row = await db.CadenceLinkKeys.SingleAsync();
        row.KeyHash.Should().NotBe(scene.Key);
        row.CreatedByStaffUserId.Should().Be(scene.World.PersonOf(MatrixRole.Controller));
        row.LastUsedAt.Should().NotBeNull();

        var status = await scene.Controller.GetFromJsonAsync<JsonElement>(CadenceLinkEndpoints.StaffRoute);
        status.GetProperty("linked").GetBoolean().Should().BeTrue();
        status.GetRawText().Should().NotContain(scene.Key).And.NotContain(row.KeyHash);
    }

    [RequiresDockerFact]
    public async Task TheKey_DoesNotOpenTheStaffApi()
    {
        await using var scene = await SceneAsync();

        foreach (var route in new[] { "/api/injects", CadenceLinkEndpoints.StaffRoute, "/api/staff/roster", "/api/feed" })
        {
            (await scene.Cadence.GetAsync(route)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, route);
        }
    }

    [RequiresDockerFact]
    public async Task AMissingWrongReplacedOrRevokedKey_Is401()
    {
        await using var scene = await SceneAsync();
        (await scene.ClientWithKey(null).GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await scene.ClientWithKey("nope").GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);

        var second = scene.ClientWithKey(await scene.MakeKeyAsync());
        (await scene.Cadence.GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a new key replaces the old one");
        (await second.GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.Controller.DeleteAsync(CadenceLinkEndpoints.StaffRoute)).StatusCode.Should().Be(HttpStatusCode.NoContent);
        (await second.GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task TheKey_StopsWorking_WhenItsMakerIsNoLongerAController()
    {
        await using var scene = await SceneAsync();
        await using (var db = scene.Db())
        {
            await db.Enrollments.Where(row => row.Id == scene.World.ControllerEnrollmentId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Role, EnrollmentRoles.Evaluator));
        }

        (await scene.Cadence.GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        (await scene.FireAsync(scene.Inject())).StatusCode.Should().Be(HttpStatusCode.Forbidden);
    }

    [RequiresDockerFact]
    public async Task TheKey_StopsWorking_WhenItsMakerIsDisabled()
    {
        await using var scene = await SceneAsync();
        await using (var db = scene.Db())
        {
            var maker = scene.World.PersonOf(MatrixRole.Controller);
            await db.People.Where(row => row.Id == maker)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.DisabledAt, DateTimeOffset.UtcNow));
        }

        (await scene.Cadence.GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
    }

    [RequiresDockerFact]
    public async Task SwitchedOff_NoKeyCanBeMadeOrUsed()
    {
        await using var on = await SceneAsync();
        await using var off = await SceneAsync(enabled: false, on.World);

        (await off.ClientWithKey(on.Key).GetAsync(Api)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await off.Controller.PostAsync(CadenceLinkEndpoints.StaffRoute, null)).StatusCode.Should().Be(HttpStatusCode.NotFound);
        var status = await off.Controller.GetFromJsonAsync<JsonElement>(CadenceLinkEndpoints.StaffRoute);
        status.GetProperty("enabled").GetBoolean().Should().BeFalse();
    }

    // ---- sending ----

    [RequiresDockerFact]
    public async Task Sending_AddsToTheRunSheet_AndSendingAgainUpdatesTheSameItem()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject(plannedMinute: 45);

        (await scene.PushAsync(inject)).Should().Equal(("created", null));
        (await scene.PushAsync(inject)).Should().Equal(("unchanged", null));
        (await scene.PushAsync(inject with { Text = "Boil water notice lifted" })).Should().Equal(("updated", "changed: text"));

        var item = (await scene.ItemsAsync()).Should().ContainSingle().Subject;
        item.PlannedMinute.Should().Be(45, "one inject alone must not be re-timed to the start of the exercise");
        item.ExternalRef.Should().Be(CadencePushService.ExternalRefFor(inject.InjectId));
        item.Posts.Single().Text.Should().Be("Boil water notice lifted");
        (await scene.PostCountAsync()).Should().Be(0, "sending never publishes");
    }

    [RequiresDockerFact]
    public async Task Sending_CarriesReserve_AndAnOlderCadenceMovesNothing()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject() with { IsReserve = true };

        (await scene.PushAsync(inject)).Should().Equal(("created", null));
        (await scene.PushAsync(inject with { IsReserve = null })).Should().Equal(("unchanged", null));
        (await scene.ItemsAsync()).Single().IsReserve.Should().BeTrue();

        (await scene.PushAsync(inject with { IsReserve = false })).Should().Equal(("updated", "changed: reserve"));
        (await scene.ItemsAsync()).Single().IsReserve.Should().BeFalse();

        (await scene.FireAsync(inject)).StatusCode.Should().Be(HttpStatusCode.OK);
        var fired = (await scene.ItemsAsync()).Single();
        (fired.IsReserve, fired.Status).Should().Be((true, InjectStatuses.Fired));
        (await scene.PostCountAsync()).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Sending_LeavesAnInjectThatDoesNotSayReserve_WhereItIs_AndRecordsTheOneThatMoves()
    {
        await using var scene = await SceneAsync();
        var silent = scene.Inject() with { IsReserve = true };
        var moving = scene.Inject() with { IsReserve = true };
        await scene.PushAsync(silent, moving);

        (await scene.PushAsync(silent with { IsReserve = null }, moving with { IsReserve = false }))
            .Should().Equal(("unchanged", null), ("updated", "changed: reserve"));

        var items = await scene.ItemsAsync();
        items.Single(item => item.ExternalRef == CadencePushService.ExternalRefFor(silent.InjectId)).IsReserve.Should().BeTrue();
        var moved = items.Single(item => item.ExternalRef == CadencePushService.ExternalRefFor(moving.InjectId));
        moved.IsReserve.Should().BeFalse();

        await using var db = scene.Db();
        var recorded = await db.TelemetryEvents.Where(evt => evt.EventType == InjectTelemetry.ReserveChangedEventType).ToListAsync();
        recorded.Should().ContainSingle().Which.InjectId.Should().Be(moved.Id.ToString());
    }

    [RequiresDockerFact]
    public async Task Sending_KeepsTheAttachmentsAControllerAdded()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();
        await scene.PushAsync(inject);
        var assetId = Guid.NewGuid();
        await using (var db = scene.Db())
        {
            db.MediaAssets.Add(new MediaAsset
            {
                Id = assetId,
                ExerciseId = scene.World.ExerciseId,
                Kind = "image",
                ContentType = "image/jpeg",
                BlobName = $"{scene.World.ExerciseId:N}/{assetId:N}",
                Bytes = 1024,
                OriginalFileName = "tap.jpg",
                UploadedByHumanId = "someone",
                CreatedScenarioTime = DateTimeOffset.UtcNow,
                CreatedWallClock = DateTimeOffset.UtcNow,
            });
            var post = await db.InjectItemPosts.SingleAsync();
            post.Media.Add(new InjectMediaRef { MediaId = assetId.ToString(), Alt = "Brown tap water" });
            await db.SaveChangesAsync();
        }

        (await scene.PushAsync(inject with { Text = "Still brown" })).Should().Equal(("updated", "changed: text"));

        var media = (await scene.ItemsAsync()).Single().Posts.Single(post => post.DeletedAt is null).Media.Should().ContainSingle().Subject;
        (media.MediaId, media.Alt).Should().Be((assetId.ToString(), "Brown tap water"));
    }

    [RequiresDockerFact]
    public async Task Sending_ReportsAnUnknownPersona_AndStillSendsTheRest()
    {
        await using var scene = await SceneAsync();

        var results = await scene.PushAsync(scene.Inject() with { Source = "Nobody" }, scene.Inject());

        results[0].Result.Should().Be("failed");
        results[0].Message.Should().Contain("unknown persona 'Nobody'");
        results[1].Result.Should().Be("created");
    }

    [RequiresDockerFact]
    public async Task TheSameInject_SentToTwoExercises_StaysSeparate()
    {
        await using var one = await SceneAsync();
        await using var two = await SceneAsync();
        var id = Guid.NewGuid();

        await one.PushAsync(one.Inject() with { InjectId = id });
        await two.PushAsync(two.Inject() with { InjectId = id });
        (await one.FireAsync(one.Inject() with { InjectId = id })).EnsureSuccessStatusCode();

        (await one.ItemsAsync()).Should().ContainSingle().Which.Status.Should().Be(InjectStatuses.Fired);
        (await two.ItemsAsync()).Should().ContainSingle().Which.Status.Should().Be(InjectStatuses.Pending);
        (await two.PostCountAsync()).Should().Be(0);
    }

    [RequiresDockerFact]
    public async Task MakingOrRevokingKeysAtTheSameMoment_NeverErrors_AndLeavesOneConnection()
    {
        await using var scene = await SceneAsync();
        var controller = scene.Controller;

        var revoked = await Task.WhenAll(
            Enumerable.Range(0, 8).Select(_ => controller.DeleteAsync(CadenceLinkEndpoints.StaffRoute)));
        revoked.Should().OnlyContain(response => response.StatusCode == HttpStatusCode.NoContent);

        var made = await Task.WhenAll(
            Enumerable.Range(0, 8).Select(_ => controller.PostAsync(CadenceLinkEndpoints.StaffRoute, null)));
        made.Should().OnlyContain(response => response.StatusCode == HttpStatusCode.OK || response.StatusCode == HttpStatusCode.Conflict);
        made.Should().Contain(response => response.StatusCode == HttpStatusCode.OK);
        await using var db = scene.Db();
        (await db.CadenceLinkKeys.CountAsync()).Should().Be(1);
    }

    // ---- firing ----

    [RequiresDockerFact]
    public async Task Firing_PublishesTheLatestWordingOnce_HoweverOftenItIsRepeated()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();
        await scene.PushAsync(inject);

        for (var attempt = 0; attempt < 3; attempt++)
        {
            var response = await scene.FireAsync(inject with { Text = "Latest wording" });
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("status").GetString().Should().Be("fired");
        }

        await using var db = scene.Db();
        (await db.Posts.SingleAsync()).Body.Should().Be("Latest wording");
        (await scene.ItemsAsync()).Single().FiredByHumanId.Should().Be(scene.World.PersonOf(MatrixRole.Controller));
    }

    [RequiresDockerFact]
    public async Task Firing_AtTheSameMoment_PublishesOnce()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();

        await Task.WhenAll(Enumerable.Range(0, 5).Select(_ => scene.FireAsync(inject)));
        (await scene.FireAsync(inject)).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.PostCountAsync()).Should().Be(1);
        (await scene.ItemsAsync()).Should().ContainSingle();
    }

    [RequiresDockerFact]
    public async Task Firing_Again_StillSaysFired_WhenThePersonaHasBeenArchivedSince()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();
        (await scene.FireAsync(inject)).StatusCode.Should().Be(HttpStatusCode.OK);
        await using (var db = scene.Db())
        {
            await db.Personas.ExecuteUpdateAsync(set => set.SetProperty(persona => persona.ArchivedAt, DateTimeOffset.UtcNow));
        }

        (await scene.PushAsync(scene.Inject())).Single().Result.Should().Be(InjectImportRowStatuses.Failed);
        (await scene.FireAsync(inject)).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.PostCountAsync()).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Firing_AnInjectNeverSent_SendsItFirst()
    {
        await using var scene = await SceneAsync();

        (await scene.FireAsync(scene.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.PostCountAsync()).Should().Be(1);
    }

    [RequiresDockerFact]
    public async Task Firing_IntoAFrozenWorld_IsRefusedAsFrozen_AndWorksAfterwards()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();
        var tiers = scene.Services.GetRequiredService<PauseTierRegistry>();
        SetTier(tiers, scene.World.ExerciseId, frozen: true);

        await ShouldRefuseAsync(await scene.FireAsync(inject), HttpStatusCode.Conflict, CadenceFireRefusals.Frozen);
        (await scene.PostCountAsync()).Should().Be(0);

        SetTier(tiers, scene.World.ExerciseId, frozen: false);
        (await scene.FireAsync(inject)).StatusCode.Should().Be(HttpStatusCode.OK);
    }

    [RequiresDockerFact]
    public async Task Firing_AfterTheExerciseEnded_IsRefusedForGood()
    {
        await using var scene = await SceneAsync();
        await using (var db = scene.Db())
        {
            await db.Exercises.Where(row => row.Id == scene.World.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Status, "completed"));
        }

        await ShouldRefuseAsync(await scene.FireAsync(scene.Inject()), HttpStatusCode.Conflict, CadenceFireRefusals.Ended);
        (await scene.PostCountAsync()).Should().Be(0);
    }

    // ---- pausing ----

    [RequiresDockerFact]
    public async Task Pausing_FreezesTheWorld_AndResumingLiftsIt_HoweverOftenEachIsRepeated()
    {
        await using var scene = await SceneAsync();
        var tiers = scene.Services.GetRequiredService<PauseTierRegistry>();

        for (var attempt = 0; attempt < 2; attempt++)
        {
            (await scene.PauseAsync(true)).Should().Be((true, "cadence"));
        }

        tiers.GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Freeze);
        tiers.IsClockFrozen(scene.World.ExerciseId).Should().BeTrue();
        await ShouldRefuseAsync(await scene.FireAsync(scene.Inject()), HttpStatusCode.Conflict, CadenceFireRefusals.Frozen);

        for (var attempt = 0; attempt < 2; attempt++)
        {
            (await scene.PauseAsync(false)).Should().Be((false, null));
        }

        tiers.GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Running);
        tiers.IsClockFrozen(scene.World.ExerciseId).Should().BeFalse();

        await using var db = scene.Db();
        var events = await db.TelemetryEvents.Where(row => row.EventType == "steering_action").OrderBy(row => row.EmittedAt).ToListAsync();
        events.Select(row => JsonSerializer.Deserialize<JsonElement>(row.Payload!).GetProperty("to").GetString())
            .Should().Equal(["freeze", "running"], "a repeated call is not another pause");
        events.Should().OnlyContain(row => row.Actor.ActingHumanId == scene.World.PersonOf(MatrixRole.Controller).ToString());
    }

    [RequiresDockerFact]
    public async Task Resuming_LeavesAFreezeThatPulseStaffMade()
    {
        await using var scene = await SceneAsync();
        var tiers = scene.Services.GetRequiredService<PauseTierRegistry>();
        await scene.SetTierAsStaffAsync("freeze");

        (await scene.PauseAsync(true)).Should().Be((true, "pulse"));
        (await scene.PauseAsync(false)).Should().Be((true, "pulse"));

        tiers.GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Freeze);
    }

    [RequiresDockerFact]
    public async Task Resuming_LeavesWhatPulseStaffChoseDuringThePause()
    {
        await using var scene = await SceneAsync();
        var tiers = scene.Services.GetRequiredService<PauseTierRegistry>();
        await scene.PauseAsync(true);
        await scene.SetTierAsStaffAsync("running");
        await scene.SetTierAsStaffAsync("freeze");

        (await scene.PauseAsync(false)).Should().Be((true, "pulse"));

        tiers.GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Freeze);
    }

    [RequiresDockerFact]
    public async Task ChoosingFreezeDuringThePause_MakesItTheStaffsOwn_AlsoAfterARestart()
    {
        await using var before = await SceneAsync();
        await before.PauseAsync(true);
        (await before.PauseAsync(true)).Should().Be((true, "cadence"), "a repeated pause does not take it over");
        await before.SetTierAsStaffAsync("freeze");

        (await before.PauseAsync(false)).Should().Be((true, "pulse"));

        await using var after = await SceneAsync(world: before.World);
        (await after.PauseAsync(false)).Should().Be((true, "pulse"));
        after.Services.GetRequiredService<PauseTierRegistry>().GetTier(before.World.ExerciseId).Should().Be(PauseTier.Freeze);
    }

    [RequiresDockerFact]
    public async Task Resuming_GoesBackToThePausedEngine_SoTheAiDoesNotStartByItself()
    {
        await using var scene = await SceneAsync();
        await scene.SetTierAsStaffAsync("engine");

        (await scene.PauseAsync(true)).Should().Be((true, "cadence"));
        (await scene.PauseAsync(false)).Should().Be((false, null));

        scene.Services.GetRequiredService<PauseTierRegistry>().GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Engine);
    }

    [RequiresDockerFact]
    public async Task APause_SurvivesARestartOfPulse_AndCadenceCanStillLiftIt()
    {
        await using var before = await SceneAsync();
        await before.SetTierAsStaffAsync("engine");
        await before.PauseAsync(true);

        // A second host over the same database is what a restarted server looks like.
        await using var after = await SceneAsync(world: before.World);
        var tiers = after.Services.GetRequiredService<PauseTierRegistry>();
        tiers.GetTier(before.World.ExerciseId).Should().Be(PauseTier.Freeze);

        (await after.PauseAsync(false)).Should().Be((false, null));

        tiers.GetTier(before.World.ExerciseId).Should().Be(PauseTier.Engine);
    }

    [RequiresDockerTheory]
    [InlineData("staged", CadencePauseRefusals.NotLive)]
    [InlineData("completed", CadencePauseRefusals.Ended)]
    public async Task Pausing_OutsideARunningExercise_IsRefused_AndChangesNothing(string status, string code)
    {
        await using var scene = await SceneAsync();
        await scene.SetStatusAsync(status);

        await ShouldRefuseAsync(await scene.PostPauseAsync(true), HttpStatusCode.Conflict, code);
        await ShouldRefuseAsync(await scene.PostPauseAsync(false), HttpStatusCode.Conflict, code);

        scene.Services.GetRequiredService<PauseTierRegistry>().GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Running);
    }

    [RequiresDockerFact]
    public async Task Pausing_AnExerciseThatPulsePaused_SaysSo_AndLeavesItAlone()
    {
        await using var scene = await SceneAsync();
        await scene.SetStatusAsync("paused");

        (await scene.PauseAsync(true)).Should().Be((true, "pulse"));
        (await scene.PauseAsync(false)).Should().Be((true, "pulse"));

        scene.Services.GetRequiredService<PauseTierRegistry>().GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Running);
    }

    [RequiresDockerFact]
    public async Task PulsePausingTheExerciseDuringThePause_IsPulsesToLift()
    {
        await using var scene = await SceneAsync();
        (await scene.PauseAsync(true)).Should().Be((true, "cadence"));
        await scene.SetStatusAsync("paused");

        (await scene.PauseAsync(true)).Should().Be((true, "pulse"));
        (await scene.PauseAsync(false)).Should().Be((true, "pulse"));
    }

    [RequiresDockerFact]
    public async Task Pausing_NeedsTheKeyOfAController_AndStaysInItsExercise()
    {
        await using var scene = await SceneAsync();
        await using var other = await SceneAsync();

        (await scene.PauseAsync(true)).Should().Be((true, "cadence"));
        scene.Services.GetRequiredService<PauseTierRegistry>().GetTier(other.World.ExerciseId).Should().Be(PauseTier.Running);

        var body = new { paused = false };
        (await scene.ClientWithKey(null).PostAsJsonAsync($"{Api}/pause", body)).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await scene.Controller.PostAsJsonAsync($"{Api}/pause", body)).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a session is not a key");
        (await scene.Cadence.PostAsJsonAsync($"{Api}/pause", new { })).StatusCode.Should().Be(HttpStatusCode.BadRequest);
        await using (var db = scene.Db())
        {
            await db.Enrollments.Where(row => row.Id == scene.World.ControllerEnrollmentId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Role, EnrollmentRoles.Evaluator));
        }

        (await scene.PostPauseAsync(false)).StatusCode.Should().Be(HttpStatusCode.Forbidden);
        scene.Services.GetRequiredService<PauseTierRegistry>().GetTier(scene.World.ExerciseId).Should().Be(PauseTier.Freeze);
    }

    // ---- what players answered ----

    [RequiresDockerFact]
    public async Task Responses_SayWhoAnsweredFirst_HowFast_AndHowMany()
    {
        await using var scene = await SceneAsync();
        var answered = scene.Inject();
        var silent = scene.Inject() with { InjectId = Guid.NewGuid(), Text = "Nobody answers this one" };
        var unpublished = scene.Inject() with { InjectId = Guid.NewGuid() };
        (await scene.FireAsync(answered)).StatusCode.Should().Be(HttpStatusCode.OK);
        (await scene.PushAsync(unpublished)).Should().HaveCount(1);

        await using (var db = scene.Db())
        {
            var delivery = await db.Posts.SingleAsync(post => post.Origin == "inject");
            var player = new Persona
            {
                Id = Guid.NewGuid(), ExerciseId = scene.World.ExerciseId, DisplayName = "County OEM", Handle = $"oem{Guid.NewGuid():N}"[..20],
                Kind = "human", PersonaType = "official",
            };
            db.Personas.Add(player);
            Post Reply(double minutes, string body, string origin = "participant", Guid? parent = null) => new()
            {
                Id = Guid.NewGuid(), ExerciseId = scene.World.ExerciseId, AuthorPersonaId = player.Id, Body = body, Origin = origin,
                ActingHumanId = "player", ParentPostId = parent,
                CreatedScenarioTime = delivery.CreatedScenarioTime.AddMinutes(minutes), CreatedWallClock = delivery.CreatedWallClock.AddMinutes(minutes),
            };
            db.Posts.AddRange(
                Reply(2, "Not about the inject"),
                Reply(3, "A controller answering as someone", "persona", delivery.Id),
                Reply(4, "Shelters are open.", parent: delivery.Id),
                Reply(9, "More detail here.", parent: delivery.Id),
                Reply(31, "Too late to count.", parent: delivery.Id));
            await db.SaveChangesAsync();
        }

        (await scene.FireAsync(silent)).StatusCode.Should().Be(HttpStatusCode.OK);

        var body = await scene.Cadence.GetFromJsonAsync<JsonElement>($"{Api}/responses");

        body.GetProperty("windowMinutes").GetInt32().Should().Be(30);
        var injects = body.GetProperty("injects").EnumerateArray().ToDictionary(row => row.GetProperty("injectId").GetGuid());
        injects.Keys.Should().BeEquivalentTo([answered.InjectId, silent.InjectId], "an unpublished inject has nothing to answer");
        injects[answered.InjectId].GetProperty("count").GetInt32().Should().Be(2);
        var first = injects[answered.InjectId].GetProperty("first");
        first.GetProperty("name").GetString().Should().Be("County OEM");
        first.GetProperty("text").GetString().Should().Be("Shelters are open.");
        first.GetProperty("minutes").GetDouble().Should().Be(4);

        await using (var db = scene.Db())
        {
            await db.Posts.Where(post => post.Body == "Shelters are open." && post.ExerciseId == scene.World.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(post => post.DeletedAt, DateTimeOffset.UtcNow));
        }

        var later = await scene.Cadence.GetFromJsonAsync<JsonElement>($"{Api}/responses");
        var hidden = later.GetProperty("injects").EnumerateArray().Single(row => row.GetProperty("injectId").GetGuid() == answered.InjectId);
        hidden.GetProperty("first").GetProperty("minutes").GetDouble().Should().Be(4, "it was still the first answer");
        hidden.GetProperty("first").GetProperty("text").ValueKind.Should().Be(JsonValueKind.Null, "a taken-down post is not repeated");
    }

    [RequiresDockerFact]
    public async Task Responses_NeedTheKey_AndStayInItsExercise()
    {
        await using var scene = await SceneAsync();
        await using var other = await SceneAsync();
        (await other.FireAsync(other.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.ClientWithKey(null).GetAsync($"{Api}/responses")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        var body = await scene.Cadence.GetFromJsonAsync<JsonElement>($"{Api}/responses");
        body.GetProperty("injects").GetArrayLength().Should().Be(0, "the other exercise's injects are not this key's");
    }

    // ---- what happened ----

    [RequiresDockerFact]
    public async Task Timeline_ListsPostsAndReplies_NamesAccountsNotPeople_AndHidesWithdrawnText()
    {
        await using var scene = await SceneAsync();
        (await scene.FireAsync(scene.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);
        Post delivery;
        await using (var db = scene.Db())
        {
            delivery = await db.Posts.SingleAsync(post => post.Origin == "inject");
            var player = new Persona
            {
                Id = Guid.NewGuid(), ExerciseId = scene.World.ExerciseId, DisplayName = "County OEM", Handle = $"oem{Guid.NewGuid():N}"[..20],
                Kind = "human", PersonaType = "official",
            };
            db.Personas.Add(player);
            Post Reply(double minutes, string body, DateTimeOffset? deletedAt = null) => new()
            {
                Id = Guid.NewGuid(), ExerciseId = scene.World.ExerciseId, AuthorPersonaId = player.Id, Body = body, Origin = "participant",
                ActingHumanId = "player-behind-the-account", ParentPostId = delivery.Id, DeletedAt = deletedAt,
                CreatedScenarioTime = delivery.CreatedScenarioTime.AddMinutes(minutes), CreatedWallClock = delivery.CreatedWallClock.AddMinutes(minutes),
            };
            db.Posts.AddRange(Reply(4, "Shelters are open."), Reply(6, "Something withdrawn", DateTimeOffset.UtcNow));
            await db.SaveChangesAsync();
        }

        var response = await scene.Cadence.GetAsync($"{Api}/timeline");

        response.Headers.CacheControl!.NoStore.Should().BeTrue();
        var raw = await response.Content.ReadAsStringAsync();
        raw.Should().NotContain("player-behind-the-account").And.NotContain("actingHuman").And.NotContain("Something withdrawn");
        var page = JsonSerializer.Deserialize<JsonElement>(raw);
        page.GetProperty("nextBefore").ValueKind.Should().Be(JsonValueKind.Null);
        var items = page.GetProperty("items").EnumerateArray().ToList();
        var reply = items.Single(item => item.GetProperty("text").GetString() == "Shelters are open.");
        reply.GetProperty("kind").GetString().Should().Be("reply");
        reply.GetProperty("origin").GetString().Should().Be("participant");
        reply.GetProperty("name").GetString().Should().Be("County OEM");
        reply.GetProperty("parentId").GetString().Should().BeEquivalentTo(delivery.Id.ToString());
        reply.GetProperty("wallClockTime").GetDateTimeOffset().Should().BeCloseTo(delivery.CreatedWallClock.AddMinutes(4), TimeSpan.FromSeconds(1));
        items.Should().Contain(item => item.GetProperty("targetId").GetString()!.Equals(delivery.Id.ToString(), StringComparison.OrdinalIgnoreCase)
            && item.GetProperty("origin").GetString() == "inject");
        items.Should().Contain(item => item.GetProperty("kind").GetString() == "reply" && item.GetProperty("text").ValueKind == JsonValueKind.Null,
            "a withdrawn reply still happened");
    }

    [RequiresDockerFact]
    public async Task Timeline_RetractedStory_SendsNeitherItsHeadlineNorItsUpdates()
    {
        await using var scene = await SceneAsync();
        await using (var db = scene.Db())
        {
            var staff = Guid.NewGuid();
            var outlet = TimelineSeeder.NewsOutlet(scene.World.ExerciseId, "retraction");
            var story = TimelineSeeder.Item(outlet, "retracted", ChannelVocabulary.StatusRetracted, 7, "Withdrawn headline", staff);
            story.RetractedScenarioTime = story.PublishedScenarioTime!.Value.AddMinutes(5);
            db.AddRange(outlet, story, TimelineSeeder.Revision(story, 1, ChannelVocabulary.RevisionUpdate, "Withdrawn update", visible: true, minute: 9, staff));
            await db.SaveChangesAsync();
        }

        var raw = await scene.Cadence.GetStringAsync($"{Api}/timeline");

        raw.Should().Contain("content_published").And.Contain("content_revised").And.Contain("content_retracted");
        raw.Should().NotContain("Withdrawn");
        (await scene.Cadence.GetAsync($"{Api}/timeline?q=Withdrawn")).StatusCode
            .Should().Be(HttpStatusCode.BadRequest, "a search would tell which rows hold the text");
    }

    [RequiresDockerFact]
    public async Task Timeline_ReadsPageByPage_AndRefusesABadQuery()
    {
        await using var scene = await SceneAsync();
        (await scene.FireAsync(scene.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);

        var seen = new List<string>();
        string? before = null;
        do
        {
            var page = await scene.Cadence.GetFromJsonAsync<JsonElement>(
                $"{Api}/timeline?limit=1{(before is null ? string.Empty : $"&before={Uri.EscapeDataString(before)}")}");
            seen.AddRange(page.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetString()!));
            before = page.GetProperty("nextBefore").GetString();
        }
        while (before is not null && seen.Count < 20);

        seen.Should().OnlyHaveUniqueItems().And.HaveCountGreaterThan(1);
        (await scene.Cadence.GetAsync($"{Api}/timeline?limit=0")).StatusCode.Should().Be(HttpStatusCode.BadRequest);
    }

    [RequiresDockerFact]
    public async Task Timeline_NeedsTheKey_AndStaysInItsExercise()
    {
        await using var scene = await SceneAsync();
        await using var other = await SceneAsync();
        (await other.FireAsync(other.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);

        (await scene.ClientWithKey(null).GetAsync($"{Api}/timeline")).StatusCode.Should().Be(HttpStatusCode.Unauthorized);
        (await scene.Controller.GetAsync($"{Api}/timeline")).StatusCode.Should().Be(HttpStatusCode.Unauthorized, "a session is not a key");
        var page = await scene.Cadence.GetFromJsonAsync<JsonElement>($"{Api}/timeline");
        page.GetProperty("items").GetArrayLength().Should().Be(0, "the other exercise's history is not this key's");
    }

    [RequiresDockerFact]
    public async Task Timeline_NeverCarriesAnEvaluatorNote_EvenWhenNotesExist()
    {
        await using var scene = await SceneAsync();
        (await scene.FireAsync(scene.Inject())).StatusCode.Should().Be(HttpStatusCode.OK);
        Guid deliveryId;
        await using (var db = scene.Db())
        {
            deliveryId = (await db.Posts.SingleAsync(post => post.Origin == "inject")).Id;
        }

        var marker = $"cadence-note-{Guid.NewGuid():N}";
        using var evaluator = scene.As((await scene.World.TokenForAsync(MatrixRole.Evaluator))!);
        var moment = await NoteKit.CreateAsync(evaluator, NoteKit.Moment($"{marker} moment"));
        var onPost = await NoteKit.CreateAsync(evaluator, NoteKit.OnPost(deliveryId, $"{marker} on the post"));
        var noteIds = new[] { moment.GetProperty("id").GetString()!, onPost.GetProperty("id").GetString()! };
        var evaluatorPage = await evaluator.GetFromJsonAsync<JsonElement>(EvaluationEndpoints.TimelineRoute);
        evaluatorPage.GetProperty("items").EnumerateArray().Select(item => item.GetProperty("id").GetString())
            .Should().Contain(noteIds, "precondition: the notes exist and the evaluator's own timeline shows them");

        var raw = await scene.Cadence.GetStringAsync($"{Api}/timeline");
        var seen = new List<JsonElement>();
        string? before = null;
        do
        {
            var page = await scene.Cadence.GetFromJsonAsync<JsonElement>(
                $"{Api}/timeline?limit=1{(before is null ? string.Empty : $"&before={Uri.EscapeDataString(before)}")}");
            seen.AddRange(page.GetProperty("items").EnumerateArray());
            before = page.GetProperty("nextBefore").GetString();
        }
        while (before is not null && seen.Count < 20);

        raw.Should().NotContain(marker, "a note is evaluator-only; Cadence never sees one");
        seen.Should().NotBeEmpty("precondition: the delivered post is on the Cadence timeline");
        seen.Should().NotContain(item => item.GetProperty("kind").GetString() == "note", "no page carries a note row");
        seen.Should().NotContain(item => item.GetProperty("origin").GetString() == "evaluator");
        seen.Select(item => item.GetProperty("id").GetString()).Should().NotIntersectWith(noteIds);
        seen.Select(item => item.GetProperty("targetId").GetString()).Should().NotIntersectWith(
            noteIds.Select(id => id.Split(':')[^1]), "nor any row that points at a note");
    }

    [RequiresDockerFact]
    public async Task Firing_ASkippedOrUnusableInject_SaysWhy()
    {
        await using var scene = await SceneAsync();
        var inject = scene.Inject();
        await scene.PushAsync(inject);
        await using (var db = scene.Db())
        {
            await db.InjectItems.ExecuteUpdateAsync(set => set.SetProperty(item => item.Status, InjectStatuses.Skipped));
        }

        await ShouldRefuseAsync(await scene.FireAsync(inject), HttpStatusCode.Conflict, CadenceFireRefusals.Skipped);
        await ShouldRefuseAsync(
            await scene.FireAsync(scene.Inject() with { Source = "Nobody" }), HttpStatusCode.BadRequest, CadenceFireRefusals.Invalid);
        (await scene.PostCountAsync()).Should().Be(0);
    }

    private static async Task ShouldRefuseAsync(HttpResponseMessage response, HttpStatusCode status, string code)
    {
        response.StatusCode.Should().Be(status, await response.Content.ReadAsStringAsync());
        var problem = await response.Content.ReadFromJsonAsync<JsonElement>();
        problem.GetProperty("code").GetString().Should().Be(code);
        problem.GetProperty("detail").GetString().Should().NotBeNullOrWhiteSpace();
    }

    private static void SetTier(PauseTierRegistry tiers, Guid exerciseId, bool frozen) =>
        tiers.Restore(exerciseId, frozen ? PauseTier.Freeze : PauseTier.Running);

    private async Task<Scene> SceneAsync(bool enabled = true, RoleMatrixWorld? world = null)
    {
        world ??= await RoleMatrixWorld.SeedAsync(_fixture);
        var host = new RoleMatrixHost(_fixture.ConnectionString!);
        var app = host.WithWebHostBuilder(builder => builder.UseSetting("CadenceLink:Enabled", enabled ? "true" : "false"));
        var scene = new Scene(_fixture, host, app, world, (await world.TokenForAsync(MatrixRole.Controller))!);
        if (enabled)
        {
            scene.Key = await scene.MakeKeyAsync();
        }

        return scene;
    }

    private sealed class Scene(
        MsSqlContainerFixture fixture,
        RoleMatrixHost host,
        WebApplicationFactory<Program> app,
        RoleMatrixWorld world,
        string controllerToken) : IAsyncDisposable
    {
        public RoleMatrixWorld World => world;

        public string Key { get; set; } = string.Empty;

        public IServiceProvider Services => app.Services;

        public HttpClient Cadence => ClientWithKey(Key);

        public HttpClient Controller
        {
            get
            {
                var client = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{world.Hostname}/") });
                client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", controllerToken);
                return client;
            }
        }

        /// <summary>A client on the exercise's host presenting the session <paramref name="token"/>.</summary>
        public HttpClient As(string token)
        {
            var client = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri($"http://{world.Hostname}/") });
            client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
            return client;
        }

        /// <summary>A client as Cadence is: on the API's own host, which names no exercise.</summary>
        public HttpClient ClientWithKey(string? key)
        {
            var client = app.CreateClient(new WebApplicationFactoryClientOptions { BaseAddress = new Uri("http://api.example.com/") });
            if (key is not null)
            {
                client.DefaultRequestHeaders.Add(CadenceLinkMiddleware.KeyHeaderName, key);
            }

            return client;
        }

        public Task<HttpResponseMessage> PostPauseAsync(bool paused) => Cadence.PostAsJsonAsync($"{Api}/pause", new { paused });

        public async Task<(bool Frozen, string? By)> PauseAsync(bool paused)
        {
            var response = await PostPauseAsync(paused);
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            var state = await response.Content.ReadFromJsonAsync<JsonElement>();
            return (state.GetProperty("frozen").GetBoolean(), state.GetProperty("frozenBy").GetString());
        }

        public async Task SetTierAsStaffAsync(string tier)
        {
            var response = await Controller.PostAsJsonAsync("/api/steering/pause-tier", new { tier, actingHumanId = "console" });
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
        }

        public async Task SetStatusAsync(string status)
        {
            await using var db = Db();
            await db.Exercises.Where(row => row.Id == world.ExerciseId)
                .ExecuteUpdateAsync(set => set.SetProperty(row => row.Status, status));
        }

        public async Task<string> MakeKeyAsync()
        {
            var response = await Controller.PostAsync(CadenceLinkEndpoints.StaffRoute, null);
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("key").GetString()!;
        }

        public SentInject Inject(int? plannedMinute = null) =>
            new(Guid.NewGuid(), "Water", "Is the water safe?", "Matrix Citizen", plannedMinute);

        public async Task<List<(string Result, string? Message)>> PushAsync(params SentInject[] injects)
        {
            var response = await Cadence.PostAsJsonAsync($"{Api}/injects", new { injects });
            response.StatusCode.Should().Be(HttpStatusCode.OK, await response.Content.ReadAsStringAsync());
            var body = (await response.Content.ReadFromJsonAsync<CadencePushResultDto>())!;
            body.Injects.Select(inject => inject.InjectId).Should().Equal(injects.Select(inject => inject.InjectId));
            return body.Injects.Select(inject => (inject.Result, inject.Message)).ToList();
        }

        public Task<HttpResponseMessage> FireAsync(SentInject inject) => Cadence.PostAsJsonAsync($"{Api}/fire", inject);

        public PulseDbContext Db() => new(
            new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(fixture.ConnectionString).Options,
            new ExerciseContext { CurrentExerciseId = world.ExerciseId });

        public async Task<List<InjectItem>> ItemsAsync()
        {
            await using var db = Db();
            return await db.InjectItems.Include(item => item.Posts).AsNoTracking().ToListAsync();
        }

        public async Task<int> PostCountAsync()
        {
            await using var db = Db();
            return await db.Posts.CountAsync();
        }

        public async ValueTask DisposeAsync()
        {
            await app.DisposeAsync();
            await host.DisposeAsync();
        }
    }

    private sealed record SentInject(Guid InjectId, string Title, string Text, string Source, int? PlannedMinute, bool? IsReserve = null);
}
