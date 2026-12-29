namespace Pulse.WebApi.Features.Channels.Social;

using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Social.Moderation;

/// <summary>
/// Hides an item's paired Social post when the item leaves the participant world (channels-foundation story 18, Gate-1
/// decision 1, 2026-12-17): a retract or a delete takes the post down through Social's own takedown path
/// (<see cref="PostTakedownService"/>, through <see cref="IPairedPostTakedown"/>), so the post keeps its XC-010 soft
/// delete, participants drop it live (<c>PostRemoved</c>), and one <c>steering_action</c> records it.
/// </summary>
/// <remarks>
/// <para>
/// <b>Only the paired post.</b> The only post touched is the item's own <c>ContentItem.PairedPostId</c>. A post that is
/// already down (staff took it down by hand) is left exactly as it is, with no second event.
/// </para>
/// <para>
/// <b>Isolation (COR-001).</b> It acts only when the ambient scope is the item's exercise (fail closed otherwise), and does
/// its work in its OWN unit of work, a fresh DI scope whose <see cref="ExerciseContext"/> is set BEFORE
/// <see cref="PulseDbContext"/> is resolved (the observer contract: the funnel's tracked item is read-only). The takedown
/// resolves the post through the scoped post set, so another exercise's post can never be reached.
/// </para>
/// <para>
/// <b>Attribution.</b> The hide's <c>steering_action</c> is attributed as the funnel's other observers attribute a
/// lifecycle step (weather 04, deviation 3): the current staff session's human when there is one, otherwise the item's
/// provenance; an inject provenance with no inject id falls back to a controller attribution of the same human. The
/// takedown's own <c>post_taken_down</c> record (evaluation-timeline story 07) is stricter: it records the current staff
/// session's staff user id as the person who took the post down, and <c>null</c> when there is no staff session, never
/// the item's publisher.
/// </para>
/// <para>
/// <b>Never fails the change.</b> The retract or delete has already committed. A missing takedown service or a failure is
/// logged at Error, never thrown; the post stays up and staff can take it down by hand.
/// </para>
/// </remarks>
public sealed partial class PairedPostLifecycleObserver : IContentPublishedObserver
{
    /// <summary>The <c>steering_action</c> payload's <c>action</c>, as the console's takedown writes it.</summary>
    public const string TakedownAction = "takedown";

    /// <summary>The payload <c>reason</c> when the item was retracted.</summary>
    public const string ReasonRetracted = "content-retracted";

    /// <summary>The payload <c>reason</c> when the item was deleted.</summary>
    public const string ReasonDeleted = "content-deleted";

    /// <summary>The telemetry channel for the takedown event, as the console's takedown writes it.</summary>
    private const string SystemChannel = "system";

    /// <summary>The target entity type for the taken-down post.</summary>
    private const string PostEntityType = "post";

    /// <summary>The acting human when neither a staff session nor the item names one.</summary>
    private const string FallbackActingHuman = "paired-post-lifecycle";

    private const string FallbackTimeZone = "UTC";

    private static readonly JsonSerializerOptions PayloadOptions = new()
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly IServiceScopeFactory _scopes;
    private readonly IExerciseContext _exerciseContext;
    private readonly ILogger<PairedPostLifecycleObserver> _logger;
    private readonly ICurrentStaffSessionAccessor? _staffSession;

    /// <summary>Creates the observer.</summary>
    /// <param name="scopes">Creates the observer's own unit of work.</param>
    /// <param name="exerciseContext">The ambient, server-resolved exercise scope (the fail-closed check).</param>
    /// <param name="logger">Operational log.</param>
    /// <param name="staffSession">The current staff session, for attribution; optional.</param>
    public PairedPostLifecycleObserver(
        IServiceScopeFactory scopes,
        IExerciseContext exerciseContext,
        ILogger<PairedPostLifecycleObserver> logger,
        ICurrentStaffSessionAccessor? staffSession = null)
    {
        ArgumentNullException.ThrowIfNull(scopes);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(logger);
        _scopes = scopes;
        _exerciseContext = exerciseContext;
        _logger = logger;
        _staffSession = staffSession;
    }

    /// <inheritdoc />
    /// <remarks>
    /// A first publish has no paired post yet (the poster runs after it). A restore leaves the paired post hidden, by
    /// decision (Tom, 2026-12-17); re-showing it is story 18's follow-up (Social's takedown has no reverse path).
    /// </remarks>
    public Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        return Task.CompletedTask;
    }

    /// <inheritdoc />
    /// <remarks>The funnel calls this for a retract and for the soft delete of a published item.</remarks>
    public async Task OnRetractedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);

        if (item.PairedPostId is not { } postId)
        {
            return;
        }

        // Fail closed: act only inside the item's own, server-resolved exercise.
        if (_exerciseContext.CurrentExerciseId is not { } ambient || ambient == Guid.Empty || ambient != item.ExerciseId)
        {
            LogOutOfScope(item.Id);
            return;
        }

        try
        {
            var (caller, staffUserId) = await CallerAsync(item);
            await HideInScopeAsync(item, postId, caller, staffUserId);
        }
#pragma warning disable CA1031 // The retract or delete has committed; hiding its post must never fail it.
        catch (Exception ex)
        {
            LogHideFailed(ex, postId, item.Id);
        }
#pragma warning restore CA1031
    }

    private async Task HideInScopeAsync(ContentItem item, Guid postId, ContentCaller caller, Guid? staffUserId)
    {
        await using var scope = _scopes.CreateAsyncScope();
        if (scope.ServiceProvider.GetRequiredService<IExerciseContext>() is not ExerciseContext context)
        {
            throw new InvalidOperationException(
                "The registered IExerciseContext is not settable; the paired post cannot be hidden in scope (COR-001).");
        }

        // BEFORE anything that captures it (PulseDbContext reads it when built).
        context.CurrentExerciseId = item.ExerciseId;

        var takedown = scope.ServiceProvider.GetService<IPairedPostTakedown>();
        if (takedown is null)
        {
            LogNoTakedownService(postId, item.Id);
            return;
        }

        // The takedown's own record (post_taken_down) names ONLY the staff user of the session that made this change, never
        // the item's provenance: with no staff session (an automated retract) it records nobody, not the publisher.
        var result = await takedown.TakeDownAsync(postId, staffUserId, CancellationToken.None);
        if (result.Outcome != PostTakedownOutcome.Removed || result.DeletedAt is not { } hiddenAt)
        {
            // Already down (staff took it down by hand), or gone: nothing happened, so nothing is recorded.
            return;
        }

        var db = scope.ServiceProvider.GetRequiredService<PulseDbContext>();
        var facts = await scope.ServiceProvider.GetRequiredService<ExerciseFactsReader>().GetAsync(item.ExerciseId, CancellationToken.None);
        db.TelemetryEvents.Add(BuildEvent(item, postId, caller, hiddenAt, facts?.TimeZone));
        await db.SaveChangesAsync(CancellationToken.None);
    }

    /// <summary>
    /// The one <c>steering_action</c> for the hide: the console takedown's shape (<c>channel: system</c>, target the post,
    /// <c>payload { action: takedown, category }</c>) plus the shared item and why. The scenario time is the takedown's own
    /// stamp; the wall clock is the server's.
    /// </summary>
    private static TelemetryEvent BuildEvent(
        ContentItem item, Guid postId, ContentCaller caller, DateTimeOffset hiddenAt, string? timeZone)
    {
        var actingHumanId = string.IsNullOrEmpty(caller.ActingHumanId) ? null : caller.ActingHumanId;
        var actor = caller.Origin switch
        {
            ChannelVocabulary.OriginParticipant => new TelemetryActor
            {
                Kind = "participant", ParticipantId = actingHumanId, ActingHumanId = actingHumanId,
            },
            ChannelVocabulary.OriginEngine => new TelemetryActor { Kind = "engine", ActingHumanId = actingHumanId },
            _ => new TelemetryActor { Kind = "system", ActingHumanId = actingHumanId },
        };
        var wallClock = DateTimeOffset.UtcNow;

        return new TelemetryEvent
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = item.ExerciseId,
            EventType = "steering_action",
            Channel = SystemChannel,
            Actor = actor,
            Origin = ContentTelemetry.TelemetryOriginOf(caller.Origin),
            InjectId = caller.InjectId?.ToString(),
            WallClockTime = wallClock,
            ScenarioTime = hiddenAt,
            TimeZone = string.IsNullOrWhiteSpace(timeZone) ? FallbackTimeZone : timeZone,
            Target = new TelemetryTarget { EntityType = PostEntityType, EntityId = postId.ToString() },
            Payload = JsonSerializer.Serialize(
                new HidePayload(
                    TakedownAction,
                    TakedownCategories.Other,
                    item.DeletedAt is null ? ReasonRetracted : ReasonDeleted,
                    item.Id.ToString()),
                PayloadOptions),
            EmittedAt = wallClock,
        };
    }

    /// <summary>
    /// Who made the change, twice over. <c>Caller</c> attributes the hide's <c>steering_action</c>: the staff session's human
    /// when the change comes from a staff request, otherwise the item's provenance (an inject provenance with no inject id
    /// falls back to a controller attribution of the same human; weather 04, deviation 3). <c>StaffUserId</c> is what the
    /// takedown's <c>post_taken_down</c> record names as the person who took the post down: the current staff session's
    /// staff user id, or <c>null</c> when there is no staff session. It never falls back to the item's provenance, because
    /// the item's publisher did not take the post down (evaluation-timeline story 07).
    /// </summary>
    private async Task<(ContentCaller Caller, Guid? StaffUserId)> CallerAsync(ContentItem item)
    {
        if (_staffSession is not null
            && await _staffSession.GetCurrentStaffSessionAsync(CancellationToken.None) is { } staff)
        {
            return (
                new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = staff.StaffUserId.ToString() },
                staff.StaffUserId);
        }

        var actingHuman = string.IsNullOrWhiteSpace(item.ActingHumanId) ? FallbackActingHuman : item.ActingHumanId;
        if (item.Origin == ChannelVocabulary.OriginInject && item.InjectId is null)
        {
            return (new ContentCaller { Origin = ChannelVocabulary.OriginController, ActingHumanId = actingHuman }, null);
        }

        return (
            new ContentCaller
            {
                Origin = item.Origin,
                ActingHumanId = actingHuman,
                InjectId = item.Origin == ChannelVocabulary.OriginInject ? item.InjectId : null,
            },
            null);
    }

    [LoggerMessage(
        EventId = 7601,
        Level = LogLevel.Error,
        Message = "Content item {ContentItemId} is outside the resolved exercise scope; its paired post was not hidden (COR-001).")]
    private partial void LogOutOfScope(Guid contentItemId);

    [LoggerMessage(
        EventId = 7602,
        Level = LogLevel.Error,
        Message = "No post takedown service is registered; paired post {PostId} of content item {ContentItemId} stays up.")]
    private partial void LogNoTakedownService(Guid postId, Guid contentItemId);

    [LoggerMessage(
        EventId = 7603,
        Level = LogLevel.Error,
        Message = "Hiding paired post {PostId} of content item {ContentItemId} failed; the post stays up and can be taken down by hand.")]
    private partial void LogHideFailed(Exception exception, Guid postId, Guid contentItemId);

    private sealed record HidePayload(
        [property: JsonPropertyName("action")] string Action,
        [property: JsonPropertyName("category")] string Category,
        [property: JsonPropertyName("reason")] string Reason,
        [property: JsonPropertyName("contentId")] string ContentId);
}
