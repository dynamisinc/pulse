namespace Pulse.WebApi.Features.Press.Evaluation;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The world-reaction event (press-room story 12, #748; PRS-022): an F04 <see cref="IContentPublishedObserver"/> that, once a
/// release has published (now, by the embargo runner, or on approval) and its side effects have run, records the paired
/// post's outcome (<c>press_crosspost_outcome</c>, when a cross-post was asked for or made) and raises one
/// <see cref="ReleasePublishedEvent"/> to every registered <see cref="IReleaseReactionHook"/>. E8 and E10 attach there; the
/// default hook is the no-op story 01 ships, so E8 is not a prerequisite.
/// </summary>
/// <remarks>
/// <para>
/// <b>Never load-bearing.</b> It acts in <see cref="OnPublishSideEffectsCompletedAsync"/>, after the publish committed, so
/// nothing here can undo it; each hook runs in its own try/catch (a failing hook is logged and the rest still run), and any
/// fault of the observer itself is caught too. Each hook also runs under <see cref="DefaultHookTimeout"/>: its token is
/// cancelled then, and the observer stops waiting for it even if it ignores the token, logs the timeout, and moves on. A hung
/// hook therefore cannot stall a publish-now request or an embargo-runner tick (hooks are told to enqueue and return). A restore (retracted → published) is not a new release publish and raises
/// nothing (the funnel does not call this member for one).
/// </para>
/// <para>
/// <b>Isolation (XC-001).</b> It acts only when the ambient, server-resolved scope is the item's exercise (fail closed
/// otherwise); its reads (the publish event, for the acting human and the cross-post request; the outlet's paired persona)
/// and its one write (the outcome event, stamped with the item's exercise) go through the request's scoped context, the
/// central exercise filter and the write guard. That read is limited to the press channel and to the funnel's two publish types, which
/// <c>POST /api/telemetry</c> refuses from every client (<c>ServerOwnedTelemetryEventTypes</c>), so the human it finds was
/// written by the funnel. The item is the funnel's tracked instance: it is only read.
/// </para>
/// <para>
/// <b>Provenance.</b> The event carries ids, the headline and facts, server-side only; a hook must never forward it to a
/// participant surface (XC-002).
/// </para>
/// </remarks>
public sealed partial class PressReleaseObserver : IContentPublishedObserver
{
    private readonly IServiceScopeFactory _scopeFactory;
    private readonly IExerciseContext _exerciseContext;
    private readonly PulseDbContext _dbContext;
    private readonly ILogger<PressReleaseObserver> _logger;
    private readonly IPairedSocialPoster? _pairedPoster;
    private readonly TimeProvider _time;
    private readonly ReleaseCrossPostRequests? _crossPostRequests;
    private readonly ReleaseReactionHookRegistrations _hookRegistrations;
    private readonly ExerciseFactsReader _exerciseFacts;

    /// <summary>How long one hook may run before the observer stops waiting for it.</summary>
    public static readonly TimeSpan DefaultHookTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Creates the observer.</summary>
    /// <param name="scopeFactory">
    /// Creates one DI scope per reaction hook (cold review S-1), so a hook never shares, and an abandoned hook can never touch,
    /// the publish's own <see cref="PulseDbContext"/>.
    /// </param>
    /// <param name="exerciseContext">The ambient, server-resolved exercise scope.</param>
    /// <param name="dbContext">The request's exercise-scoped unit of work (read only here).</param>
    /// <param name="logger">Diagnostics (ids only, never content).</param>
    /// <param name="hookRegistrations">
    /// The hooks' registrations (cold review S-a): how many to run, counted without a scope, and how to build one alone when
    /// another hook's constructor throws.
    /// </param>
    /// <param name="exerciseFacts">
    /// The shared read of the release's exercise row, by the server-resolved scope: its organization pins each hook scope's
    /// tenant (W-B), as <c>ContentScheduleRunner</c> pins its per-item scopes.
    /// </param>
    /// <param name="pairedPoster">
    /// The funnel's paired poster, if one is registered (the funnel takes it the same optional way). Only its presence is
    /// read: none registered is the funnel's "no paired poster" skip.
    /// </param>
    /// <param name="timeProvider">The server clock for the cross-post outcome event's wall time.</param>
    /// <param name="crossPostRequests">What the funnel resolved about each publish's cross-post, noted by the release kind.</param>
    public PressReleaseObserver(
        IServiceScopeFactory scopeFactory,
        IExerciseContext exerciseContext,
        PulseDbContext dbContext,
        ILogger<PressReleaseObserver> logger,
        ReleaseReactionHookRegistrations hookRegistrations,
        ExerciseFactsReader exerciseFacts,
        IPairedSocialPoster? pairedPoster = null,
        TimeProvider? timeProvider = null,
        ReleaseCrossPostRequests? crossPostRequests = null)
    {
        ArgumentNullException.ThrowIfNull(scopeFactory);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(logger);
        ArgumentNullException.ThrowIfNull(hookRegistrations);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        _hookRegistrations = hookRegistrations;
        _exerciseFacts = exerciseFacts;
        _scopeFactory = scopeFactory;
        _exerciseContext = exerciseContext;
        _dbContext = dbContext;
        _logger = logger;
        _pairedPoster = pairedPoster;
        _time = timeProvider ?? TimeProvider.System;
        _crossPostRequests = crossPostRequests;
    }

    /// <summary>The per-hook timeout in effect; tests shorten it.</summary>
    internal TimeSpan HookTimeout { get; set; } = DefaultHookTimeout;

    /// <inheritdoc />
    /// <remarks>A first publish is raised once its side effects have run (the cross-post is known then); a restore raises nothing.</remarks>
    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return Task.CompletedTask;
    }

    /// <inheritdoc />
    public async Task OnPublishSideEffectsCompletedAsync(
        ContentItem item, PublishSideEffectsOutcome outcome, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(outcome);

        if (item.Kind != ChannelVocabulary.KindRelease || item.ChannelId != ChannelVocabulary.Press)
        {
            return;
        }

        ReleasePublishedEvent published;
        PublishFacts? facts;
        try
        {
            if (_exerciseContext.CurrentExerciseId is not { } ambient || ambient == Guid.Empty || ambient != item.ExerciseId)
            {
                LogOutOfScope(item.Id);
                return;
            }

            (var built, facts) = await BuildAsync(item);
            if (built is null)
            {
                LogUnreadable(item.Id);
                return;
            }

            published = built;
        }
#pragma warning disable CA1031 // The publish has committed; the reaction hook is best effort (PRS-022).
        catch (Exception ex)
        {
            LogBuildFailed(ex, item.Id);
            return;
        }
#pragma warning restore CA1031

        await RecordCrossPostOutcomeAsync(item, published, facts);

        var hookCount = _hookRegistrations.Count;
        if (hookCount == 0)
        {
            return;
        }

        // W-B: each hook scope is pinned to the release's exercise AND its tenant. The exercise row is read once, by the
        // server-resolved scope checked above (never a client id); no row means no tenant to pin, so no hook runs.
        Guid organizationId;
        try
        {
            if (await _exerciseFacts.GetAsync(item.ExerciseId, CancellationToken.None) is not { } exercise)
            {
                LogHookScopeUnavailable(item.Id);
                return;
            }

            organizationId = exercise.OrganizationId;
        }
#pragma warning disable CA1031 // The publish has committed; the reaction hooks are best effort (PRS-022).
        catch (Exception ex)
        {
            LogBuildFailed(ex, item.Id);
            return;
        }
#pragma warning restore CA1031

        for (var index = 0; index < hookCount; index++)
        {
            await RunHookAsync(index, item.ExerciseId, organizationId, published);
        }
    }

    /// <summary>
    /// Story 12 (Tom, 12/22): records what became of the paired Social post as one <c>press_crosspost_outcome</c>, so the
    /// evaluator read model shows the same signal whether the release published now (where story 05's response says
    /// <c>pairedPost.status</c>) or on embargo (where nobody is watching and the runner only logs it). Best effort: a fault is
    /// logged and never reaches the publish or the hooks.
    /// </summary>
    /// <remarks>
    /// The funnel's <see cref="PublishSideEffectsOutcome"/> carries no side-effect result, so the outcome is read from the
    /// facts the funnel leaves, right after its side effects ran, in the same unit of work: <c>posted</c> when the item now
    /// carries a <see cref="ContentItem.PairedPostId"/>; otherwise, when the publish asked for one (<c>press_release</c>
    /// <c>payload.crossPost</c>), <c>skipped</c> when no poster is registered or the outlet has no usable paired persona (the
    /// poster's documented null case), and <c>failed</c> when the poster was there to post and did not. The reasons are the
    /// funnel's own warning strings, so they match story 05's response word for word. Nothing is recorded when no cross-post
    /// was asked for, or when it is unknown and none was made (a staff publish's <c>content_published</c> does not say).
    /// </remarks>
    private async Task RecordCrossPostOutcomeAsync(ContentItem item, ReleasePublishedEvent published, PublishFacts? facts)
    {
        try
        {
            // What the funnel resolved (noted by the release kind for participant AND staff publishes, call options or the
            // persisted ones the runner replays), else what press_release says.
            var requested = _crossPostRequests?.Requested(item.Id) ?? facts?.CrossPostRequested;
            if (Classify(item.PairedPostId, requested) is not { } decided)
            {
                return;
            }

            var (outcome, reason) = decided;
            if (outcome != ReleaseCrossPostOutcomes.Posted)
            {
                if (_pairedPoster is null)
                {
                    reason = ContentPublishService.NoPairedPosterMessage;
                    outcome = ReleaseCrossPostOutcomes.Skipped;
                }
                else if (!await HasUsablePairedPersonaAsync(item))
                {
                    reason = ContentPublishService.NoPairedPersonaMessage;
                    outcome = ReleaseCrossPostOutcomes.Skipped;
                }
            }

            // Never flush someone else's pending write: the funnel's side effects saved or discarded theirs, so anything still
            // pending here is not ours to commit.
            if (_dbContext.ChangeTracker.HasChanges())
            {
                LogCrossPostNotRecorded(item.Id);
                return;
            }

            var caller = new ContentCaller
            {
                Origin = facts?.Origin ?? ChannelVocabulary.OriginController,
                ActingHumanId = published.ActingHumanId,
                InjectId = facts?.InjectId,
            };
            var time = new ContentEventTime(_time.GetUtcNow(), published.PublishedScenarioTime, facts?.TimeZone ?? "UTC");
            var row = PressTelemetry.ForCrossPostOutcome(
                new PressEventTarget(item.ExerciseId, item.Id, published.OrgPersonaId), outcome, reason, item.PairedPostId, caller, time);
            _dbContext.TelemetryEvents.Add(row);
            try
            {
                await _dbContext.SaveChangesAsync(CancellationToken.None);
            }
            catch
            {
                _dbContext.Entry(row).State = EntityState.Detached;
                throw;
            }
        }
#pragma warning disable CA1031 // The publish has committed; recording its cross-post outcome is best effort.
        catch (Exception ex)
        {
            LogCrossPostFailed(ex, item.Id);
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// The outcome before the skip checks: <c>posted</c> when a paired post exists; <c>failed</c> (pending the skip checks)
    /// when one was asked for and none exists; null when there is nothing to record.
    /// </summary>
    /// <param name="pairedPostId">The item's paired post after the side effects ran.</param>
    /// <param name="requested">Whether the publish asked for a cross-post, or null when unknown.</param>
    /// <returns>The provisional outcome and reason, or null.</returns>
    internal static (string Outcome, string? Reason)? Classify(Guid? pairedPostId, bool? requested) =>
        pairedPostId is not null ? (ReleaseCrossPostOutcomes.Posted, null)
        : requested == true ? (ReleaseCrossPostOutcomes.Failed, ContentPublishService.PairedPostFailedMessage)
        : null;

    /// <summary>
    /// Whether the item's outlet has a paired persona in the item's exercise: the paired poster's own condition for making a
    /// post at all (it returns null, the funnel's "no paired Social account" skip, otherwise).
    /// </summary>
    private Task<bool> HasUsablePairedPersonaAsync(ContentItem item) =>
        _dbContext.Outlets
            .AsNoTracking()
            .Where(outlet => outlet.Id == item.OutletId && outlet.ExerciseId == item.ExerciseId && outlet.PairedPersonaId != null)
            .Join(
                _dbContext.Personas.Where(persona => persona.ExerciseId == item.ExerciseId),
                outlet => outlet.PairedPersonaId!.Value,
                persona => persona.Id,
                (outlet, persona) => persona.Id)
            .AnyAsync(CancellationToken.None);

    /// <summary>
    /// Runs the <paramref name="index"/>-th hook in its own DI scope, pinned to the release's exercise and its organization,
    /// under <see cref="HookTimeout"/>. The hook's token is cancelled at the timeout, and the wait is abandoned then even if the
    /// hook ignores it; a timeout or a fault is logged and never escapes. An abandoned hook keeps its own scope until it
    /// finishes, and never the publish's. When the container cannot build the hooks (one constructor throws), this hook is
    /// built alone from its registration, so only the throwing hook is skipped (cold review S-a).
    /// </summary>
    private async Task RunHookAsync(int index, Guid exerciseId, Guid organizationId, ReleasePublishedEvent published)
    {
        var scope = _scopeFactory.CreateAsyncScope();
        var disposeNow = true;
        var hookName = _hookRegistrations.NameOf(index);
        IReleaseReactionHook? builtHook = null;
        using var timeout = new CancellationTokenSource(HookTimeout);
        try
        {
            // COR-001: the hook's scope sees exactly the release's exercise and tenant, set BEFORE anything is resolved that
            // captures them; an unsettable context means the hook does not run.
            if (!TryPinScope(scope.ServiceProvider, exerciseId, organizationId))
            {
                LogHookScopeUnavailable(published.ContentItemId);
                return;
            }

            IReleaseReactionHook hook;
            try
            {
                hook = scope.ServiceProvider.GetServices<IReleaseReactionHook>().ElementAt(index);
            }
#pragma warning disable CA1031 // Another hook's constructor threw: build this one alone, so only that hook is lost.
            catch (Exception ex)
            {
                LogHookSetUnbuildable(ex, published.ContentItemId, index);
                (hook, var built) = _hookRegistrations.Create(index, scope.ServiceProvider);
                builtHook = built ? hook : null;
            }
#pragma warning restore CA1031

            hookName = hook.GetType().Name;
            var running = hook.OnReleasePublishedAsync(published, timeout.Token);
            try
            {
                await running.WaitAsync(HookTimeout, CancellationToken.None);
            }
            catch (TimeoutException)
            {
                // The wait can expire a moment before the token's own timer: cancel now so the hook is always told.
                await CancelQuietlyAsync(timeout);
                LogHookTimedOut(hookName, published.ContentItemId, HookTimeout.TotalSeconds);
                disposeNow = false;
                _ = DisposeWhenDoneAsync(running, builtHook, scope);
            }
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested)
        {
            LogHookTimedOut(hookName, published.ContentItemId, HookTimeout.TotalSeconds);
        }
#pragma warning disable CA1031 // A failing hook never fails the publish, nor the other hooks.
        catch (Exception ex)
        {
            LogHookFailed(ex, hookName, published.ContentItemId);
        }
#pragma warning restore CA1031
        finally
        {
            if (disposeNow)
            {
                await DisposeBuiltQuietlyAsync(builtHook);
                await scope.DisposeAsync();
            }
        }
    }

    /// <summary>
    /// Pins a hook scope as <c>ContentScheduleRunner.CreateExerciseScope</c> pins its per-item scopes: the exercise (which
    /// must be settable), then the organization when an organization context is registered (which, if so, must be settable).
    /// </summary>
    /// <returns>False when a registered context cannot be set (the hook must not run).</returns>
    private static bool TryPinScope(IServiceProvider services, Guid exerciseId, Guid organizationId)
    {
        if (services.GetRequiredService<IExerciseContext>() is not ExerciseContext exerciseContext)
        {
            return false;
        }

        exerciseContext.CurrentExerciseId = exerciseId;
        switch (services.GetService<IOrganizationContext>())
        {
            case OrganizationContext organizationContext:
                organizationContext.CurrentOrganizationId = organizationId;
                return true;
            case null:
                return true;
            default:
                return false;
        }
    }

    /// <summary>Disposes an abandoned hook's scope once the hook finally finishes (a hook that never finishes keeps it).</summary>
    private static async Task DisposeWhenDoneAsync(Task running, IReleaseReactionHook? builtHook, AsyncServiceScope scope)
    {
        try
        {
            await running;
        }
#pragma warning disable CA1031 // An abandoned hook's late fault has nowhere to go; it was already logged as timed out.
        catch (Exception)
        {
        }
#pragma warning restore CA1031
        finally
        {
            await DisposeBuiltQuietlyAsync(builtHook);
            await scope.DisposeAsync();
        }
    }

    /// <summary>Disposes a hook the observer built itself (the container disposes the ones it built); a fault is ignored.</summary>
    private static async Task DisposeBuiltQuietlyAsync(IReleaseReactionHook? builtHook)
    {
        try
        {
            switch (builtHook)
            {
                case IAsyncDisposable asyncDisposable:
                    await asyncDisposable.DisposeAsync();
                    break;
                case IDisposable disposable:
                    disposable.Dispose();
                    break;
            }
        }
#pragma warning disable CA1031 // Disposing a best-effort hook must not escape into the publish.
        catch (Exception)
        {
        }
#pragma warning restore CA1031
    }

    /// <summary>Cancels <paramref name="timeout"/>; a throwing cancellation callback registered by a hook is ignored.</summary>
    private static async Task CancelQuietlyAsync(CancellationTokenSource timeout)
    {
        try
        {
            await timeout.CancelAsync();
        }
#pragma warning disable CA1031 // A hook's cancellation callback must not escape into the publish.
        catch (Exception)
        {
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// The event for <paramref name="item"/> (null when its payload no longer reads as a release) and the facts of the
    /// funnel's publish event (null when it cannot be read).
    /// </summary>
    private async Task<(ReleasePublishedEvent? Event, PublishFacts? Facts)> BuildAsync(ContentItem item)
    {
        var stored = ReleasePayloadReader.TryParseObject(item.PayloadJson);
        var release = stored is null ? null : ReleasePayloadReader.Read(stored, fromStore: true, []);
        if (release is null || item.PublishedScenarioTime is not { } publishedAt)
        {
            return (null, null);
        }

        // The human behind THIS publish: the funnel's publish event (press_release for a participant, content_published for
        // staff), committed just before this call. The runner acts as the scheduling human. The item's own provenance is the
        // drafter, used only if the event cannot be read. The funnel's PublishSideEffectsOutcome carries no caller, so this one
        // indexed read stays; it is limited to the press channel, and both types are refused over HTTP.
        var itemId = item.Id.ToString();
        var publisher = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Channel == PressTelemetry.Channel
                && e.Target!.EntityId == itemId
                && (e.EventType == ContentTelemetry.PressRelease || e.EventType == ChannelTelemetryEventTypes.ContentPublished))
            .OrderByDescending(e => e.WallClockTime)
            .Select(e => new { e.Actor.ActingHumanId, e.Origin, e.InjectId, e.TimeZone, e.Payload })
            .FirstOrDefaultAsync(CancellationToken.None);

        var facts = publisher is null
            ? null
            : new PublishFacts(
                ContentOriginOf(publisher.Origin),
                Guid.TryParse(publisher.InjectId, out var injectId) ? injectId : null,
                publisher.TimeZone,
                TelemetryReleaseAuditReader.ReadBool(TelemetryReleaseAuditReader.TryParse(publisher.Payload), "crossPost"));

        var published = new ReleasePublishedEvent(
            item.Id,
            release.OrgPersonaId,
            item.OutletId,
            publishedAt,
            string.IsNullOrEmpty(publisher?.ActingHumanId) ? item.ActingHumanId : publisher.ActingHumanId)
        {
            Headline = item.Headline,
            DocumentPresent = release.DocumentMediaId is not null,
            CrossPosted = item.PairedPostId is not null,
        };
        return (published, facts);
    }

    /// <summary>The content origin behind a publish event's v0 <c>origin</c> (the inverse of the funnel's mapping: null is a controller).</summary>
    private static string ContentOriginOf(string? telemetryOrigin) =>
        telemetryOrigin is ChannelVocabulary.OriginParticipant or ChannelVocabulary.OriginEngine or ChannelVocabulary.OriginInject
            ? telemetryOrigin
            : ChannelVocabulary.OriginController;

    [LoggerMessage(
        EventId = 7480,
        Level = LogLevel.Warning,
        Message = "Release reaction skipped for item {ItemId}: the ambient exercise scope is not the item's.")]
    private partial void LogOutOfScope(Guid itemId);

    [LoggerMessage(
        EventId = 7481,
        Level = LogLevel.Warning,
        Message = "Release reaction skipped for item {ItemId}: its payload does not read as a published release.")]
    private partial void LogUnreadable(Guid itemId);

    [LoggerMessage(
        EventId = 7482,
        Level = LogLevel.Error,
        Message = "Release reaction skipped for item {ItemId}: the event could not be built; the publish itself was committed.")]
    private partial void LogBuildFailed(Exception exception, Guid itemId);

    [LoggerMessage(
        EventId = 7483,
        Level = LogLevel.Error,
        Message = "Release reaction hook {Hook} failed for item {ItemId}; the publish itself was committed.")]
    private partial void LogHookFailed(Exception exception, string hook, Guid itemId);

    [LoggerMessage(
        EventId = 7484,
        Level = LogLevel.Error,
        Message = "Release reaction hook {Hook} timed out for item {ItemId} after {Seconds} s; the publish itself was committed.")]
    private partial void LogHookTimedOut(string hook, Guid itemId, double seconds);

    [LoggerMessage(
        EventId = 7487,
        Level = LogLevel.Error,
        Message = "Release reaction hook(s) skipped for item {ItemId}: a hook scope cannot be pinned to the release's exercise and organization (COR-001).")]
    private partial void LogHookScopeUnavailable(Guid itemId);

    [LoggerMessage(
        EventId = 7488,
        Level = LogLevel.Warning,
        Message = "Release reaction hooks could not be built together for item {ItemId} (a hook constructor threw); building hook #{HookIndex} alone from its registration.")]
    private partial void LogHookSetUnbuildable(Exception exception, Guid itemId, int hookIndex);

    [LoggerMessage(
        EventId = 7485,
        Level = LogLevel.Error,
        Message = "The cross-post outcome for release {ItemId} could not be recorded; the publish itself was committed.")]
    private partial void LogCrossPostFailed(Exception exception, Guid itemId);

    [LoggerMessage(
        EventId = 7486,
        Level = LogLevel.Warning,
        Message = "The cross-post outcome for release {ItemId} was not recorded: the unit of work had pending changes that are not the observer's.")]
    private partial void LogCrossPostNotRecorded(Guid itemId);

    /// <summary>What the funnel's publish event says about the call behind it.</summary>
    private sealed record PublishFacts(string Origin, Guid? InjectId, string TimeZone, bool? CrossPostRequested);
}

/// <summary>The <c>press_crosspost_outcome</c> <c>payload.outcome</c> literals (story 12; staff-only).</summary>
public static class ReleaseCrossPostOutcomes
{
    /// <summary>The paired Social post was made.</summary>
    public const string Posted = "posted";

    /// <summary>No post was attempted: no paired poster, or the outlet has no usable paired Social account.</summary>
    public const string Skipped = "skipped";

    /// <summary>The post was attempted and could not be made; the release published without it.</summary>
    public const string Failed = "failed";
}
