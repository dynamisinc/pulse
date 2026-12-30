namespace Pulse.WebApi.Tests.Features.ExerciseResolution;

using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using FluentAssertions;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.ExerciseResolution;

/// <summary>
/// #322: the CORS check's address list is read once per lifetime whatever is asked, picks up a new exercise without a
/// restart, and allows nothing when it cannot be read.
/// </summary>
public class ExerciseSiteDirectoryTests
{
    [Fact]
    public async Task KnowsBothAddressesOfAnExercise_AndNoOthers()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", "branded.example.com");

        (await harness.AskAsync("one.example.com")).Should().BeTrue();
        (await harness.AskAsync("branded.example.com")).Should().BeTrue();
        (await harness.AskAsync("other.example.com")).Should().BeFalse();
    }

    [Fact]
    public async Task ReadsTheDatabaseOncePerLifetime_HoweverManyOriginsAsk()
    {
        using var harness = new Harness();

        await Task.WhenAll(Enumerable.Range(0, 50).Select(i => harness.AskAsync($"invented-{i}.example.com")));
        harness.Reads.Should().Be(1, "invented origins must not become a database load");

        harness.Clock.Advance(ExerciseSiteDirectory.Lifetime);
        await harness.AskAsync("invented.example.com");
        harness.Reads.Should().Be(2);
    }

    [Fact]
    public async Task ANewExercise_IsKnownAfterOneLifetime_WithoutARestart()
    {
        using var harness = new Harness();
        (await harness.AskAsync("new.example.com")).Should().BeFalse();

        await harness.AddAsync("new.example.com", null);
        harness.Clock.Advance(ExerciseSiteDirectory.Lifetime);

        (await harness.AskAsync("new.example.com")).Should().BeTrue();
    }

    [Fact]
    public async Task AFailedRead_AllowsNothing_AndIsRetriedAfterTheDelay()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", null);
        harness.Fail = true;

        (await harness.AskAsync("one.example.com")).Should().BeFalse("fail closed");
        harness.Fail = false;
        (await harness.AskAsync("one.example.com")).Should().BeFalse("the failure is remembered briefly");
        harness.Reads.Should().Be(1);

        harness.Clock.Advance(ExerciseSiteDirectory.RetryDelay);
        (await harness.AskAsync("one.example.com")).Should().BeTrue();
    }

    [Fact]
    public async Task AFailedRefresh_KeepsTheLastGoodList()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", null);
        (await harness.AskAsync("one.example.com")).Should().BeTrue();

        harness.Fail = true;
        harness.Clock.Advance(ExerciseSiteDirectory.Lifetime);

        (await harness.AskAsync("one.example.com")).Should().BeTrue("one database blip must not block a known site");
        (await harness.AskAsync("other.example.com")).Should().BeFalse();
        harness.Reads.Should().Be(2);

        harness.Fail = false;
        await harness.AddAsync("other.example.com", null);
        harness.Clock.Advance(ExerciseSiteDirectory.RetryDelay);
        (await harness.AskAsync("other.example.com")).Should().BeTrue("the next good read replaces the old list");
    }

    [Fact]
    public async Task ACallerThatHungUp_StillLeavesTheListForOthers()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", null);

        await harness.AskAsync("one.example.com", new CancellationToken(canceled: true));

        (await harness.AskAsync("one.example.com")).Should().BeTrue();
        harness.Reads.Should().Be(1);
    }

    [Fact]
    public async Task WhileOneCallerRefreshes_AKnownSiteIsNotHeldUp_AndANewOneWaitsForTheRead()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", null);
        await harness.AskAsync("one.example.com");
        await harness.AddAsync("new.example.com", null);
        harness.Clock.Advance(ExerciseSiteDirectory.Lifetime);

        using var gate = new ManualResetEventSlim();
        harness.Gate = gate;
        var slow = Task.Run(() => harness.AskAsync("one.example.com"));
        Task<bool>? isNew = null;
        try
        {
            SpinWait.SpinUntil(() => harness.Reads == 2, TimeSpan.FromSeconds(10)).Should().BeTrue();
            (await harness.AskAsync("one.example.com").WaitAsync(TimeSpan.FromSeconds(10))).Should().BeTrue();
            isNew = harness.AskAsync("new.example.com");
            isNew.IsCompleted.Should().BeFalse("the old list cannot say no to an exercise created since");
        }
        finally
        {
            gate.Set();
        }

        (await slow).Should().BeTrue();
        (await isNew).Should().BeTrue();
        harness.Reads.Should().Be(2, "the waiting caller uses the read already running");
    }

    [Fact]
    public async Task AnInvalidationDuringARead_EvenTheFirst_MakesThatReadOld()
    {
        using var harness = new Harness();
        await harness.AddAsync("one.example.com", null);
        using var gate = new ManualResetEventSlim();
        harness.Gate = gate;
        var running = Task.Run(() => harness.AskAsync("one.example.com"));
        try
        {
            SpinWait.SpinUntil(() => harness.Reads == 1, TimeSpan.FromSeconds(10)).Should().BeTrue();
            harness.Invalidate();
        }
        finally
        {
            gate.Set();
        }

        await running;
        await harness.AskAsync("new.example.com");
        await harness.AskAsync("new.example.com");
        harness.Reads.Should().Be(2, "the first list may have missed the change, the second is held as usual");
    }

    private sealed class Harness : IServiceScopeFactory, IDisposable
    {
        private readonly ServiceProvider _services;
        private readonly ExerciseSiteDirectory _directory;

        public Harness()
        {
            var name = Guid.NewGuid().ToString();
            _services = new ServiceCollection()
                .AddExerciseScoping()
                .AddDbContext<PulseDbContext>(options => options.UseInMemoryDatabase(name))
                .BuildServiceProvider();
            _directory = new ExerciseSiteDirectory(this, Clock, NullLogger<ExerciseSiteDirectory>.Instance, ExerciseBaseDomain.None);
        }

        public StepClock Clock { get; } = new();

        public bool Fail { get; set; }

        public int Reads { get; private set; }

        public ManualResetEventSlim? Gate { get; set; }

        public Task<bool> AskAsync(string host, CancellationToken cancellationToken = default)
            => _directory.IsExerciseAddressAsync(host, cancellationToken).AsTask();

        public void Invalidate() => _directory.Invalidate();

        public IServiceScope CreateScope()
        {
            Reads++;
            if (Gate?.Wait(TimeSpan.FromSeconds(30)) == false)
            {
                throw new TimeoutException("the gate was never opened");
            }

            return Fail ? throw new InvalidOperationException("database unavailable") : _services.CreateScope();
        }

        public async Task AddAsync(string hostname, string? brandedDomain)
        {
            await using var scope = _services.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
            db.Exercises.Add(new Exercise
            {
                Id = Guid.NewGuid(),
                OrganizationId = Organization.DefaultOrganizationId,
                Name = "E",
                Hostname = hostname,
                BrandedDomain = brandedDomain,
                TimeZone = "UTC",
                Status = "active",
            });
            await db.SaveChangesAsync();
        }

        public void Dispose()
        {
            _directory.Dispose();
            _services.Dispose();
        }
    }

    private sealed class StepClock : TimeProvider
    {
        private long _ticks = 1;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;

        public override long GetTimestamp() => _ticks;

        public void Advance(TimeSpan by) => _ticks += by.Ticks;
    }
}
