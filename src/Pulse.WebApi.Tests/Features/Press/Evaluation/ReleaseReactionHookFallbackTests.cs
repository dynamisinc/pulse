namespace Pulse.WebApi.Tests.Features.Press.Evaluation;

using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Publishing;
using Pulse.WebApi.Tests.Features.Press.Authoring;
using Xunit;
using static Pulse.WebApi.Tests.Features.Press.Authoring.ReleaseAuthorWorld;

/// <summary>
/// Press-room story 12 (#748), the last fold over the reaction hooks' fallback build (real funnel, real <c>AddPress()</c>, EF
/// in-memory). When one hook's constructor throws, the others are built alone from their registrations; the observer disposes
/// only what it built from a TYPE registration, never a factory's result (which may be a container-owned singleton, W-1) or an
/// instance registration (S-3). And no hook runs when the release's exercise row cannot be read, so there is no tenant to pin
/// (S-3).
/// </summary>
public sealed class ReleaseReactionHookFallbackTests
{
    [Fact]
    public async Task AForwardingSingletonFactoryHook_IsNotDisposedByTheObserver_WhenAnotherHookThrows()
    {
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddSingleton<DisposableHook>();
            services.AddScoped<IReleaseReactionHook, ThrowingConstructorHook>();
            services.AddSingleton<IReleaseReactionHook>(provider => provider.GetRequiredService<DisposableHook>());
        });

        await PublishAsync(world);

        using var scope = world.Press.InA();
        var singleton = scope.Services.GetRequiredService<DisposableHook>();
        singleton.Calls.Should().Be(1, "the forwarded singleton still ran in the fallback");
        singleton.Disposed.Should().BeFalse("a factory's result may be shared: the container owns this singleton, not the observer");
    }

    [Fact]
    public async Task AnInstanceRegisteredHook_RunsInTheFallback_AndIsNotDisposedByTheObserver()
    {
        var instance = new DisposableHook();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddScoped<IReleaseReactionHook, ThrowingConstructorHook>();
            services.AddSingleton<IReleaseReactionHook>(instance);
        });

        await PublishAsync(world);

        instance.Calls.Should().Be(1);
        instance.Disposed.Should().BeFalse("an instance registration is never the observer's to dispose");
    }

    [Fact]
    public async Task ATypeRegisteredHook_BuiltByTheFallback_IsDisposedByTheObserver_AfterItRuns()
    {
        var sink = new DisposalSink();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddSingleton(sink);
            services.AddScoped<IReleaseReactionHook, ThrowingConstructorHook>();
            services.AddScoped<IReleaseReactionHook, TrackedTypeHook>();
        });

        await PublishAsync(world);

        sink.Ran.Should().ContainSingle("the type-registered hook ran once, built alone from its registration");
        sink.Disposed.Should().Contain(
            sink.Ran[0], "the observer built that object itself (the container never saw it), so the observer disposes it");
    }

    [Fact]
    public async Task NoHookRuns_WhenTheReleasesExerciseRowCannotBeRead_ThereIsNoTenantToPin()
    {
        var sink = new DisposalSink();
        using var world = await ReleaseAuthorWorld.CreateAsync(configure: services =>
        {
            services.AddSingleton(sink);
            services.AddScoped<IReleaseReactionHook, TrackedTypeHook>();
        });
        var draft = await world.CreateAsync();
        using (var scope = world.Press.InA())
        {
            scope.Db.Exercises.Remove(await scope.Db.Exercises.SingleAsync(e => e.Id == world.ExerciseId));
            await scope.Db.SaveChangesAsync();
        }

        await PublishAsync(world, draft);

        sink.Ran.Should().BeEmpty("without the exercise row the hook scope's organization cannot be pinned, so no hook runs");
    }

    private static async Task PublishAsync(ReleaseAuthorWorld world, ReleaseAuthorDto? draft = null)
    {
        var release = draft ?? await world.CreateAsync();
        using var scope = world.Press.InA();
        (await scope.Services.GetRequiredService<ReleasePublishService>()
            .PublishAsync(Author, Guid.Parse(release.Id), new ReleasePublishRequest { Confirmed = true, Version = release.Version }))
            .Outcome.Should().Be(ReleasePublishOutcome.Ok, "a hook never fails the publish");
    }

    public sealed class DisposableHook : IReleaseReactionHook, IDisposable
    {
        public int Calls { get; private set; }

        public bool Disposed { get; private set; }

        public void Dispose() => Disposed = true;

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default)
        {
            Calls++;
            return Task.CompletedTask;
        }
    }

    private sealed class DisposalSink
    {
        public List<object> Ran { get; } = [];

        public List<object> Disposed { get; } = [];
    }

    private sealed class TrackedTypeHook(DisposalSink sink) : IReleaseReactionHook, IDisposable
    {
        public void Dispose() => sink.Disposed.Add(this);

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default)
        {
            sink.Ran.Add(this);
            return Task.CompletedTask;
        }
    }

    private sealed class ThrowingConstructorHook : IReleaseReactionHook
    {
        public ThrowingConstructorHook() => throw new InvalidOperationException("a broken hook constructor");

        public Task OnReleasePublishedAsync(ReleasePublishedEvent published, CancellationToken cancellationToken = default) =>
            Task.CompletedTask;
    }
}
