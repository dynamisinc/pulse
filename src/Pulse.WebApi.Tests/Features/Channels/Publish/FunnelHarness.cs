namespace Pulse.WebApi.Tests.Features.Channels.Publish;

using System;
using System.Collections.Generic;
using System.Linq;
using System.Text.Json.Nodes;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Tests.Data;
using Pulse.WebApi.Tests.Features.EngineRuntime.Clock;

/// <summary>
/// The publish funnel wired the way <c>AddChannels()</c> wires it, over the EF in-memory provider (Docker-free): two
/// exercises (A, the caller's, and B, another), an outlet in each, the native exercise clock on a manual wall clock, and
/// recording fakes for every seam. <see cref="In"/> opens a request-like scope resolved to one exercise.
/// </summary>
internal sealed class FunnelHarness : IDisposable
{
    public static readonly DateTimeOffset WallStart = new(2026, 10, 29, 14, 0, 0, TimeSpan.Zero);

    public static readonly DateTimeOffset ScenarioStart = new(2033, 9, 4, 8, 0, 0, TimeSpan.Zero);

    public static readonly ContentCaller Controller = new() { Origin = "controller", ActingHumanId = "human-ctl" };

    public static readonly ContentCaller Participant = new() { Origin = "participant", ActingHumanId = "human-ptc" };

    public static readonly ContentCaller Engine = new() { Origin = "engine", ActingHumanId = "human-authorizer" };

    private readonly ServiceProvider _root;

    private FunnelHarness(ServiceProvider root, ManualTimeProvider time, ExerciseClockService clock)
    {
        _root = root;
        Time = time;
        Clock = clock;
    }

    public Guid ExerciseId { get; } = Guid.NewGuid();

    public Guid OtherExerciseId { get; } = Guid.NewGuid();

    public static Guid OrganizationId { get; } = Guid.NewGuid();

    public Guid OutletId { get; private set; }

    public Guid PressOutletId { get; private set; }

    public Guid OtherOutletId { get; private set; }

    public ManualTimeProvider Time { get; }

    public ExerciseClockService Clock { get; }

    public RecordingBroadcaster Broadcaster { get; } = new();

    public RecordingObserver Observer { get; } = new();

    public TestKindDescriptor Article { get; } = new("article", "news", ISanitizerProfileRegistry.RichBasic);

    public TestKindDescriptor Release { get; } = new("release", "press", ISanitizerProfileRegistry.RichTables);

    public List<IContentPublishGate> Gates { get; } = [];

    public FakeAlertRaiser? AlertRaiser { get; set; }

    public FakePairedPoster? PairedPoster { get; set; }

    public FailingSaveInterceptor Saves { get; } = new();

    /// <summary>The root scope factory, for a background caller (the scheduler, story 05) that opens its own scopes.</summary>
    public IServiceScopeFactory ScopeFactory => _root.GetRequiredService<IServiceScopeFactory>();

    /// <summary>Builds the harness.</summary>
    /// <param name="configure">Extra registrations, applied after <c>AddChannels()</c>.</param>
    /// <param name="withAlertRaiser">Whether an alert raiser (the recording fake) is registered.</param>
    /// <param name="withPairedPoster">Whether a paired poster is registered at all.</param>
    /// <param name="realPairedPoster">
    /// Story 18: use the REAL paired poster <c>AddChannels()</c> registers (through the real post ingest funnel) instead of
    /// the recording fake.
    /// </param>
    public static FunnelHarness Create(
        Action<IServiceCollection>? configure = null,
        bool withAlertRaiser = true,
        bool withPairedPoster = true,
        bool realPairedPoster = false)
    {
        var time = new ManualTimeProvider(WallStart);
        var clock = new ExerciseClockService(time);
        var services = new ServiceCollection();
        var dbName = Guid.NewGuid().ToString();
        FunnelHarness? harness = null;

        services.AddLogging();
        services.AddSingleton<TimeProvider>(time);
        services.AddSingleton<IExerciseClock>(clock);
        services.AddScoped<ExerciseContext>();
        services.AddScoped<IExerciseContext>(provider => provider.GetRequiredService<ExerciseContext>());
        services.AddScoped<IOrganizationContext>(_ => new OrganizationContext { CurrentOrganizationId = OrganizationId });
        services.AddDbContext<PulseDbContext>(options => options.UseInMemoryDatabase(dbName).AddInterceptors(harness!.Saves));
        services.AddSingleton<IFeedBroadcaster>(_ => harness!.Broadcaster);
        services.AddScoped<IContentKindDescriptor>(_ => harness!.Article);
        services.AddScoped<IContentKindDescriptor>(_ => harness!.Release);
        services.AddScoped<IContentPublishedObserver>(_ => harness!.Observer);
        services.AddScoped<IEnumerable<IContentPublishGate>>(_ => harness!.Gates.ToList());
        if (withAlertRaiser)
        {
            services.AddScoped<IAlertRaiser>(_ => harness!.AlertRaiser ??= new FakeAlertRaiser());
        }

        if (withPairedPoster && !realPairedPoster)
        {
            services.AddScoped<IPairedSocialPoster>(_ => harness!.PairedPoster ??= new FakePairedPoster());
        }

        services.AddChannels();
        if (!withAlertRaiser)
        {
            // AddChannels() now registers the real alert source (story 10); "absent" means no raiser at all.
            services.RemoveAll<IAlertRaiser>();
        }

        if (!withPairedPoster)
        {
            // AddChannels() now registers the real paired poster (story 18); "absent" means no poster at all.
            services.RemoveAll<IPairedSocialPoster>();
        }

        configure?.Invoke(services);

        harness = new FunnelHarness(services.BuildServiceProvider(), time, clock);
        harness.Seed();
        return harness;
    }

    /// <summary>A scope resolved to <paramref name="exerciseId"/> (null = no scope resolved).</summary>
    public Scope In(Guid? exerciseId)
    {
        var scope = _root.CreateScope();
        scope.ServiceProvider.GetRequiredService<ExerciseContext>().CurrentExerciseId = exerciseId;
        return new Scope(scope);
    }

    public Scope InA() => In(ExerciseId);

    public ContentWriteRequest Request(string headline = "Bridge closed after overnight flooding", string kind = "article") => new()
    {
        Kind = kind,
        OutletId = (kind == "release" ? PressOutletId : OutletId).ToString(),
        Headline = headline,
        BodyHtml = "<p>The <strong>Route 9</strong> bridge is closed.</p>",
        Payload = new JsonObject { ["breaking"] = false },
    };

    public async Task<ChannelContentStaffDto> CreateAsync(ContentCaller? caller = null, ContentWriteRequest? request = null)
    {
        using var scope = InA();
        var result = await scope.Funnel.CreateDraftAsync(request ?? Request(), caller ?? Controller);
        if (result.Outcome != ContentPublishOutcome.Ok)
        {
            throw new InvalidOperationException($"Create failed: {result.Outcome} {string.Join("; ", result.Errors)}");
        }

        return result.Item!;
    }

    public async Task<ChannelContentStaffDto> CreatePublishedAsync(ContentCaller? caller = null)
    {
        var created = await CreateAsync(caller);
        using var scope = InA();
        var result = await scope.Funnel.PublishAsync(Guid.Parse(created.Id), null, Controller);
        if (result.Outcome != ContentPublishOutcome.Ok)
        {
            throw new InvalidOperationException($"Publish failed: {result.Outcome} {string.Join("; ", result.Errors)}");
        }

        return result.Item!;
    }

    public async Task<ContentItem> ItemAsync(string id)
    {
        using var scope = InA();
        return await scope.Db.IncludingSoftDeleted<ContentItem>().AsNoTracking().SingleAsync(item => item.Id == Guid.Parse(id));
    }

    public async Task<List<TelemetryEvent>> EventsAsync()
    {
        using var scope = InA();
        return await scope.Db.TelemetryEvents.AsNoTracking().OrderBy(e => e.EmittedAt).ToListAsync();
    }

    public async Task<List<ContentItemRevision>> RevisionsAsync(string id)
    {
        using var scope = InA();
        return await scope.Db.IncludingSoftDeleted<ContentItemRevision>().AsNoTracking()
            .Where(revision => revision.ContentItemId == Guid.Parse(id))
            .OrderBy(revision => revision.Number)
            .ToListAsync();
    }

    public void Dispose() => _root.Dispose();

    private void Seed()
    {
        using (var a = InA())
        {
            a.Db.Exercises.Add(new Exercise { Id = ExerciseId, OrganizationId = OrganizationId, Name = "Exercise A", TimeZone = "America/New_York" });
            var news = ChannelRows.Outlet(ExerciseId);
            var press = ChannelRows.Outlet(ExerciseId, slug: "wire-room", channelId: "press");
            OutletId = news.Id;
            PressOutletId = press.Id;
            a.Db.Outlets.AddRange(news, press);
            a.Db.SaveChanges();
        }

        using var b = In(OtherExerciseId);
        b.Db.Exercises.Add(new Exercise { Id = OtherExerciseId, OrganizationId = OrganizationId, Name = "Exercise B" });
        var other = ChannelRows.Outlet(OtherExerciseId);
        OtherOutletId = other.Id;
        b.Db.Outlets.Add(other);
        b.Db.SaveChanges();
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

/// <summary>A kind descriptor whose payload rule, derived options and last validation context are observable.</summary>
internal sealed class TestKindDescriptor : IContentKindDescriptor
{
    public TestKindDescriptor(string kind, string channelId, string bodyPolicy)
    {
        Kind = kind;
        ChannelId = channelId;
        BodyPolicy = bodyPolicy;
    }

    public string Kind { get; }

    public string ChannelId { get; }

    public string BodyPolicy { get; set; }

    public IReadOnlySet<string> AllowedMediaKinds { get; set; } = new HashSet<string> { "image", "video" };

    /// <summary>A suggestion that must NEVER be raised by the funnel (FC-7a).</summary>
    public PublishAlertOptions? DefaultAlertMapping { get; } = new() { Severity = "emergency", Headline = "DEFAULT MAPPING" };

    public Func<ContentItem, PublishOptions?>? Derive { get; set; }

    /// <summary>Whether the kind owns its publish options (weather story 04 CR-1); off, like every shipped non-weather kind.</summary>
    public bool Owns { get; set; }

    public bool OwnsPublishOptions => Owns;

    public PayloadValidationContext? LastContext { get; private set; }

    public Task<PayloadValidationResult> ValidatePayloadAsync(
        JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default)
    {
        LastContext = context;
        return Task.FromResult(payload["invalid"] is not null
            ? PayloadValidationResult.Invalid("payload.invalid must not be set.")
            : PayloadValidationResult.Valid);
    }

    /// <summary>The participant projection; identity unless a test sets it (staff content preview, story 07).</summary>
    public Func<JsonObject, JsonObject>? Project { get; set; }

    public JsonObject ProjectPayload(JsonObject payload) => Project?.Invoke(payload) ?? payload;

    public PublishOptions? ResolvePublishOptions(ContentItem item) => Derive?.Invoke(item);

    /// <summary>Press-room story 05's opt-in; off (the interface default) unless a test turns it on.</summary>
    public bool AcceptsParticipantPairedPost { get; set; }

    /// <summary>Press-room story 05's kind telemetry payload; null (the interface default) unless a test sets it.</summary>
    public Func<ContentItem, PublishTelemetryFacts, JsonObject?>? TelemetryPayload { get; set; }

    public JsonObject? PublishTelemetryPayload(ContentItem item, PublishTelemetryFacts facts) => TelemetryPayload?.Invoke(item, facts);

    /// <summary>
    /// D-15-1's payload-derived document (null, the interface default, unless a test sets it). Deliberately does NO
    /// validation of the id, so the funnel's own resolution guard is what a test exercises.
    /// </summary>
    public Func<JsonObject, Guid?>? PayloadDocument { get; set; }

    public bool DerivesPayloadDocument => PayloadDocument is not null;

    public Guid? PayloadDocumentMediaId(JsonObject payload) => PayloadDocument?.Invoke(payload);
}

internal sealed class RecordingBroadcaster : IFeedBroadcaster
{
    public List<ChannelContentSummaryDto> Published { get; } = [];

    public List<ContentRevisedDto> Revised { get; } = [];

    public List<ContentRetractedDto> Retracted { get; } = [];

    public List<Guid> Exercises { get; } = [];

    /// <summary>Every post broadcast (story 18's paired post rides the post funnel's own broadcast), with its exercise.</summary>
    public List<(Guid ExerciseId, ParticipantPostDto Post)> Posts { get; } = [];

    /// <summary>Every <c>PostRemoved</c> (story 18 Gate-1: a retracted or deleted item's paired post), with its exercise.</summary>
    public List<(Guid ExerciseId, Guid PostId)> RemovedPosts { get; } = [];

    public bool Throw { get; set; }

    public Task BroadcastPostAsync(Guid exerciseId, ParticipantPostDto post, CancellationToken cancellationToken = default)
    {
        Posts.Add((exerciseId, post));
        return Task.CompletedTask;
    }

    public Task BroadcastPostRemovedAsync(Guid exerciseId, Guid postId, CancellationToken cancellationToken = default)
    {
        RemovedPosts.Add((exerciseId, postId));
        return Task.CompletedTask;
    }

    public Task BroadcastContentPublishedAsync(Guid exerciseId, ChannelContentSummaryDto content, CancellationToken cancellationToken = default)
    {
        Exercises.Add(exerciseId);
        Published.Add(content);
        return Throw ? throw new InvalidOperationException("hub down") : Task.CompletedTask;
    }

    public Task BroadcastContentRevisedAsync(Guid exerciseId, ContentRevisedDto revised, CancellationToken cancellationToken = default)
    {
        Exercises.Add(exerciseId);
        Revised.Add(revised);
        return Throw ? throw new InvalidOperationException("hub down") : Task.CompletedTask;
    }

    public Task BroadcastContentRetractedAsync(Guid exerciseId, ContentRetractedDto retracted, CancellationToken cancellationToken = default)
    {
        Exercises.Add(exerciseId);
        Retracted.Add(retracted);
        return Throw ? throw new InvalidOperationException("hub down") : Task.CompletedTask;
    }
}

/// <summary>Records only the PUBLISHED callback, so revise/retract go through the interface's default members.</summary>
internal sealed class DefaultOnlyObserver : IContentPublishedObserver
{
    public int Published { get; private set; }

    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        Published++;
        return Task.CompletedTask;
    }
}

/// <summary>Records the after-side-effects hook (weather 04 cold-review CR-1) and adds a note through the request's sink.</summary>
internal sealed class SideEffectsObserver : IContentPublishedObserver
{
    public List<PublishSideEffectsOutcome> Outcomes { get; } = [];

    public ContentPublishNotes? Notes { get; set; }

    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default) => Task.CompletedTask;

    public Task OnPublishSideEffectsCompletedAsync(
        ContentItem item, PublishSideEffectsOutcome outcome, CancellationToken cancellationToken = default)
    {
        Outcomes.Add(outcome);
        Notes?.Add("note from the observer");
        return Task.CompletedTask;
    }
}

internal sealed class RecordingObserver : IContentPublishedObserver
{
    public List<(string Event, Guid Id, string Status)> Calls { get; } = [];

    public bool Throw { get; set; }

    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default) => Record("published", item);

    public Task OnRevisedAsync(ContentItem item, CancellationToken cancellationToken = default) => Record("revised", item);

    public Task OnRetractedAsync(ContentItem item, CancellationToken cancellationToken = default) => Record("retracted", item);

    private Task Record(string name, ContentItem item)
    {
        Calls.Add((name, item.Id, item.Status));
        return Throw ? throw new InvalidOperationException("observer broke") : Task.CompletedTask;
    }
}

internal sealed class FakeAlertRaiser : IAlertRaiser
{
    public List<(AlertRaise Raise, ContentCaller Caller)> Raised { get; } = [];

    public bool Throw { get; set; }

    /// <summary>Runs before the alert is stored: what another request did meanwhile.</summary>
    public Func<Task>? BeforeRaise { get; set; }

    public async Task<AlertDto> RaiseAsync(AlertRaise raise, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        if (BeforeRaise is not null)
        {
            await BeforeRaise();
        }

        if (Throw)
        {
            throw new InvalidOperationException("alert store down");
        }

        Raised.Add((raise, caller));
        return new AlertDto
        {
            Id = Guid.NewGuid().ToString(),
            Severity = raise.Severity,
            Message = raise.Headline,
            ScenarioTime = "2033-09-04T08:00:00.0000000+00:00",
        };
    }

    public List<(Guid Id, ContentCaller Caller)> Cleared { get; } = [];

    public Task<bool> ClearAsync(Guid id, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        if (Throw)
        {
            throw new InvalidOperationException("alert store down");
        }

        Cleared.Add((id, caller));
        return Task.FromResult(true);
    }
}

internal sealed class FakePairedPoster : IPairedSocialPoster
{
    public List<(Guid ItemId, string? Text, ContentCaller Caller)> Posts { get; } = [];

    public Guid? Returns { get; set; } = Guid.NewGuid();

    public Action? OnPost { get; set; }

    public Task<Guid?> PostLinkCardAsync(ContentItem item, string? text, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        Posts.Add((item.Id, text, caller));
        OnPost?.Invoke();
        return Task.FromResult(Returns);
    }
}

/// <summary>Fails the next SaveChanges once armed (to drive the funnel's post-commit failure paths).</summary>
internal sealed class FailingSaveInterceptor : Microsoft.EntityFrameworkCore.Diagnostics.SaveChangesInterceptor
{
    public bool FailNext { get; set; }

    public override ValueTask<Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int>> SavingChangesAsync(
        Microsoft.EntityFrameworkCore.Diagnostics.DbContextEventData eventData,
        Microsoft.EntityFrameworkCore.Diagnostics.InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        if (FailNext)
        {
            FailNext = false;
            throw new InvalidOperationException("save failed");
        }

        return base.SavingChangesAsync(eventData, result, cancellationToken);
    }
}

/// <summary>A gate with a fixed decision, optionally blocking until released (to stage a race).</summary>
internal sealed class TestGate : IContentPublishGate
{
    private readonly ContentPublishGateDecision _decision;

    public TestGate(ContentPublishGateDecision decision) => _decision = decision;

    public List<PublishContext> Seen { get; } = [];

    public TaskCompletionSource? Entered { get; set; }

    public TaskCompletionSource? Release { get; set; }

    public async Task<ContentPublishGateDecision> EvaluateAsync(
        ContentItem item, PublishContext context, CancellationToken cancellationToken = default)
    {
        Seen.Add(context);
        Entered?.TrySetResult();
        if (Release is not null)
        {
            await Release.Task;
        }

        return _decision;
    }
}
