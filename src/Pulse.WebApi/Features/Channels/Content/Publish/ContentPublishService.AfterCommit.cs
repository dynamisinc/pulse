namespace Pulse.WebApi.Features.Channels.Content.Publish;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;

// The post-commit half of the funnel: the participant-safe broadcast, the observers and the optional side effects. Every
// step runs after the state change committed, with CancellationToken.None (a client that disconnects now must not cancel
// the fan-out of a change that already happened), and none of them can fail the call or roll the change back.
public sealed partial class ContentPublishService
{
    /// <summary>The warning when an alert was requested but no <see cref="IAlertRaiser"/> is registered.</summary>
    public const string NoAlertSourceMessage = "An alert was requested, but no alert source is available; none was raised.";

    /// <summary>The warning when the item was retracted before its alert went up, so the alert came down with it.</summary>
    public const string AlertTakenDownMessage = "The item was retracted while it was being published, so its alert was taken down.";

    /// <summary>The warning when an alert could not be raised.</summary>
    public const string AlertFailedMessage = "The alert could not be raised; the item was published without it.";

    /// <summary>The warning when a paired post was requested but no <see cref="IPairedSocialPoster"/> is registered.</summary>
    public const string NoPairedPosterMessage = "A paired Social post was requested, but no paired poster is available; none was made.";

    /// <summary>The warning when the outlet has no paired persona.</summary>
    public const string NoPairedPersonaMessage = "The outlet has no paired Social account; no post was made.";

    /// <summary>The warning when the paired post could not be made.</summary>
    public const string PairedPostFailedMessage = "The paired Social post could not be made; the item was published without it.";

    /// <summary>The note when a kind that owns its publish options was sent options asking for a side effect (story 04 CR-1).</summary>
    public const string OwnedOptionsIgnoredMessage =
        "This kind sets its own alert and post from its content; the alert and post options sent with the request were ignored.";

    /// <summary>The warning when the side effects' ids could not be recorded on the item.</summary>
    public const string SideEffectIdsNotRecordedMessage = "The side effects ran, but their ids could not be recorded on the item.";

    private enum ObserverEvent
    {
        Published,
        Revised,
        Retracted,
    }

    private Task BroadcastPublishedAsync(ContentItem item) =>
        BroadcastAsync(item, async () =>
            await _broadcaster.BroadcastContentPublishedAsync(
                item.ExerciseId, await _projector.ToSummaryAsync(item, CancellationToken.None), CancellationToken.None));

    private Task BroadcastRevisedAsync(ContentItem item) =>
        BroadcastAsync(item, async () =>
            await _broadcaster.BroadcastContentRevisedAsync(
                item.ExerciseId, await _projector.ToRevisedAsync(item, CancellationToken.None), CancellationToken.None));

    private Task BroadcastRetractedAsync(ContentItem item, DateTimeOffset retractedScenarioTime) =>
        BroadcastAsync(item, async () =>
            await _broadcaster.BroadcastContentRetractedAsync(
                item.ExerciseId,
                await _projector.ToRetractedAsync(item, retractedScenarioTime, CancellationToken.None),
                CancellationToken.None));

    /// <summary>
    /// One participant-safe frame. Lifecycle routing (no live push to participants after EndEx, #640) is the
    /// broadcaster's, exactly as for posts. A failure is logged: connected clients converge on their next read.
    /// </summary>
    private async Task BroadcastAsync(ContentItem item, Func<Task> send)
    {
        try
        {
            await send();
        }
#pragma warning disable CA1031 // A broadcast fault must never turn a committed change into a failed call.
        catch (Exception ex)
        {
            LogBroadcastFailed(ex, item.Id, item.ExerciseId);
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// Tells every observer, through the interface type (the revise/retract members are default no-ops). An observer
    /// that throws is logged and skipped; the rest still run.
    /// </summary>
    private async Task NotifyAsync(ContentItem item, ObserverEvent kind)
    {
        foreach (IContentPublishedObserver observer in _observers)
        {
            try
            {
                var task = kind switch
                {
                    ObserverEvent.Published => observer.OnPublishedAsync(item, CancellationToken.None),
                    ObserverEvent.Revised => observer.OnRevisedAsync(item, CancellationToken.None),
                    _ => observer.OnRetractedAsync(item, CancellationToken.None),
                };
                await task;
            }
#pragma warning disable CA1031 // An observer fault must never fail a change that has already committed.
            catch (Exception ex)
            {
                LogObserverFailed(ex, observer.GetType().Name, item.Id);
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>
    /// Tells every observer that a publish's side effects have run (story 04 cold-review CR-1), through the interface type
    /// (a default no-op). An observer that throws is logged and skipped; the rest still run.
    /// </summary>
    private async Task NotifySideEffectsCompletedAsync(ContentItem item, PublishSideEffectsOutcome outcome)
    {
        foreach (IContentPublishedObserver observer in _observers)
        {
            try
            {
                await observer.OnPublishSideEffectsCompletedAsync(item, outcome, CancellationToken.None);
            }
#pragma warning disable CA1031 // An observer fault must never fail a change that has already committed.
            catch (Exception ex)
            {
                LogObserverFailed(ex, observer.GetType().Name, item.Id);
            }
#pragma warning restore CA1031
        }
    }

    /// <summary>Whether the STORED item is retracted now, whatever this unit of work still holds.</summary>
    private Task<bool> IsRetractedAsync(Guid id) =>
        _db.ContentItems.AsNoTracking().AnyAsync(
            stored => stored.Id == id && stored.Status == ChannelVocabulary.StatusRetracted, CancellationToken.None);

    /// <summary>
    /// The optional side effects of a publish (FC-7): the alert through <see cref="IAlertRaiser"/> and the link card
    /// through <see cref="IPairedSocialPoster"/>, each only when the resolved options ask for it. An absent seam or a
    /// failure is a warning in the result, never a failed publish. The ids that come back are recorded on the item in
    /// a follow-up save that does not bump the version (they are not a state change).
    /// </summary>
    private async Task<IReadOnlyList<string>> RunSideEffectsAsync(ContentItem item, PublishOptions? options, ContentCaller caller)
    {
        var warnings = new List<string>();
        if (options is null)
        {
            return warnings;
        }

        // A side effect the resolver chose not to request (e.g. weather's stale-on-jump guard) is reported, not attempted.
        if (options.SkippedSideEffects is { Count: > 0 } skipped)
        {
            warnings.AddRange(skipped);
        }

        var recorded = false;
        if (options.Alert is { } alert)
        {
            var before = PendingEntities();
            if (_alertRaiser is null)
            {
                warnings.Add(NoAlertSourceMessage);
            }
            else
            {
                try
                {
                    var raised = await _alertRaiser.RaiseAsync(
                        new AlertRaise
                        {
                            Severity = alert.Severity,
                            Headline = string.IsNullOrWhiteSpace(alert.Headline) ? item.Headline : alert.Headline,
                            Href = await _projector.PermalinkAsync(item, CancellationToken.None),
                            SourceChannel = item.ChannelId,
                            SourceContentId = item.Id,
                            ExpiresScenarioTime = alert.ExpiresScenarioTime,
                        },
                        caller,
                        CancellationToken.None);
                    if (Guid.TryParse(raised?.Id, out var alertId))
                    {
                        item.AlertId = alertId;
                        recorded = true;

                        // The publish committed before this alert was stored, so a retract in between found no alert to
                        // clear (#1101). The alert is stored now: a retract that already committed is seen here, and a
                        // later one finds the alert itself, so no retracted item keeps its alert.
                        if (await IsRetractedAsync(item.Id))
                        {
                            await _alertRaiser.ClearAsync(alertId, caller, CancellationToken.None);
                            warnings.Add(AlertTakenDownMessage);
                        }
                    }
                }
#pragma warning disable CA1031 // A side-effect fault must never fail a publish that has already committed.
                catch (Exception ex)
                {
                    LogSideEffectFailed(ex, "alert", item.Id);
                    DiscardPendingWritesSince(before, item);
                    warnings.Add(AlertFailedMessage);
                }
#pragma warning restore CA1031
            }
        }

        // Story 18 Gate-1 L-3: the paired post shares this unit of work, so the post's own save also flushes a pending
        // item.AlertId from the alert above. If that item write conflicts, the save fails as a whole: the post is really
        // not made (PairedPostFailedMessage is true, though the cause is the item), and the final id-recording save below
        // meets the same conflict and adds SideEffectIdsNotRecordedMessage. The alert stays raised either way. Kept as is
        // on purpose: recording the alert id first would add a save to every alert-and-post publish for a rare race.
        if (options.PairedPost is { } paired)
        {
            var before = PendingEntities();
            if (_pairedPoster is null)
            {
                warnings.Add(NoPairedPosterMessage);
            }
            else
            {
                try
                {
                    var postId = await _pairedPoster.PostLinkCardAsync(item, paired.Text, caller, CancellationToken.None);
                    if (postId is { } id)
                    {
                        item.PairedPostId = id;
                        recorded = true;
                    }
                    else
                    {
                        warnings.Add(NoPairedPersonaMessage);
                    }
                }
#pragma warning disable CA1031 // A side-effect fault must never fail a publish that has already committed.
                catch (Exception ex)
                {
                    LogSideEffectFailed(ex, "paired post", item.Id);
                    DiscardPendingWritesSince(before, item);
                    warnings.Add(PairedPostFailedMessage);
                }
#pragma warning restore CA1031
            }
        }

        if (recorded)
        {
            try
            {
                await _db.SaveChangesAsync(CancellationToken.None);
            }
#pragma warning disable CA1031 // Recording the ids is best effort; the publish and the side effects already happened.
            catch (Exception ex)
            {
                LogSideEffectFailed(ex, "id recording", item.Id);
                warnings.Add(SideEffectIdsNotRecordedMessage);

                // The result must not report ids that were never stored: put the item back as the database has it.
                try
                {
                    await _db.Entry(item).ReloadAsync(CancellationToken.None);
                }
                catch (Exception reloadEx)
                {
                    LogSideEffectFailed(reloadEx, "reload after id recording", item.Id);
                    item.AlertId = null;
                    item.PairedPostId = null;
                }
            }
#pragma warning restore CA1031
        }

        return warnings;
    }

    /// <summary>The entities with a pending write right now (taken before a side effect runs).</summary>
    private HashSet<object> PendingEntities() =>
        _db.ChangeTracker.Entries()
            .Where(entry => entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
            .Select(entry => entry.Entity)
            .ToHashSet(ReferenceEqualityComparer.Instance);

    /// <summary>
    /// A side effect shares the request's unit of work; if it threw after adding or changing rows, those half-made
    /// writes must not ride along on the next save. Only what became pending DURING that side effect is detached, so an
    /// earlier side effect's writes (and the funnel's own item) are untouched.
    /// </summary>
    private void DiscardPendingWritesSince(HashSet<object> before, ContentItem item)
    {
        foreach (var entry in _db.ChangeTracker.Entries().ToList())
        {
            if (!ReferenceEquals(entry.Entity, item)
                && !before.Contains(entry.Entity)
                && entry.State is EntityState.Added or EntityState.Modified or EntityState.Deleted)
            {
                entry.State = EntityState.Detached;
            }
        }
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Warning,
        Message = "Content broadcast failed for item {ItemId} in exercise {ExerciseId}. The change is committed; clients converge on their next read.")]
    private partial void LogBroadcastFailed(Exception exception, Guid itemId, Guid exerciseId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Content observer {Observer} failed for item {ItemId}; the change itself was committed.")]
    private partial void LogObserverFailed(Exception exception, string observer, Guid itemId);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "Publish side effect ({SideEffect}) failed for item {ItemId}; the publish itself was committed.")]
    private partial void LogSideEffectFailed(Exception exception, string sideEffect, Guid itemId);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Warning,
        Message = "Staff projection failed for committed item {ItemId}; the result carries no item.")]
    private partial void LogProjectionFailed(Exception exception, Guid itemId);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Information,
        Message = "Publish options sent for item {ItemId} of kind {Kind} were ignored: the kind owns its publish options.")]
    private partial void LogOwnedOptionsIgnored(Guid itemId, string kind);
}
