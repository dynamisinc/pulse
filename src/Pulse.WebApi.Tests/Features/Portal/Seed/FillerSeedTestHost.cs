namespace Pulse.WebApi.Tests.Features.Portal.Seed;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Data.Extensions;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Content.Read;
using Pulse.WebApi.Features.Channels.Content.Staff;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.ExerciseConfiguration;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.News;
using Pulse.WebApi.Features.Portal;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Features.Social;
using Pulse.WebApi.Tests.Helpers;

/// <summary>
/// A TestServer host wired the way <c>Program.cs</c> wires the starter-pack seed (exercise-portal story 21): persistence +
/// exercise scoping, the exercise clock, <c>AddChannels()</c> (the REAL publish funnel), <c>AddNewsChannel()</c> (the REAL
/// article kind and its <c>article-rich</c> body profile) and <c>AddPortal()</c> + <c>MapPortal()</c> behind the shipped
/// staff and role filters, plus the participant read (<c>MapContentRead()</c>) and the staff content API
/// (<c>MapStaffContent()</c>) to look at the result from both worlds, against the shared real-SQL database. Only the edges
/// are doubled: the caller's identity and scope (switchable per call), a frozen wall clock (so the exercise clock does not
/// move), the media URL signer and the broadcaster.
/// </summary>
internal sealed class FillerSeedTestHost : IAsyncDisposable
{
    /// <summary>The scenario instant the exercise clock is started at, far from the wall clock.</summary>
    public static readonly DateTimeOffset ScenarioStart = new(2033, 9, 4, 8, 0, 0, TimeSpan.Zero);

    private readonly WebApplication _app;
    private readonly CallerHolder _caller;

    private FillerSeedTestHost(WebApplication app, CallerHolder caller, string connectionString)
    {
        _app = app;
        _caller = caller;
        ConnectionString = connectionString;
        Client = app.GetTestClient();
    }

    public HttpClient Client { get; }

    public string ConnectionString { get; }

    public IServiceProvider Services => _app.Services;

    /// <summary>The frozen wall clock (what an unstarted scenario clock starts at, absent a stored scenario instant).</summary>
    public ManualTimeProvider Time => _app.Services.GetRequiredService<ManualTimeProvider>();

    public FunnelFaults Faults => _app.Services.GetRequiredService<FunnelFaults>();

    public RecordingBroadcaster Broadcaster => _app.Services.GetRequiredService<RecordingBroadcaster>();

    public IExerciseClock Clock => _app.Services.GetRequiredService<IExerciseClock>();

    /// <summary>Makes every following request act in <paramref name="exerciseId"/> as <paramref name="staffUserId"/> (null = a participant).</summary>
    public void ActAs(Guid? exerciseId, Guid? staffUserId)
    {
        _caller.ExerciseId = exerciseId;
        _caller.StaffUserId = staffUserId;
    }

    public static async Task<FillerSeedTestHost> StartAsync(string connectionString)
    {
        var caller = new CallerHolder();

        var builder = WebApplication.CreateBuilder();
        builder.WebHost.UseTestServer();

        builder.Services.AddDbContext<PulseDbContext>(options => options.UseSqlServer(connectionString));
        builder.Services.AddExerciseScoping();
        builder.Services.AddExerciseClock();
        builder.Services.AddExerciseConfiguration();
        builder.Services.AddChannels();
        builder.Services.AddNewsChannel();
        builder.Services.AddExerciseLifecycle();
        builder.Services.AddPortal();

        builder.Services.RemoveAll<TimeProvider>();
        builder.Services.AddSingleton(new ManualTimeProvider(DateTimeOffset.UtcNow));
        builder.Services.AddSingleton<TimeProvider>(sp => sp.GetRequiredService<ManualTimeProvider>());
        builder.Services.AddSingleton<SignerProbe>();
        builder.Services.AddScoped<IMediaUrlSigner>(sp =>
            new FakeMediaUrlSigner(sp.GetRequiredService<IExerciseContext>(), sp.GetRequiredService<SignerProbe>()));
        builder.Services.AddSingleton<RecordingBroadcaster>();
        builder.Services.RemoveAll<IFeedBroadcaster>();
        builder.Services.AddSingleton<IFeedBroadcaster>(sp => sp.GetRequiredService<RecordingBroadcaster>());

        // The REAL funnel behind a pass-through decorator a test can arm (fail the Nth publish/schedule, or hold the first
        // creates at a barrier so two seeds race for certain). Unarmed, it changes nothing.
        var faults = new FunnelFaults();
        builder.Services.AddSingleton(faults);
        builder.Services.RemoveAll<IContentPublishService>();
        builder.Services.AddScoped<ContentPublishService>();
        builder.Services.AddScoped<IContentPublishService>(sp => new FaultyFunnel(sp.GetRequiredService<ContentPublishService>(), faults));

        builder.Services.AddScoped<StaffAssignmentService>();
        builder.Services.RemoveAll<ICurrentStaffSessionAccessor>();
        builder.Services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(
            caller.StaffUserId is { } staff
                ? new CurrentStaffSession { SessionId = Guid.NewGuid(), StaffUserId = staff }
                : null));
        builder.Services.RemoveAll<IExerciseContext>();
        builder.Services.AddScoped<IExerciseContext>(_ => new ExerciseContext { CurrentExerciseId = caller.ExerciseId });

        var app = builder.Build();

        app.UseExerciseLifecycleGating();
        app.MapPortal();
        app.MapContentRead();
        app.MapStaffContent();
        await app.StartAsync();

        return new FillerSeedTestHost(app, caller, connectionString);
    }

    /// <summary>A context outside any request, scoped to <paramref name="exerciseId"/>.</summary>
    public PulseDbContext Db(Guid? exerciseId)
    {
        var options = new DbContextOptionsBuilder<PulseDbContext>().UseSqlServer(ConnectionString).Options;
        return new PulseDbContext(options, new ExerciseContext { CurrentExerciseId = exerciseId });
    }

    /// <summary>
    /// Seeds an exercise with one staff user in <paramref name="role"/>, a news outlet unless told otherwise, and its clock
    /// started at <see cref="ScenarioStart"/> unless told otherwise.
    /// </summary>
    public async Task<SeededExercise> SeedExerciseAsync(
        string role = "controller",
        string enabledChannels = "social,portal,news,press,weather",
        bool withNewsOutlet = true,
        bool startClock = true,
        string status = "live",
        DateTimeOffset? storedScenarioTime = null)
    {
        var exerciseId = Guid.NewGuid();
        var staffUserId = Guid.NewGuid();
        await using (var db = Db(exerciseId))
        {
            db.Exercises.Add(new Exercise
            {
                OrganizationId = Organization.DefaultOrganizationId,
                Id = exerciseId,
                Name = "Fairhaven water",
                TimeZone = "UTC",
                Status = status,
                EnabledChannels = enabledChannels,
                CurrentScenarioTime = storedScenarioTime,
            });
            db.StaffUsers.Add(StaffTenantSeed.StaffUserFor(staffUserId));
            db.Enrollments.Add(NewEnrollment(exerciseId, staffUserId, role));
            if (withNewsOutlet)
            {
                db.Outlets.Add(ChannelRows.Outlet(exerciseId, slug: "metro-desk-9"));
            }

            await db.SaveChangesAsync();
        }

        if (startClock)
        {
            Clock.Start(exerciseId, ScenarioStart, TimeZoneInfo.Utc);
        }

        return new SeededExercise(exerciseId, staffUserId);
    }

    /// <summary>Enrolls another staff user in the exercise.</summary>
    public async Task<Guid> AddStaffAsync(Guid exerciseId, string role)
    {
        var staffUserId = Guid.NewGuid();
        await using var db = Db(exerciseId);
        db.StaffUsers.Add(StaffTenantSeed.StaffUserFor(staffUserId));
        db.Enrollments.Add(NewEnrollment(exerciseId, staffUserId, role));
        await db.SaveChangesAsync();
        return staffUserId;
    }

    public async Task AddOutletAsync(Guid exerciseId, string slug, string channelId)
    {
        await using var db = Db(exerciseId);
        db.Outlets.Add(ChannelRows.Outlet(exerciseId, slug, channelId));
        await db.SaveChangesAsync();
    }

    public async Task SetCityNameAsync(Guid exerciseId, string cityName)
    {
        await using var db = Db(exerciseId);
        db.PortalConfigs.Add(new PortalConfig
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            LayoutKey = "anchor",
            ModulesJson = "[]",
            CityName = cityName,
            Version = 1,
        });
        await db.SaveChangesAsync();
    }

    /// <summary>Every content item in the exercise, soft-deleted ones included.</summary>
    public async Task<List<ContentItem>> ItemsAsync(Guid exerciseId)
    {
        await using var db = Db(exerciseId);
        return await db.IncludingSoftDeleted<ContentItem>().AsNoTracking().ToListAsync();
    }

    /// <summary>Every content item that names <paramref name="exerciseId"/>, read past the filter (to prove isolation).</summary>
    public async Task<List<ContentItem>> ItemsIgnoringFiltersAsync(Guid exerciseId)
    {
        await using var db = Db(null);
        return await db.ContentItems.IgnoreQueryFilters().AsNoTracking().Where(item => item.ExerciseId == exerciseId).ToListAsync();
    }

    public async Task<List<TelemetryEvent>> ContentEventsAsync(Guid exerciseId)
    {
        await using var db = Db(exerciseId);
        return await db.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.EventType.StartsWith("content_"))
            .ToListAsync();
    }

    public Task<HttpResponseMessage> SeedAsync() =>
        Client.PostAsync(new Uri("/api/portal/filler/seed", UriKind.Relative), content: null);

    public Task<HttpResponseMessage> GetAsync(string path) => Client.GetAsync(new Uri(path, UriKind.Relative));

    public async ValueTask DisposeAsync()
    {
        Client.Dispose();
        await _app.DisposeAsync();
    }

    private static Enrollment NewEnrollment(Guid exerciseId, Guid staffUserId, string role) => new()
    {
        Id = Guid.NewGuid(),
        PersonId = staffUserId,
        ExerciseId = exerciseId,
        Role = role,
        CreatedAt = DateTimeOffset.UtcNow,
    };

    private sealed class CallerHolder
    {
        public Guid? ExerciseId { get; set; }

        public Guid? StaffUserId { get; set; }
    }
}

/// <summary>An exercise this host seeded and its staff user.</summary>
internal sealed record SeededExercise(Guid ExerciseId, Guid StaffUserId);

/// <summary>What a test arms on <see cref="FaultyFunnel"/>; one per host.</summary>
internal sealed class FunnelFaults
{
    private readonly TaskCompletionSource _released = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _publishCalls;
    private int _scheduleCalls;
    private int _createArrivals;
    private int _createCalls;
    private int _refusedCreates;

    /// <summary>The 1-based publish call that is refused (0 = none).</summary>
    public int FailPublishOnCall { get; set; }

    /// <summary>The 1-based schedule call that is refused (0 = none).</summary>
    public int FailScheduleOnCall { get; set; }

    /// <summary>The 1-based create call answered with a Conflict (a lock victim) without creating anything (0 = none).</summary>
    public int ConflictOnCreateCall { get; set; }

    /// <summary>The 1-based publish call answered with a Conflict (a lock victim) without publishing (0 = none).</summary>
    public int ConflictOnPublishCall { get; set; }

    /// <summary>
    /// The 1-based create calls that a "concurrent seed" wins: the article IS created (the ref is claimed) but this caller is
    /// answered with the Conflict a lost unique-index race gives.
    /// </summary>
    public ISet<int> LoseRaceOnCreateCalls { get; } = new HashSet<int>();

    /// <summary>
    /// The 1-based publish call that "another caller" wins: the item IS published, then this caller is answered with a
    /// Conflict (0 = none).
    /// </summary>
    public int PublishThenLoseOnCall { get; set; }

    /// <summary>Run once, just before the 1-based publish call <see cref="BeforePublishCall"/> goes through (null = none).</summary>
    public Func<Task>? BeforePublish { get; set; }

    /// <summary>The publish call <see cref="BeforePublish"/> runs before (0 = none).</summary>
    public int BeforePublishCall { get; set; }

    /// <summary>When positive, the first this-many creates wait for each other before going on (a two-party race).</summary>
    public int CreateBarrierParties { get; set; }

    /// <summary>Creates the real funnel refused (a lost race shows up here).</summary>
    public int RefusedCreates => Volatile.Read(ref _refusedCreates);

    /// <summary>Disarms every fault and restarts the call counts, so the next request's calls count from 1.</summary>
    public void Disarm()
    {
        Interlocked.Exchange(ref _publishCalls, 0);
        Interlocked.Exchange(ref _scheduleCalls, 0);
        Interlocked.Exchange(ref _createCalls, 0);
        FailPublishOnCall = 0;
        FailScheduleOnCall = 0;
        ConflictOnCreateCall = 0;
        ConflictOnPublishCall = 0;
        LoseRaceOnCreateCalls.Clear();
        PublishThenLoseOnCall = 0;
        BeforePublish = null;
        BeforePublishCall = 0;
        CreateBarrierParties = 0;
    }

    internal int NextCreateCall() => Interlocked.Increment(ref _createCalls);

    /// <summary>The next publish call's number.</summary>
    internal int NextPublishCall() => Interlocked.Increment(ref _publishCalls);

    internal bool RefuseSchedule() => FailScheduleOnCall > 0 && Interlocked.Increment(ref _scheduleCalls) == FailScheduleOnCall;

    internal async Task BeforeCreateAsync()
    {
        var parties = CreateBarrierParties;
        if (parties <= 0)
        {
            return;
        }

        var arrival = Interlocked.Increment(ref _createArrivals);
        if (arrival > parties)
        {
            return;
        }

        if (arrival == parties)
        {
            _released.TrySetResult();
        }

        await _released.Task.WaitAsync(TimeSpan.FromSeconds(20));
    }

    internal void Created(ContentPublishResult result)
    {
        if (result.Outcome != ContentPublishOutcome.Ok)
        {
            Interlocked.Increment(ref _refusedCreates);
        }
    }
}

/// <summary>A pass-through <see cref="IContentPublishService"/> over the real funnel, with the faults a test armed.</summary>
internal sealed class FaultyFunnel(IContentPublishService inner, FunnelFaults faults) : IContentPublishService
{
    private static readonly ContentPublishResult Refused =
        new() { Outcome = ContentPublishOutcome.Invalid, Errors = ["Injected test failure."] };

    private static readonly ContentPublishResult LockVictim =
        new() { Outcome = ContentPublishOutcome.Conflict, Errors = ["Injected lost race."] };

    public async Task<ContentPublishResult> CreateDraftAsync(
        ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        await faults.BeforeCreateAsync();
        var call = faults.NextCreateCall();
        if (call == faults.ConflictOnCreateCall)
        {
            faults.Created(LockVictim);
            return LockVictim;
        }

        var result = await inner.CreateDraftAsync(request, caller, cancellationToken);
        if (faults.LoseRaceOnCreateCalls.Contains(call) && result.Outcome == ContentPublishOutcome.Ok)
        {
            result = LockVictim; // the article exists, as if a concurrent seed created it first
        }

        faults.Created(result);
        return result;
    }

    public async Task<ContentPublishResult> PublishAsync(
        Guid id, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        var call = faults.NextPublishCall();
        if (call == faults.BeforePublishCall && faults.BeforePublish is { } hook)
        {
            await hook();
        }

        if (call == faults.FailPublishOnCall)
        {
            return Refused;
        }

        if (call == faults.ConflictOnPublishCall)
        {
            return LockVictim;
        }

        var result = await inner.PublishAsync(id, options, caller, cancellationToken);
        return call == faults.PublishThenLoseOnCall && result.Outcome == ContentPublishOutcome.Ok ? LockVictim : result;
    }

    public Task<ContentPublishResult> ScheduleAsync(
        Guid id, string scenarioTime, PublishOptions? options, ContentCaller caller, CancellationToken cancellationToken = default) =>
        faults.RefuseSchedule() ? Task.FromResult(Refused) : inner.ScheduleAsync(id, scenarioTime, options, caller, cancellationToken);

    public Task<ContentPublishResult> UpdateDraftAsync(
        Guid id, ContentWriteRequest request, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.UpdateDraftAsync(id, request, caller, cancellationToken);

    public Task<ContentPublishResult> UpdateDraftAsync(
        Guid id, ContentWriteRequest request, ContentCaller caller, DraftUpdateOptions? options, CancellationToken cancellationToken = default) =>
        inner.UpdateDraftAsync(id, request, caller, options, cancellationToken);

    public Task<ContentPublishResult> UnscheduleAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.UnscheduleAsync(id, caller, cancellationToken);

    public Task<ContentPublishResult> RetractAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.RetractAsync(id, caller, cancellationToken);

    public Task<ContentPublishResult> RestoreAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.RestoreAsync(id, caller, cancellationToken);

    public Task<ContentPublishResult> ReviseAsync(
        Guid id, ReviseOptions options, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.ReviseAsync(id, options, caller, cancellationToken);

    public Task<ContentPublishResult> SoftDeleteAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default) =>
        inner.SoftDeleteAsync(id, caller, cancellationToken);

    public Task<ContentPublishResult> SoftDeleteAsync(
        Guid id, ContentCaller caller, SoftDeleteOptions? options, CancellationToken cancellationToken = default) =>
        inner.SoftDeleteAsync(id, caller, options, cancellationToken);
}
