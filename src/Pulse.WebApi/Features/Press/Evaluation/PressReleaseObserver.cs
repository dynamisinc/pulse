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
/// fault of the observer itself is caught too. A restore (retracted → published) is not a new release publish and raises
/// nothing (the funnel does not call this member for one).
/// </para>
/// <para>
/// <b>Isolation (XC-001).</b> It acts only when the ambient, server-resolved scope is the item's exercise (fail closed
/// otherwise); its one read (the publish event, for the acting human) goes through the request's scoped context and the
/// central exercise filter. The item is the funnel's tracked instance: it is only read.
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
            try
            {
                await hook.OnReleasePublishedAsync(published, CancellationToken.None);
            }
#pragma warning disable CA1031 // A failing hook never fails the publish, nor the other hooks.
            catch (Exception ex)
            {
                LogHookFailed(ex, hook.GetType().Name, item.Id);
            }
#pragma warning restore CA1031
        }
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
        // drafter, used only if the event cannot be read.
        var itemId = item.Id.ToString();
        var publisher = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Target!.EntityId == itemId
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
}
