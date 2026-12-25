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
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.Injects;
using Pulse.WebApi.Features.Injects.Import;
using Pulse.WebApi.Tests.Data;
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

    private sealed record SentInject(Guid InjectId, string Title, string Text, string Source, int? PlannedMinute);
}
