namespace Pulse.WebApi.Tests.Features.Ops.Bootstrap;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Microsoft.Extensions.Time.Testing;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Content.Scheduling;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Persistence;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.Accounts;
using Pulse.WebApi.Features.Identity.Providers;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Ops.Bootstrap;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Xunit;

/// <summary>
/// F4: <c>POST /api/ops/bootstrap-exercise</c> creates an exercise ALREADY live, with no lifecycle transition, so no
/// transition observer ever started its scenario clock. <c>GET /api/clock</c> said <c>started: false</c>, the scheduled
/// publisher had no scenario time and published nothing, and the staff header showed wall time as scenario time. The
/// bootstrap now starts the clock through the same rule going live uses (<see cref="StartClockOnLiveObserver"/>), only
/// for an exercise it creates, only that exercise's, and through the write-through a restart restores from.
/// </summary>
[Collection(MsSqlCollection.Name)]
public sealed class BootstrapStartsClockTests
{
    private const string Secret = "s3cr3t-bootstrap-value";
    private static readonly DateTimeOffset WallStart = new(2027, 1, 12, 15, 0, 0, TimeSpan.Zero);
    private static readonly DateTimeOffset World = new(2033, 6, 1, 9, 0, 0, TimeSpan.Zero);

    private readonly MsSqlContainerFixture _fixture;

    public BootstrapStartsClockTests(MsSqlContainerFixture fixture) => _fixture = fixture;

    [RequiresDockerFact]
    public async Task CreatingALiveExercise_StartsItsClock_SoGetClockReadsStarted_AtNow_InItsTimeZone()
    {
        var time = new FakeTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);

        var result = await BootstrapAsync(clock, time, NewHostname(), timeZone: "America/New_York");

        result.ExerciseCreated.Should().BeTrue();
        var exerciseId = result.ExerciseId!.Value;
        var read = ScenarioClockDto.Read(clock, time, exerciseId); // exactly what GET /api/clock returns
        read.Started.Should().BeTrue("F4: the bootstrapped exercise is live, so its scenario clock runs");
        read.Frozen.Should().BeFalse();
        read.ScenarioTime.Should().Be(ScenarioClockDto.FormatUtc(WallStart),
            "the cold-start rule going live uses: no stored scenario instant, so it starts at now");
        clock.CurrentScenarioTime(exerciseId)!.Value.Offset.Should().Be(TimeSpan.FromHours(-5),
            "the exercise's own time zone (January in New York)");

        await using (var stored = _fixture.CreateContext())
        {
            (await stored.Exercises.AsNoTracking().SingleAsync(e => e.Id == exerciseId)).FirstLiveAt.Should().Be(
                WallStart, "FirstLiveAt and the clock's minute 0 come from the same server clock");
        }

        time.Advance(TimeSpan.FromMinutes(4));
        ScenarioClockDto.Read(clock, time, exerciseId).ScenarioTime.Should().Be(
            ScenarioClockDto.FormatUtc(WallStart.AddMinutes(4)), "and it advances");
    }

    [RequiresDockerFact]
    public async Task ReRunningForAnExistingExercise_NeverResetsOrMovesItsClock()
    {
        var time = new FakeTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var host = NewHostname();

        var exerciseId = (await BootstrapAsync(clock, time, host)).ExerciseId!.Value;
        time.Advance(TimeSpan.FromMinutes(7));
        clock.Jump(exerciseId, 30);

        var rerun = await BootstrapAsync(clock, time, host);

        rerun.ExerciseCreated.Should().BeFalse();
        rerun.ExerciseId.Should().Be(exerciseId);
        clock.CurrentScenarioTime(exerciseId).Should().Be(WallStart.AddMinutes(37),
            "the re-run leaves the running clock exactly where it was: 7 minutes run plus a 30-minute jump");
    }

    [RequiresDockerFact]
    public async Task ReRunningForAnExistingExercise_DoesNotStartAClockThatIsNotRunning()
    {
        var time = new FakeTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var host = NewHostname();
        var existing = await SeedLiveExerciseAsync(host);

        var rerun = await BootstrapAsync(clock, time, host);

        rerun.ExerciseCreated.Should().BeFalse();
        rerun.ExerciseId.Should().Be(existing);
        clock.CurrentScenarioTime(existing).Should().BeNull(
            "only an exercise the bootstrap CREATES gets its clock started; a re-run never changes an existing exercise");
    }

    [RequiresDockerFact]
    public async Task CreatingAnExercise_NeverTouchesAnotherExercisesClock()
    {
        var time = new FakeTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var running = Guid.NewGuid();
        var frozen = Guid.NewGuid();
        var cold = Guid.NewGuid();
        clock.Start(running, World, TimeZoneInfo.Utc);
        clock.Start(frozen, World, TimeZoneInfo.Utc);
        clock.Freeze(frozen);
        time.Advance(TimeSpan.FromMinutes(3));

        var created = (await BootstrapAsync(clock, time, NewHostname())).ExerciseId!.Value;

        clock.IsRunning(created).Should().BeTrue();
        clock.CurrentScenarioTime(running).Should().Be(World.AddMinutes(3), "another running clock is not moved (COR-001)");
        clock.IsFrozen(frozen).Should().BeTrue("another frozen clock is not resumed");
        clock.CurrentScenarioTime(frozen).Should().Be(World);
        clock.CurrentScenarioTime(cold).Should().BeNull("another cold clock is not started");
    }

    /// <summary>
    /// The real wiring: the bootstrap gets the clock starter from DI (<c>AddExerciseClock</c>), the start is written
    /// through to <c>ExerciseRuntimeStates</c>, and a new process restores it, still running, ten minutes on.
    /// </summary>
    [RequiresDockerFact]
    public async Task TheStartedClock_IsPersisted_AndRestoredAfterARestart()
    {
        var time = new FakeTimeProvider(WallStart);
        Guid exerciseId;

        await using (var processA = StartProcess(time))
        {
            await using (var scope = processA.CreateAsyncScope())
            {
                var context = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
                var service = ActivatorUtilities.CreateInstance<BootstrapService>(scope.ServiceProvider, ServiceArguments(context));
                var result = await service.BootstrapAsync(
                    new BootstrapExerciseRequest { Hostname = NewHostname(), ExerciseName = "Setup" }, Secret);
                exerciseId = result.ExerciseId!.Value;
            }

            processA.GetRequiredService<IExerciseClock>().IsRunning(exerciseId).Should().BeTrue(
                "the host's DI hands the bootstrap the clock starter");
            await processA.GetRequiredService<ExerciseClockWriteThrough>().FlushAsync();
        }

        await using (var check = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            var row = await check.ExerciseRuntimeStates.AsNoTracking().SingleAsync();
            row.ClockScenarioStart.Should().Be(WallStart, "the start is written through like any other clock start");
        }

        time.Advance(TimeSpan.FromMinutes(10)); // the downtime
        await using var processB = StartProcess(time);
        await processB.GetServices<IHostedService>().OfType<ExerciseRuntimeStateRehydrator>().Single()
            .StartAsync(CancellationToken.None);

        var restored = processB.GetRequiredService<IExerciseClock>();
        restored.IsRunning(exerciseId).Should().BeTrue("a restart restores the bootstrapped clock like any started clock");
        restored.CurrentScenarioTime(exerciseId).Should().Be(WallStart.AddMinutes(10));
    }

    /// <summary>The F4 symptom itself: a due scheduled item on a bootstrapped-live exercise now publishes.</summary>
    [RequiresDockerFact]
    public async Task TheScheduledPublisher_PublishesADueItem_ForABootstrappedLiveExercise()
    {
        var time = new FakeTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var exerciseId = (await BootstrapAsync(clock, time, NewHostname())).ExerciseId!.Value;

        var outlet = ChannelRows.Outlet(exerciseId);
        var item = ChannelRows.ContentItem(exerciseId, outlet.Id);
        item.Status = ChannelVocabulary.StatusScheduled;
        item.ScheduledScenarioTime = WallStart.AddMinutes(10);
        item.CreatedScenarioTime = WallStart;
        item.Version = 1;
        await using (var seed = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId }))
        {
            seed.Outlets.Add(outlet);
            seed.ContentItems.Add(item);
            await seed.SaveChangesAsync();
        }

        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<TimeProvider>(time);
        services.AddSingleton<IExerciseClock>(clock);
        services.AddScoped<ExerciseContext>();
        services.AddScoped<IExerciseContext>(provider => provider.GetRequiredService<ExerciseContext>());
        services.AddScoped<OrganizationContext>();
        services.AddScoped<IOrganizationContext>(provider => provider.GetRequiredService<OrganizationContext>());
        services.AddDbContext<PulseDbContext>(options => options.UseSqlServer(_fixture.ConnectionString!));
        services.AddSingleton<IFeedBroadcaster>(new RecordingBroadcaster());
        services.AddScoped<IContentKindDescriptor>(_ => new TestKindDescriptor("article", "news", ISanitizerProfileRegistry.RichBasic));
        services.AddChannels();
        services.RemoveAll<IAlertRaiser>();
        services.AddScoped<IAlertRaiser, FakeAlertRaiser>();
        await using var root = services.BuildServiceProvider();

        var runner = new ContentScheduleRunner(
            root.GetRequiredService<IServiceScopeFactory>(),
            new PauseTierRegistry(clock, new NullPauseOverlayPublisher(), NullLogger<PauseTierRegistry>.Instance),
            clock,
            time,
            new ContentScheduleSignal(),
            new ContentScheduleRunnerOptions(),
            NullLogger<ContentScheduleRunner>.Instance);

        time.Advance(TimeSpan.FromMinutes(15));
        (await runner.RunTickAsync()).Should().Be(1, "F4: the bootstrapped exercise has a scenario time, so the due item publishes");

        await using var read = _fixture.CreateContext(new ExerciseContext { CurrentExerciseId = exerciseId });
        var stored = await read.ContentItems.AsNoTracking().SingleAsync(candidate => candidate.Id == item.Id);
        stored.Status.Should().Be(ChannelVocabulary.StatusPublished);
        stored.PublishedScenarioTime.Should().Be(item.ScheduledScenarioTime);
    }

    // ---- helpers ------------------------------------------------------------------------------------------------

    private static string NewHostname() => $"setup-{Guid.NewGuid():N}.example.com";

    private async Task<BootstrapResult> BootstrapAsync(
        ExerciseClockService clock, TimeProvider time, string hostname, string? timeZone = null)
    {
        await using var context = _fixture.CreateContext();
        var service = new BootstrapService(
            context,
            Options.Create(new BootstrapOptions { Secret = Secret }),
            Options.Create(new DynamisIdentityProviderOptions { Accounts = new List<DynamisStaffAccount>() }),
            new SharedCredentialHasher(),
            new ParticipantPasswordHasher(),
            new OpsPersonaResolver(context),
            new PersonaCastSwitch(context, TimeProvider.System),
            ExerciseBaseDomain.None,
            liveClockStarter: new StartClockOnLiveObserver(clock, time, NullLogger<StartClockOnLiveObserver>.Instance),
            timeProvider: time);

        var result = await service.BootstrapAsync(
            new BootstrapExerciseRequest { Hostname = hostname, ExerciseName = "Setup", TimeZone = timeZone }, Secret);
        result.Outcome.Should().Be(BootstrapOutcome.Provisioned);
        return result;
    }

    /// <summary>The bootstrap's own collaborators for <see cref="ActivatorUtilities"/>; the clock starter comes from the host's DI.</summary>
    private static object[] ServiceArguments(PulseDbContext context) =>
    [
        Options.Create(new BootstrapOptions { Secret = Secret }),
        Options.Create(new DynamisIdentityProviderOptions { Accounts = new List<DynamisStaffAccount>() }),
        new SharedCredentialHasher(),
        new ParticipantPasswordHasher(),
        new OpsPersonaResolver(context),
        new PersonaCastSwitch(context, TimeProvider.System),
        ExerciseBaseDomain.None,
    ];

    private async Task<Guid> SeedLiveExerciseAsync(string hostname)
    {
        var exerciseId = Guid.NewGuid();
        await using var context = _fixture.CreateContext();
        context.Exercises.Add(new Exercise
        {
            OrganizationId = Organization.DefaultOrganizationId,
            Id = exerciseId,
            Name = "Bootstrapped Before The Fix",
            Hostname = hostname,
            TimeZone = "UTC",
            Status = "live",
        });
        await context.SaveChangesAsync();
        return exerciseId;
    }

    /// <summary>One "process": the clock and its persistence wired as <c>Program.cs</c> wires them, over the shared database.</summary>
    private ServiceProvider StartProcess(FakeTimeProvider time)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<TimeProvider>(time);
        services.AddDbContext<PulseDbContext>(options => options.UseSqlServer(_fixture.ConnectionString));
        services.AddExerciseScoping();
        services.AddExerciseClock();
        services.AddPauseTierSteering();
        services.AddSignalR();
        services.AddPauseParticipantOverlay();
        services.AddExerciseRuntimePersistence();
        services.Configure<ExerciseRuntimePersistenceOptions>(options => options.RehydrateRetryBudgetSeconds = 0);
        return services.BuildServiceProvider();
    }
}
