namespace Pulse.WebApi.Tests.Features.EngineRuntime.Steering;

using System;
using System.Linq;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.ParticipantShell;
using Xunit;

/// <summary>
/// Composition-root guard for <see cref="PauseOverlayServiceCollectionExtensions.AddPauseParticipantOverlay"/>
/// (world-steering/08). Docker-free (<see cref="FactAttribute"/>).
///
/// <para><b>Why a DI-RESOLUTION test, not just a descriptor assertion.</b> The #310→#317 gap was a slice that
/// merged fully green while its registration never actually took effect. Here the specific hazard is that story
/// 07's <see cref="NullPauseOverlayPublisher"/> silently survives, in which case every Freeze would still publish
/// NOTHING and no participant would ever see the holding page — with all unit tests passing. So these tests build
/// a real provider and assert the RESOLVED <see cref="IPauseOverlayPublisher"/> is the live implementation, in
/// BOTH wiring orders, and then drive a real <see cref="PauseTierRegistry"/> Freeze end-to-end through it.</para>
/// </summary>
public sealed class PauseOverlayCompositionTests
{
    [Fact]
    public void AddPauseParticipantOverlay_RegistersTheStoreAndTierReaderAsSingletons()
    {
        var services = new ServiceCollection();

        services.AddPauseParticipantOverlay();

        services.Should().Contain(
            descriptor => descriptor.ServiceType == typeof(OverlayStateService)
                && descriptor.Lifetime == ServiceLifetime.Singleton,
            "the overlay store is in-memory runtime state — one per host, like PauseTierRegistry/ExerciseClockService");
        services.Should().Contain(
            descriptor => descriptor.ServiceType == typeof(PauseTierReader)
                && descriptor.Lifetime == ServiceLifetime.Singleton);
        services.Should().Contain(
            descriptor => descriptor.ServiceType == typeof(IPauseOverlayPublisher)
                && descriptor.ImplementationType == typeof(PauseOverlayPublisher)
                && descriptor.Lifetime == ServiceLifetime.Singleton);
    }

    [Fact]
    public void AddPauseParticipantOverlay_AfterStory07_ReplacesTheNoOpDefault()
    {
        var services = new ServiceCollection();
        services.AddPauseTierSteering();

        services.AddPauseParticipantOverlay();

        services.Where(descriptor => descriptor.ServiceType == typeof(IPauseOverlayPublisher))
            .Should().ContainSingle()
            .Which.ImplementationType.Should().Be(
                typeof(PauseOverlayPublisher),
                "RemoveAll + AddSingleton must leave the REAL publisher as the sole IPauseOverlayPublisher");
    }

    [Fact]
    public void AddPauseParticipantOverlay_BeforeStory07_StillWins()
    {
        var services = new ServiceCollection();

        services.AddPauseParticipantOverlay();
        services.AddPauseTierSteering();

        services.Where(descriptor => descriptor.ServiceType == typeof(IPauseOverlayPublisher))
            .Should().ContainSingle()
            .Which.ImplementationType.Should().Be(
                typeof(PauseOverlayPublisher),
                "story 07's default is a TryAddSingleton, so it no-ops when the real publisher is already there — "
                + "the wiring order the orchestrator chooses cannot silently disable participant-visible Freeze");
    }

    [Fact]
    public async Task AddPauseTierSteering_Alone_StillResolvesAWorkingNoOpPublisher()
    {
        // WR-001: story 07 must stay standalone-green BY ASSERTION. Its own HTTP suite now wires this story's
        // slice (so it can follow a Freeze POST all the way to the participant read), which left nothing proving
        // that AddPauseTierSteering() ALONE resolves a usable IPauseOverlayPublisher — i.e. that deleting its
        // TryAddSingleton default would be a startup failure. This is that proof, without Docker or a database.
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddExerciseClock();
        services.AddPauseTierSteering();

        using var provider = services.BuildServiceProvider(validateScopes: true);

        var publisher = provider.GetRequiredService<IPauseOverlayPublisher>();
        publisher.Should().BeOfType<NullPauseOverlayPublisher>(
            "story 07's default is the no-op; only story 08's AddPauseParticipantOverlay() replaces it");
        provider.GetRequiredService<PauseTierRegistry>().Should().NotBeNull(
            "a story-07-only host must still be constructible");

        var act = async () => await publisher.PublishAsync(
            new PauseTierTransition(
                Guid.NewGuid(), PauseTier.Running, PauseTier.Freeze, "human-controller-01", "out-of-fiction"));

        await act.Should().NotThrowAsync("the no-op default publishes nothing, safely");
    }

    [Fact]
    public void ResolvedPauseOverlayPublisher_IsTheRealImplementation_NotTheNoOpDefault()
    {
        using var provider = BuildProvider();

        provider.GetRequiredService<IPauseOverlayPublisher>().Should()
            .BeOfType<PauseOverlayPublisher>()
            .And.NotBeOfType<NullPauseOverlayPublisher>(
                "a surviving NullPauseOverlayPublisher would mean a Freeze publishes nothing and no participant "
                + "ever sees the holding page — the exact class of silent gap #310→#317 taught us to assert");
    }

    [Fact]
    public void ResolvingThePauseTierRegistry_DoesNotDeadlockOnTheOverlayPublisherCycle()
    {
        using var provider = BuildProvider();

        var registry = provider.GetRequiredService<PauseTierRegistry>();

        registry.Should().NotBeNull(
            "PauseTierRegistry depends on IPauseOverlayPublisher and the real publisher needs the registry's tier — "
            + "the PauseTierReader delegate resolves it lazily precisely so this graph is constructible");
        provider.GetRequiredService<OverlayStateService>().Should().BeSameAs(
            provider.GetRequiredService<OverlayStateService>(), "one overlay store per host");
    }

    [Fact]
    public async Task AFreezeThroughTheWiredRegistry_WritesTheParticipantOverlay_PerExercise()
    {
        // The full server-side chain as the orchestrator will wire it: POST -> PauseTierRegistry.SetTierAsync ->
        // IPauseOverlayPublisher (the real one) -> OverlayStateService, which GET /api/overlay-state serves.
        using var provider = BuildProvider();
        var registry = provider.GetRequiredService<PauseTierRegistry>();
        var overlayState = provider.GetRequiredService<OverlayStateService>();
        var exerciseA = Guid.NewGuid();
        var exerciseB = Guid.NewGuid();
        var clockStart = new PauseClockStart(DateTimeOffset.UtcNow, TimeZoneInfo.Utc);

        var frozen = await registry.SetTierAsync(
            exerciseA, PauseTier.Freeze, "human-controller-01", clockStart, "in-fiction");

        frozen.Outcome.Should().Be(PauseTierOutcome.Applied);
        overlayState.Get(exerciseA).State.Should().Be(
            "pause", "AC1: the Freeze transition now writes the per-exercise overlay state");
        overlayState.Get(exerciseA).Register.Should().Be(
            "in-fiction",
            "AC1: the controller's SELECTED register survives the whole DI-wired chain — request -> registry -> "
            + "transition -> publisher -> store");
        overlayState.Get(exerciseB).State.Should().Be(
            "none", "COR-001: exercise B's participants must be untouched by A's Freeze");

        var resumed = await registry.SetTierAsync(exerciseA, PauseTier.Running, "human-controller-01", clockStart);

        resumed.Outcome.Should().Be(PauseTierOutcome.Applied);
        overlayState.Get(exerciseA).State.Should().Be("none", "AC3: Resume clears the participant holding page");
    }

    /// <summary>#390: whichever order the two slices are wired in, the overlay pusher observes lifecycle transitions.</summary>
    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void AddPauseParticipantOverlay_AddsTheOverlayPusherOnce_InEitherOrder(bool lifecycleFirst)
    {
        var services = new ServiceCollection();
        if (lifecycleFirst)
        {
            services.AddExerciseLifecycle();
            services.AddPauseParticipantOverlay();
        }
        else
        {
            services.AddPauseParticipantOverlay();
            services.AddExerciseLifecycle();
        }

        services.Where(descriptor => descriptor.ServiceType == typeof(IExerciseLifecycleTransitionObserver))
            .Should().ContainSingle()
            .Which.Should().Match<ServiceDescriptor>(
                descriptor => descriptor.ImplementationType == typeof(LifecycleOverlayPublisher)
                    && descriptor.Lifetime == ServiceLifetime.Singleton,
                "the pusher is a singleton (it resolves the scoped projection in its own scope), whatever the order");
    }

    /// <summary>engine-runtime/09: the seam holds several observers; registering one never evicts another's.</summary>
    [Fact]
    public void AddPauseParticipantOverlay_KeepsTheClockStarter_AndIsIdempotent()
    {
        var services = new ServiceCollection();

        services.AddPauseParticipantOverlay();
        services.AddExerciseClock();
        services.AddPauseParticipantOverlay();
        services.AddExerciseClock();

        services.Where(descriptor => descriptor.ServiceType == typeof(IExerciseLifecycleTransitionObserver))
            .Select(descriptor => descriptor.ImplementationType)
            .Should().BeEquivalentTo([typeof(LifecycleOverlayPublisher), typeof(StartClockOnLiveObserver)]);
    }

    /// <summary>
    /// <c>AddPauseParticipantOverlay()</c> must register the <see cref="ExerciseLifecycleStatusReader"/> the
    /// publisher's CR-001 precedence gate reads. Without it the publisher is unconstructible — and this is the only
    /// Docker-free place that says so, since the real reader's behaviour needs a database.
    /// </summary>
    [Fact]
    public void AddPauseParticipantOverlay_RegistersTheLifecycleStatusReaderThePrecedenceGateNeeds()
    {
        var services = new ServiceCollection();

        services.AddPauseParticipantOverlay();

        services.Should().Contain(
            descriptor => descriptor.ServiceType == typeof(ExerciseLifecycleStatusReader)
                && descriptor.Lifetime == ServiceLifetime.Singleton,
            "the singleton publisher reaches request-scoped persistence through this delegate — a missing "
            + "registration would make every Freeze throw rather than publish");
    }

    /// <summary>
    /// A provider wired exactly as <c>Program.cs</c> will be: SignalR (the shared <c>ExerciseRealtimeHub</c>'s
    /// <c>IHubContext</c> source — this feature adds no second hub), the shipped exercise clock, story 07's
    /// pause-tier steering, then this story's overlay swap.
    /// </summary>
    /// <remarks>
    /// The <see cref="ExerciseLifecycleStatusReader"/> is REPLACED with a fixed "running world" stub. The real one
    /// registered by <c>AddPauseParticipantOverlay()</c> opens a scope and reads <c>PulseDbContext</c>, which this
    /// deliberately database-free provider has never registered — so the genuine reader would throw, the
    /// publisher's own <c>catch</c> would swallow it, and these tests would silently assert nothing. Its
    /// REGISTRATION is asserted just above; its BEHAVIOUR (and the whole precedence matrix through it) is proven
    /// against real SQL in <see cref="PauseTierEndpointsTests"/> and unit-level in
    /// <see cref="PauseOverlayPublisherTests"/>.
    /// </remarks>
    private static ServiceProvider BuildProvider()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSignalR();
        services.AddExerciseClock();
        services.AddPauseTierSteering();
        services.AddPauseParticipantOverlay();

        services.Replace(ServiceDescriptor.Singleton<ExerciseLifecycleStatusReader>(
            _ => (exerciseId, cancellationToken) => Task.FromResult<string?>("live")));

        // WR-002: the composed reader also reads PulseDbContext in production; stubbed for the same reason.
        services.Replace(ServiceDescriptor.Singleton<ComposedOverlayStateReader>(
            _ => (exerciseId, cancellationToken) => Task.FromResult(new OverlayStateResponse())));

        return services.BuildServiceProvider(validateScopes: true);
    }
}
