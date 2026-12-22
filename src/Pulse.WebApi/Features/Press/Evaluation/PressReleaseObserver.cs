namespace Pulse.WebApi.Features.Press.Evaluation;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Kind;

/// <summary>
/// The world-reaction event (press-room story 12, #748; PRS-022): an F04 <see cref="IContentPublishedObserver"/> that, once a
/// release has published (now, by the embargo runner, or on approval) and its side effects have run, raises one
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
/// otherwise); its one read (the publish event, for the acting human) goes through the request's scoped context and the
/// central exercise filter. That read is limited to the press channel and to the funnel's two publish types, which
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
    private readonly IEnumerable<IReleaseReactionHook> _hooks;
    private readonly IExerciseContext _exerciseContext;
    private readonly PulseDbContext _dbContext;
    private readonly ILogger<PressReleaseObserver> _logger;

    /// <summary>How long one hook may run before the observer stops waiting for it.</summary>
    public static readonly TimeSpan DefaultHookTimeout = TimeSpan.FromSeconds(5);

    /// <summary>Creates the observer.</summary>
    /// <param name="hooks">Every registered reaction hook (the no-op default included).</param>
    /// <param name="exerciseContext">The ambient, server-resolved exercise scope.</param>
    /// <param name="dbContext">The request's exercise-scoped unit of work (read only here).</param>
    /// <param name="logger">Diagnostics (ids only, never content).</param>
    public PressReleaseObserver(
        IEnumerable<IReleaseReactionHook> hooks,
        IExerciseContext exerciseContext,
        PulseDbContext dbContext,
        ILogger<PressReleaseObserver> logger)
    {
        ArgumentNullException.ThrowIfNull(hooks);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(logger);
        _hooks = hooks;
        _exerciseContext = exerciseContext;
        _dbContext = dbContext;
        _logger = logger;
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
        try
        {
            if (_exerciseContext.CurrentExerciseId is not { } ambient || ambient == Guid.Empty || ambient != item.ExerciseId)
            {
                LogOutOfScope(item.Id);
                return;
            }

            if (await BuildAsync(item) is not { } built)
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

        foreach (var hook in _hooks)
        {
            await RunHookAsync(hook, published);
        }
    }

    /// <summary>
    /// Runs one hook under <see cref="HookTimeout"/>. The hook's token is cancelled at the timeout, and the wait is abandoned
    /// then even if the hook ignores it; a timeout or a fault is logged and never escapes.
    /// </summary>
    private async Task RunHookAsync(IReleaseReactionHook hook, ReleasePublishedEvent published)
    {
        using var timeout = new CancellationTokenSource(HookTimeout);
        try
        {
            await hook.OnReleasePublishedAsync(published, timeout.Token).WaitAsync(HookTimeout, CancellationToken.None);
        }
        catch (TimeoutException)
        {
            // The wait can expire a moment before the token's own timer: cancel now so the hook is always told.
            await CancelQuietlyAsync(timeout);
            LogHookTimedOut(hook.GetType().Name, published.ContentItemId, HookTimeout.TotalSeconds);
        }
        catch (OperationCanceledException) when (timeout.IsCancellationRequested)
        {
            LogHookTimedOut(hook.GetType().Name, published.ContentItemId, HookTimeout.TotalSeconds);
        }
#pragma warning disable CA1031 // A failing hook never fails the publish, nor the other hooks.
        catch (Exception ex)
        {
            LogHookFailed(ex, hook.GetType().Name, published.ContentItemId);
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

    /// <summary>The event for <paramref name="item"/>, or null when its payload no longer reads as a release.</summary>
    private async Task<ReleasePublishedEvent?> BuildAsync(ContentItem item)
    {
        var stored = ReleasePayloadReader.TryParseObject(item.PayloadJson);
        var release = stored is null ? null : ReleasePayloadReader.Read(stored, fromStore: true, []);
        if (release is null || item.PublishedScenarioTime is not { } publishedAt)
        {
            return null;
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
            .Select(e => e.Actor.ActingHumanId)
            .FirstOrDefaultAsync(CancellationToken.None);

        return new ReleasePublishedEvent(
            item.Id,
            release.OrgPersonaId,
            item.OutletId,
            publishedAt,
            string.IsNullOrEmpty(publisher) ? item.ActingHumanId : publisher)
        {
            Headline = item.Headline,
            DocumentPresent = release.DocumentMediaId is not null,
            CrossPosted = item.PairedPostId is not null,
        };
    }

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
}
