namespace Pulse.WebApi.Tests.Features.ExerciseConfiguration.Lifecycle;

using System;
using System.Collections.Generic;
using System.Text.Json;
using FluentAssertions;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Xunit;

/// <summary>
/// #941 (JD-16), the pure half: the <c>Lifecycle:EndLockedExerciseIds</c> setting, the allowed-transition rule that
/// drops End for a locked exercise and keeps every other edge, the DI registration and the wire field. No database,
/// so plain <see cref="FactAttribute"/>s outside <c>MsSqlCollection</c>; the SQL-backed service and route halves live in
/// <see cref="ExerciseLifecycleServiceTests"/> and <see cref="ExerciseLifecycleEndpointsTests"/>.
/// </summary>
public sealed class ExerciseEndLockTests
{
    private static readonly Guid DemoA = Guid.Parse("7e1c2f00-1111-4222-8333-444455556666");
    private static readonly Guid DemoB = Guid.Parse("0b9d3a10-aaaa-4bbb-8ccc-dddd00001111");

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("   ")]
    [InlineData(" , ,")]
    public void AnEmptySetting_LocksNothing(string? raw)
    {
        var endLock = Build(raw);

        endLock.Count.Should().Be(0, "an environment that does not set the value must behave exactly as before");
        endLock.IsLocked(DemoA).Should().BeFalse();
    }

    [Fact]
    public void TwoIds_WithSpacesAndATrailingComma_AreBothLocked_AndNothingElseIs()
    {
        var endLock = Build($" {DemoA} ,{DemoB.ToString().ToUpperInvariant()}, ");

        endLock.Count.Should().Be(2);
        endLock.IsLocked(DemoA).Should().BeTrue();
        endLock.IsLocked(DemoB).Should().BeTrue("GUIDs compare without regard to case");
        endLock.IsLocked(Guid.NewGuid()).Should().BeFalse("other exercises keep End (AC 2)");
    }

    [Fact]
    public void ABadEntry_IsIgnoredAndReported_WithoutLosingTheGoodOnes()
    {
        var locked = ExerciseEndLock.Parse($"not-a-guid,{DemoA},{Guid.Empty}", out var ignored);

        locked.Should().BeEquivalentTo([DemoA]);
        ignored.Should().Equal(["not-a-guid", Guid.Empty.ToString()], "one typo must not take the API down");
    }

    [Fact]
    public void TheEmptyGuid_IsNeverLocked() =>
        ExerciseEndLock.None.IsLocked(Guid.Empty).Should().BeFalse();

    [Theory]
    [InlineData("live", new[] { "paused" })]
    [InlineData("paused", new[] { "live" })]
    [InlineData("staged", new[] { "live", "build" })]
    [InlineData("completed", new[] { "archived", "live" })]
    public void ALockedExercise_LosesOnlyEnd(string from, string[] expected) =>
        ExerciseLifecycleService.AllowedFrom(from, firstLiveAt: null, endLocked: true).Should().Equal(
            expected, "only completed (EndEx) is removed; Start, pause, resume and archive are untouched");

    [Theory]
    [InlineData("live", new[] { "paused", "completed" })]
    [InlineData("paused", new[] { "live", "completed" })]
    public void AnUnlockedExercise_KeepsEnd(string from, string[] expected) =>
        ExerciseLifecycleService.AllowedFrom(from, firstLiveAt: null).Should().Equal(expected);

    [Fact]
    public void ALockedExercise_StillGetsTheResetRetireEdge()
    {
        var allowed = ExerciseLifecycleService.AllowedFrom("build", DateTimeOffset.UtcNow, endLocked: true);

        allowed.Should().Equal(["staged", "archived"], "the lock only ever removes completed");
    }

    [Fact]
    public void IsAllowed_RefusesEnd_OnlyWhenLocked()
    {
        ExerciseLifecycleService.IsAllowed("live", "completed", null, endLocked: true).Should().BeFalse();
        ExerciseLifecycleService.IsAllowed("live", "completed", null, endLocked: false).Should().BeTrue();
        ExerciseLifecycleService.IsAllowed("live", "paused", null, endLocked: true).Should().BeTrue();
    }

    [Fact]
    public void AddExerciseLifecycle_ReadsTheLockFromConfiguration_AsASingleton()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                ["Lifecycle:EndLockedExerciseIds"] = $"{DemoA},{DemoB}",
            })
            .Build();
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddSingleton<IConfiguration>(configuration);
        services.AddExerciseLifecycle();

        using var provider = services.BuildServiceProvider();
        var endLock = provider.GetRequiredService<ExerciseEndLock>();

        endLock.IsLocked(DemoA).Should().BeTrue();
        endLock.IsLocked(DemoB).Should().BeTrue();
        provider.GetRequiredService<ExerciseEndLock>().Should().BeSameAs(endLock, "the setting is read once");
    }

    [Fact]
    public void AddExerciseLifecycle_WithNoConfiguration_ResolvesAnEmptyLock()
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddExerciseLifecycle();

        using var provider = services.BuildServiceProvider();

        provider.GetRequiredService<ExerciseEndLock>().Count.Should().Be(0);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void TheWireShape_CarriesEndLocked(bool endLocked)
    {
        var snapshot = new ExerciseLifecycleSnapshot(
            DemoA,
            "live",
            "live",
            ExerciseLifecycleService.AllowedFrom("live", null, endLocked),
            ExerciseLifecycleStates.BehaviourOf("live"),
            endLocked);

        var json = JsonSerializer.SerializeToElement(ExerciseLifecycleDto.FromSnapshot(snapshot));

        json.GetProperty("endLocked").GetBoolean().Should().Be(endLocked);
    }

    private static ExerciseEndLock Build(string? raw) =>
        new(
            Options.Create(new ExerciseEndLockOptions { EndLockedExerciseIds = raw }),
            NullLogger<ExerciseEndLock>.Instance);
}
