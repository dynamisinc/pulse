namespace Pulse.WebApi.Tests.Features.Weather.Delivery;

using Pulse.WebApi.Features.Weather.Delivery;
using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Weather;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.Channels.Publish;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;
using Pulse.WebApi.Tests.Features.Identity.Staff;
using Pulse.WebApi.Tests.Features.Weather.Kinds;

/// <summary>
/// Weather story 04 harness (no Docker): the REAL funnel (<c>AddChannels()</c>), the REAL alert source (story 10's
/// <c>AlertService</c>, so alerts are rows with telemetry), and the REAL weather kinds, planner and observer
/// (<c>AddWeather()</c>), over the EF in-memory provider with the central exercise filter and write guard. The native
/// exercise clock runs on a manual wall clock. The paired poster is a recording fake by default, so the post ACs are proved
/// against the <see cref="IPairedSocialPoster"/> seam; <c>Create(realPoster: true)</c> uses channels-foundation story 18's
/// REAL poster and post ingest funnel instead (<see cref="WeatherDeliveryRealPosterTests"/>). Two exercises (A, the
/// caller's, and B) each have a Weather Desk outlet paired with its own <c>@WeatherDesk</c> persona, and the three fixture
/// zones.
/// </summary>
internal sealed class WeatherDeliveryHarness : IDisposable
{
    /// <summary>The scenario instant the clock starts at: before the fixture products' effective/expiry window.</summary>
    public static readonly DateTimeOffset ScenarioStart = new(2026, 12, 2, 14, 0, 0, TimeSpan.Zero);

    public static readonly DateTimeOffset WallStart = new(2031, 3, 1, 9, 0, 0, TimeSpan.Zero);

    public static readonly ContentCaller Controller = new() { Origin = "controller", ActingHumanId = "human-forecaster" };

    private readonly ServiceProvider _root;

    private WeatherDeliveryHarness(ServiceProvider root, ManualTimeProvider time, ExerciseClockService clock, ListLoggerProvider logs)
    {
        _root = root;
        Time = time;
        Clock = clock;
        Logs = logs;
    }

    public Guid ExerciseId { get; } = Guid.NewGuid();

    public Guid OtherExerciseId { get; } = Guid.NewGuid();

    public Guid OutletId { get; private set; }

    public Guid OtherOutletId { get; private set; }

    /// <summary>A's <c>@WeatherDesk</c> persona (the Weather Desk outlet's paired persona).</summary>
    public Guid WeatherDeskPersonaId { get; private set; }

    /// <summary>B's <c>@WeatherDesk</c> persona.</summary>
    public Guid OtherWeatherDeskPersonaId { get; private set; }

    public ManualTimeProvider Time { get; }

    public ExerciseClockService Clock { get; }

    public RecordingBroadcaster Broadcaster { get; } = new();

    public FakePairedPoster Poster { get; } = new();

    public ThrowingPairedPoster ThrowingPoster { get; } = new();

    public bool PosterThrows { get; set; }

    /// <summary>
    /// Moves A's scenario clock one minute before each <see cref="IssueAsync"/> publish (gate-1 L-3), so PUBLISH ORDER decides
    /// which product is newer. Off = a paused clock, where the 03 tie-break (creation instant, then slug) decides.
    /// </summary>
    public bool AdvanceBetweenIssuances { get; set; } = true;

    public ListLoggerProvider Logs { get; }

    public static WeatherDeliveryHarness Create(
        bool withAlertRaiser = true, Action<IServiceCollection>? configure = null, bool realPoster = false)
    {
        var time = new ManualTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var services = new ServiceCollection();
        var dbName = Guid.NewGuid().ToString();
        var logs = new ListLoggerProvider();
        WeatherDeliveryHarness? harness = null;

        services.AddLogging(logging => logging.AddProvider(logs));
        services.AddSingleton<IConfiguration>(new ConfigurationBuilder().Build()); // the alert options bind to it
        services.AddSingleton<TimeProvider>(time);
        services.AddSingleton<IExerciseClock>(clock);
        services.AddScoped<ExerciseContext>();
        services.AddScoped<IExerciseContext>(provider => provider.GetRequiredService<ExerciseContext>());
        services.AddScoped<IOrganizationContext>(_ => new OrganizationContext { CurrentOrganizationId = Organization.DefaultOrganizationId });
        services.AddDbContext<PulseDbContext>(options => options.UseInMemoryDatabase(dbName));
        services.AddSingleton<IFeedBroadcaster>(_ => harness!.Broadcaster);
        services.AddScoped<ICurrentStaffSessionAccessor>(_ => new StubCurrentStaffSessionAccessor(null));
        if (!realPoster)
        {
            // Registered BEFORE AddChannels(), whose TryAdd then keeps this fake instead of story 18's real poster.
            services.AddScoped<IPairedSocialPoster>(_ => harness!.PosterThrows ? harness.ThrowingPoster : harness.Poster);
        }

        services.AddChannels();
        services.AddWeather();
        if (!withAlertRaiser)
        {
            services.RemoveAll<IAlertRaiser>();
        }

        configure?.Invoke(services);

        harness = new WeatherDeliveryHarness(services.BuildServiceProvider(), time, clock, logs);
        harness.Seed();
        return harness;
    }

    /// <summary>A request-like scope resolved to <paramref name="exerciseId"/>, ExerciseContext set before anything else.</summary>
    public Scope In(Guid? exerciseId)
    {
        var scope = _root.CreateScope();
        scope.ServiceProvider.GetRequiredService<ExerciseContext>().CurrentExerciseId = exerciseId;
        return new Scope(scope);
    }

    public Scope InA() => In(ExerciseId);

    /// <summary>Moves exercise A's scenario clock forward (a forward jump).</summary>
    public void Jump(TimeSpan by) => Clock.Jump(ExerciseId, (int)by.TotalMinutes);

    public ContentWriteRequest Request(JsonObject payload, string headline, Guid? outletId = null) => new()
    {
        Kind = ChannelVocabulary.KindWeatherProduct,
        OutletId = (outletId ?? OutletId).ToString(),
        Headline = headline,
        BodyHtml = "Radar indicated rotation near the county line.",
        Payload = payload,
    };

    /// <summary>Creates a draft product in A and returns its id.</summary>
    public async Task<Guid> DraftAsync(JsonObject payload, string headline)
    {
        using var scope = InA();
        var result = await scope.Funnel.CreateDraftAsync(Request(payload, headline), Controller);
        if (result.Outcome != ContentPublishOutcome.Ok)
        {
            throw new InvalidOperationException($"Create failed: {result.Outcome} {string.Join("; ", result.Errors)}");
        }

        return Guid.Parse(result.Item!.Id);
    }

    /// <summary>Creates a draft product in A; null when the funnel refuses the write.</summary>
    public async Task<Guid?> DraftAsyncOrNull(JsonObject payload, string headline)
    {
        using var scope = InA();
        var result = await scope.Funnel.CreateDraftAsync(Request(payload, headline), Controller);
        return result.Outcome == ContentPublishOutcome.Ok ? Guid.Parse(result.Item!.Id) : null;
    }

    /// <summary>Publishes now with NO options (FC-7a resolves them from the stored payload).</summary>
    public async Task<ContentPublishResult> PublishAsync(Guid id, ContentCaller? caller = null)
    {
        using var scope = InA();
        return await scope.Funnel.PublishAsync(id, null, caller ?? Controller);
    }

    /// <summary>Creates and publishes a product in A; returns its id.</summary>
    public async Task<Guid> IssueAsync(JsonObject payload, string headline)
    {
        var id = await DraftAsync(payload, headline);
        if (AdvanceBetweenIssuances)
        {
            Jump(TimeSpan.FromMinutes(1));
        }

        var result = await PublishAsync(id);
        if (result.Outcome != ContentPublishOutcome.Ok)
        {
            throw new InvalidOperationException($"Publish failed: {result.Outcome} {string.Join("; ", result.Errors)}");
        }

        return id;
    }

    public async Task<ContentItem> ItemAsync(Guid id)
    {
        using var scope = InA();
        return await scope.Db.IncludingSoftDeleted<ContentItem>().AsNoTracking().SingleAsync(item => item.Id == id);
    }

    /// <summary>Every alert row of exercise <paramref name="exerciseId"/> (A by default), oldest first.</summary>
    public async Task<List<ChannelAlert>> AlertsAsync(Guid? exerciseId = null)
    {
        using var scope = In(exerciseId ?? ExerciseId);
        return await scope.Db.ChannelAlerts.AsNoTracking().OrderBy(alert => alert.IssuedScenarioTime).ToListAsync();
    }

    /// <summary>The active (uncleared) alerts of A for one product.</summary>
    public async Task<List<ChannelAlert>> ActiveAlertsForAsync(Guid productId) =>
        [.. (await AlertsAsync()).Where(alert => alert.SourceContentId == productId && alert.ClearedScenarioTime is null)];

    /// <summary>Every post of exercise <paramref name="exerciseId"/> (A by default), through the central filter.</summary>
    public async Task<List<Post>> PostsAsync(Guid? exerciseId = null)
    {
        using var scope = In(exerciseId ?? ExerciseId);
        return await scope.Db.Posts.AsNoTracking().ToListAsync();
    }

    /// <summary>Points A's Weather Desk outlet at <paramref name="personaId"/> (null = unpaired).</summary>
    public async Task SetPairedPersonaAsync(Guid? personaId)
    {
        using var scope = InA();
        var outlet = await scope.Db.Outlets.SingleAsync(candidate => candidate.Id == OutletId);
        outlet.PairedPersonaId = personaId;
        await scope.Db.SaveChangesAsync();
    }

    public async Task<List<TelemetryEvent>> EventsAsync(Guid? exerciseId = null)
    {
        using var scope = In(exerciseId ?? ExerciseId);
        return await scope.Db.TelemetryEvents.AsNoTracking().OrderBy(e => e.EmittedAt).ToListAsync();
    }

    /// <summary>The registered re-reconcile sweep (resolved from DI, not started: tests call it directly).</summary>
    public WeatherAlertReconcileSweeper Sweeper =>
        _root.GetServices<Microsoft.Extensions.Hosting.IHostedService>().OfType<WeatherAlertReconcileSweeper>().Single();

    /// <summary>
    /// Moves the server wall clock past the sweep's raise grace window (M-1) and returns the sweep: the repair tests sweep
    /// products whose publish is no longer "just committed".
    /// </summary>
    public WeatherAlertReconcileSweeper SweeperPastGrace()
    {
        Time.Advance(WeatherAlertReconcileSweeper.RaiseGrace + TimeSpan.FromSeconds(1));
        return Sweeper;
    }

    /// <summary>The per-exercise lifecycle gate.</summary>
    public WeatherAlertLifecycleGate Gate => _root.GetRequiredService<WeatherAlertLifecycleGate>();

    public void Dispose() => _root.Dispose();

    private void Seed()
    {
        foreach (var exerciseId in new[] { ExerciseId, OtherExerciseId })
        {
            using var scope = In(exerciseId);
            scope.Db.Exercises.Add(new Exercise
            {
                Id = exerciseId,
                OrganizationId = Organization.DefaultOrganizationId,
                Name = exerciseId == ExerciseId ? "Kestrel County storm" : "Harbor exercise",
                TimeZone = "America/Chicago",
                Status = "live",
            });
            var weatherDesk = new Persona
            {
                Id = Guid.NewGuid(),
                ExerciseId = exerciseId,
                Handle = "@WeatherDesk",
                DisplayName = "The Weather Desk",
                Kind = "organization",
            };
            scope.Db.Personas.Add(weatherDesk);
            var outlet = ChannelRows.Outlet(exerciseId, "weather-desk", ChannelVocabulary.Weather);
            outlet.PairedPersonaId = weatherDesk.Id;
            scope.Db.Outlets.Add(outlet);
            var order = 0;
            foreach (var zone in WeatherPayloads.Zones)
            {
                order++;
                scope.Db.WeatherZones.Add(new WeatherZone
                {
                    Id = Guid.NewGuid(),
                    ExerciseId = exerciseId,
                    Slug = zone,
                    Name = $"Zone {zone}",
                    Kind = "county",
                    SortOrder = order,
                    IsDefault = order == 1,
                    Version = 1,
                });
            }

            scope.Db.SaveChanges();
            if (exerciseId == ExerciseId)
            {
                OutletId = outlet.Id;
                WeatherDeskPersonaId = weatherDesk.Id;
            }
            else
            {
                OtherOutletId = outlet.Id;
                OtherWeatherDeskPersonaId = weatherDesk.Id;
            }

            Clock.Start(exerciseId, ScenarioStart, TimeZoneInfo.Utc);
        }
    }

    internal sealed class Scope : IDisposable
    {
        private readonly IServiceScope _scope;

        public Scope(IServiceScope scope) => _scope = scope;

        public IContentPublishService Funnel => _scope.ServiceProvider.GetRequiredService<IContentPublishService>();

        public PulseDbContext Db => _scope.ServiceProvider.GetRequiredService<PulseDbContext>();

        public IServiceProvider Services => _scope.ServiceProvider;

        public void Dispose() => _scope.Dispose();
    }
}

/// <summary>A paired poster that always fails (the seam's failure path).</summary>
internal sealed class ThrowingPairedPoster : IPairedSocialPoster
{
    public int Calls { get; private set; }

    public Task<Guid?> PostLinkCardAsync(ContentItem item, string? text, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        Calls++;
        throw new InvalidOperationException("social store down");
    }
}

/// <summary>Captures every log entry (category, level, event id) for the "one log line" assertions.</summary>
internal sealed class ListLoggerProvider : ILoggerProvider
{
    private readonly List<(string Category, LogLevel Level, EventId Event, string Message)> _entries = [];

    public IReadOnlyList<(string Category, LogLevel Level, EventId Event, string Message)> Entries
    {
        get
        {
            lock (_entries)
            {
                return [.. _entries];
            }
        }
    }

    public ILogger CreateLogger(string categoryName) => new ListLogger(categoryName, this);

    public void Dispose()
    {
    }

    private void Add(string category, LogLevel level, EventId eventId, string message)
    {
        lock (_entries)
        {
            _entries.Add((category, level, eventId, message));
        }
    }

    private sealed class ListLogger(string category, ListLoggerProvider owner) : ILogger
    {
        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            owner.Add(category, logLevel, eventId, formatter(state, exception));
    }
}
