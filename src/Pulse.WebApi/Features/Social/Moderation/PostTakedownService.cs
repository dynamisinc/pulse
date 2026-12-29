namespace Pulse.WebApi.Features.Social.Moderation;

using System.Text.Json;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Realtime;
using Pulse.WebApi.Features.Social.Engagement;

/// <summary>
/// Controller takedown (demo-polish B6; CTL-025, XC-010, COR-001, XC-002). Soft-deletes one post in the
/// caller's exercise by stamping <c>Post.DeletedAt</c> in scenario time, records it as one server-written
/// <c>post_taken_down</c> event (evaluation-timeline story 07, XC-004), then tells the exercise's subscribers
/// to drop it (<c>PostRemoved</c>). Scoped lifetime, matching the <see cref="PulseDbContext"/> unit of work.
/// </summary>
/// <remarks>
/// <para>
/// <b>Soft delete only (XC-010).</b> The only write is <c>UPDATE Posts SET DeletedAt = …</c>. The post row,
/// its <c>PostMediaItem</c> rows and their blobs all stay, for the staff record. The participant read paths key
/// off <c>DeletedAt</c>: they omit the post (a taken-down reply shows as a tombstone in its parent thread).
/// </para>
/// <para>
/// <b>Isolation (COR-001, DP-16).</b> The exercise comes only from <see cref="IExerciseContext"/>. The post is
/// looked up and updated through the scoped <see cref="PulseDbContext.Posts"/> set, so the central query filter
/// applies to both the read and the <c>ExecuteUpdate</c>. Another exercise's post id therefore does not
/// resolve: the caller gets <see cref="PostTakedownOutcome.NotFound"/>, the same as for an unknown id, and that
/// post is never touched.
/// </para>
/// <para>
/// <b>Idempotent, including under a race.</b> The update is conditional (<c>WHERE DeletedAt IS NULL</c>) and
/// atomic, so only the first takedown stamps the row, records it and broadcasts. A repeat, or a concurrent duplicate
/// that lost the race, changes nothing, does not move <c>DeletedAt</c>, writes no event and does not broadcast
/// again. The update writes only <c>DeletedAt</c>, never <c>ExerciseId</c>, so the <c>SaveChanges</c> scope guard
/// (which <c>ExecuteUpdate</c> bypasses) has nothing to check there; the event it adds IS checked by it.
/// </para>
/// <para>
/// <b>Scenario time (COR-053), never the wall clock.</b> <c>DeletedAt</c> follows the <c>FollowService</c>
/// pattern. A RUNNING exercise clock (<see cref="IExerciseClock"/>, COR-050) is authoritative and is used as
/// is, never clamped: a post's <c>CreatedScenarioTime</c> can still come from the client in this phase, so
/// clamping the clock to it would let a post stamped ahead of the clock push the takedown forward. Without a
/// running clock, the fallback is the exercise's stored <c>CurrentScenarioTime</c>, then (where
/// <c>FollowService</c> would use the server clock) the post's own <c>CreatedScenarioTime</c>. Only this
/// fallback is clamped to be no earlier than the post's <c>CreatedScenarioTime</c>, because no API writes the
/// stored value (only the seed sets it), so it can be stale. The stamped value is always a scenario instant,
/// never <c>DateTimeOffset.UtcNow</c>.
/// </para>
/// <para>
/// <b>A failed broadcast never fails the takedown.</b> Once the update has committed, the takedown has
/// happened. If <c>PostRemoved</c> then fails to send, the failure is logged as a warning and the caller still
/// gets <see cref="PostTakedownOutcome.Removed"/> (204). Answering 500 would be wrong twice: the post IS down,
/// and the console's retry would be an idempotent no-op that never re-broadcasts. Participants who missed the
/// push drop the post on their next feed read.
/// </para>
/// <para>
/// <b>Live reply counts (demo-feedback DF-17).</b> Taking down a REPLY lowers its parent's shown reply count, so
/// after <c>PostRemoved</c> the parent's new counts go out as <c>PostEngagementChanged</c> (the takedown stamp raises
/// the parent's database-derived version by one, <see cref="PostEngagementVersion"/>). With that, every change that
/// moves a shown count pushes a frame, which is what lets a client trust a held frame over an older read. A failure
/// is logged and swallowed like the removal itself; a top-level takedown pushes nothing new.
/// </para>
/// <para>
/// <b>One server-written record (evaluation-timeline story 07, XC-004; reverses DP-9).</b> DP-9 kept the server
/// silent because the console's <c>steering_action</c> already carried the category and a second event "would
/// double-count the action". But that client event can be lost or forged, so the evaluator timeline could never
/// name who took a post down. The service now writes exactly one <c>post_taken_down</c> event
/// (<see cref="TakenDownEventType"/>) per real takedown: the acting staff user (<c>actor.actingHumanId</c> on a
/// <c>system</c> actor; omitted when there is none), the post target, the category (<c>payload.category</c>), the
/// scenario time equal to <c>DeletedAt</c>, the server wall clock and the exercise's time zone. The type is
/// server-owned (<c>ServerOwnedTelemetryEventTypes</c>), so <c>POST /api/telemetry</c> refuses it from any session.
/// Double counting does not arise: the two are different event types, and nothing in the server, the reports or
/// the exports counts takedowns from telemetry (the report's <c>postsTakenDown</c> counts <c>Post.DeletedAt</c>).
/// A future takedown metric must count ONE of them, and should count this one. The operational log line stays.
/// </para>
/// <para>
/// <b>Atomic with the soft delete.</b> The stamp is an <c>ExecuteUpdate</c>, not a <c>SaveChanges</c>, so the update
/// and the event's insert run in one explicit transaction inside the context's execution strategy (so a retrying
/// SQL strategy, if one is configured, replays the whole unit). A failure before the commit rolls back both: the
/// post stays live and no event exists. A replay never carries a half-written event over from the failed attempt.
/// </para>
/// <para>
/// <b>Participants never see it (XC-002).</b> The event is staff-side telemetry. <c>PostRemoved</c> still carries the
/// post id only, and no participant read path changes: no actor and no category reaches a participant.
/// </para>
/// </remarks>
public sealed partial class PostTakedownService
{
    /// <summary>
    /// The server-owned XC-004 event type recorded once per real takedown (evaluation-timeline story 07). Refused over
    /// HTTP (<c>ServerOwnedTelemetryEventTypes</c>), so a row of this type can only have come from this service.
    /// </summary>
    public const string TakenDownEventType = "post_taken_down";

    /// <summary>The event's channel: the post is a social post.</summary>
    public const string TakenDownChannel = "social";

    /// <summary>The event's <c>target.entityType</c>.</summary>
    public const string PostEntityType = "post";

    private const string SystemActorKind = "system";
    private const string FallbackTimeZone = "UTC";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly IOrganizationContext _organizationContext;
    private readonly IExerciseClock _exerciseClock;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly IFeedBroadcaster _feedBroadcaster;
    private readonly ILogger<PostTakedownService> _logger;
    private readonly IPostEngagementReader? _engagementReader;

    /// <summary>Creates the service over its persistence, scope, clock, fan-out and logging collaborators.</summary>
    /// <param name="dbContext">The persistence context. Its central exercise filter scopes every post read and update.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (COR-001), the only scope source.</param>
    /// <param name="organizationContext">The server-resolved customer tenant, which bounds the one <c>Exercises</c> read.</param>
    /// <param name="exerciseClock">The native per-exercise scenario clock (COR-050).</param>
    /// <param name="exerciseFacts">
    /// The resolved exercise's row (its time zone, for the <c>post_taken_down</c> event), read by the
    /// <see cref="IExerciseContext"/> id only.
    /// </param>
    /// <param name="feedBroadcaster">The real-time fan-out that carries <c>PostRemoved</c>.</param>
    /// <param name="logger">Operational log (the takedown record and broadcast failures).</param>
    /// <param name="engagementReader">
    /// The engagement read the feed projection uses, for a taken-down reply's parent push (DF-17). Optional: without
    /// it a takedown pushes no parent counts.
    /// </param>
    public PostTakedownService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        IOrganizationContext organizationContext,
        IExerciseClock exerciseClock,
        ExerciseFactsReader exerciseFacts,
        IFeedBroadcaster feedBroadcaster,
        ILogger<PostTakedownService> logger,
        IPostEngagementReader? engagementReader = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(organizationContext);
        ArgumentNullException.ThrowIfNull(exerciseClock);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(feedBroadcaster);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _organizationContext = organizationContext;
        _exerciseClock = exerciseClock;
        _exerciseFacts = exerciseFacts;
        _feedBroadcaster = feedBroadcaster;
        _logger = logger;
        _engagementReader = engagementReader;
    }

    /// <summary>
    /// Takes down <paramref name="postId"/> in the caller's exercise. Live: stamp <c>DeletedAt</c> (scenario
    /// time) and write the one <c>post_taken_down</c> event in the same transaction, then log the takedown and
    /// broadcast <c>PostRemoved</c>. Already down (or a lost race): no-op, no event. Unknown or another exercise's:
    /// not found, nothing written.
    /// </summary>
    /// <param name="postId">The post to take down. Resolved only through the exercise-scoped post set.</param>
    /// <param name="category">
    /// The validated takedown category (one of <see cref="TakedownCategories.All"/>). Recorded in the event's
    /// payload and the log line; never sent to participants.
    /// </param>
    /// <param name="staffUserId">
    /// The acting staff user, from the server-resolved session principal, or <c>null</c> when there is none (a
    /// retraction hide with no staff caller). Recorded as the event's <c>actor.actingHumanId</c> and in the log line.
    /// </param>
    /// <param name="cancellationToken">Cancellation token for the lookup, the update and the event.</param>
    /// <returns>The outcome the endpoint maps to an HTTP status.</returns>
    public async Task<PostTakedownResult> TakeDownAsync(
        Guid postId,
        string category,
        Guid? staffUserId,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(category);

        // 1. Scope comes only from IExerciseContext (COR-001). Fail closed when it is unresolved.
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return PostTakedownResult.ScopeUnresolved();
        }

        var exerciseId = scope.Value;

        // 2. Resolve through the scoped set with a LINQ predicate. Another exercise's id does not match under the
        //    central filter, so it is indistinguishable from an unknown id (DP-16).
        var post = await _dbContext.Posts
            .AsNoTracking()
            .Where(candidate => candidate.Id == postId)
            .Select(candidate => new { candidate.DeletedAt, candidate.CreatedScenarioTime, candidate.ParentPostId })
            .FirstOrDefaultAsync(cancellationToken);
        if (post is null)
        {
            return PostTakedownResult.NotFound();
        }

        if (post.DeletedAt is not null)
        {
            // Idempotent repeat: already down. Leave DeletedAt where it is and do not broadcast again.
            return PostTakedownResult.AlreadyRemoved();
        }

        // 3. Scenario time (COR-053), resolved server-side, never from the request and never the wall clock. One
        //    wall-clock read for the event, and the exercise's own zone (read by the resolved id only).
        var deletedAt = await ResolveScenarioTimeAsync(exerciseId, post.CreatedScenarioTime, cancellationToken);
        var now = DateTimeOffset.UtcNow;
        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        var timeZone = string.IsNullOrWhiteSpace(facts?.TimeZone) ? FallbackTimeZone : facts.TimeZone;

        // 4. Soft delete (XC-010) and its one event (XC-004), atomically: an explicit transaction inside the
        //    execution strategy, because the stamp is an ExecuteUpdate that SaveChanges' own transaction never sees.
        //    ASSUMPTION: no retrying execution strategy is configured (no EnableRetryOnFailure), so this runs once. If one
        //    is ever enabled, a commit that succeeded but whose acknowledgement was lost would replay, match zero rows and
        //    answer AlreadyRemoved, skipping the PostRemoved broadcast. Revisit then (e.g. ExecuteInTransactionAsync with a
        //    verifySucceeded check that the post_taken_down row exists).
        var stamped = await _dbContext.Database.CreateExecutionStrategy().ExecuteAsync(
            ct => StampAndRecordAsync(exerciseId, postId, deletedAt, category, staffUserId, timeZone, now, ct),
            cancellationToken);
        if (!stamped)
        {
            return PostTakedownResult.AlreadyRemoved();
        }

        // 5. The takedown has committed (with its event): the operational log line.
        LogPostTakenDown(exerciseId, postId, staffUserId, category);

        // 6. Tell participants to drop it live: the post id only (XC-002), to this exercise's group only. The
        //    request's token is NOT passed: a client that disconnects now must not cancel the broadcast, because
        //    its retry is an idempotent no-op that would never re-send it. A failure is logged, never surfaced.
        try
        {
            await _feedBroadcaster.BroadcastPostRemovedAsync(exerciseId, postId, CancellationToken.None);
        }
#pragma warning disable CA1031 // A broadcast fault must never turn a committed takedown into a failed request.
        catch (Exception ex)
        {
            LogPostRemovedBroadcastFailed(ex, exerciseId, postId);
        }
#pragma warning restore CA1031

        // 7. DF-17: a taken-down reply lowered its parent's reply count; push the parent's new counts.
        if (post.ParentPostId is { } parentPostId && _engagementReader is not null)
        {
            await BroadcastParentEngagementAsync(exerciseId, parentPostId, _engagementReader);
        }

        return PostTakedownResult.Removed(deletedAt);
    }

    /// <summary>
    /// One attempt of the atomic unit: the conditional soft delete and, only when it stamped the row, the one
    /// <c>post_taken_down</c> event, committed together. Returns whether this attempt took the post down.
    /// </summary>
    /// <remarks>
    /// The update is an atomic, conditional <c>UPDATE</c> through the scoped set, never a <c>DELETE</c>. If a concurrent
    /// takedown stamped the row after the caller's read, it matches zero rows: the transaction rolls back with nothing
    /// written, so <c>DeletedAt</c> never moves, no second event exists and only one <c>PostRemoved</c> goes out. If the
    /// insert or the commit fails, the transaction rolls back the stamp too, and the event is detached from the change
    /// tracker so a replay by a retrying strategy (or any later <c>SaveChanges</c> on this context) never inserts it.
    /// </remarks>
    private async Task<bool> StampAndRecordAsync(
        Guid exerciseId,
        Guid postId,
        DateTimeOffset deletedAt,
        string category,
        Guid? staffUserId,
        string timeZone,
        DateTimeOffset now,
        CancellationToken cancellationToken)
    {
        await using var transaction = await _dbContext.Database.BeginTransactionAsync(cancellationToken);

        var stamped = await _dbContext.Posts
            .Where(candidate => candidate.Id == postId && candidate.DeletedAt == null)
            .ExecuteUpdateAsync(
                setters => setters.SetProperty(candidate => candidate.DeletedAt, (DateTimeOffset?)deletedAt),
                cancellationToken);
        if (stamped == 0)
        {
            await transaction.RollbackAsync(cancellationToken);
            return false;
        }

        var takenDown = BuildTakenDownEvent(exerciseId, postId, deletedAt, category, staffUserId, timeZone, now);
        _dbContext.TelemetryEvents.Add(takenDown);
        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            await transaction.CommitAsync(cancellationToken);
        }
        catch
        {
            // The transaction's dispose rolls the stamp back; the event must not outlive it in the tracker.
            Detach(takenDown);
            throw;
        }

        return true;
    }

    /// <summary>Stops tracking <paramref name="takenDown"/> and its owned actor and target rows.</summary>
    private void Detach(TelemetryEvent takenDown)
    {
        var entries = _dbContext.ChangeTracker.Entries()
            .Where(entry => ReferenceEquals(entry.Entity, takenDown)
                || ReferenceEquals(entry.Entity, takenDown.Actor)
                || ReferenceEquals(entry.Entity, takenDown.Target))
            .ToList();
        foreach (var entry in entries)
        {
            entry.State = EntityState.Detached;
        }
    }

    /// <summary>
    /// The one <c>post_taken_down</c> event, against the locked v0 envelope. Every field is stamped server-side: the
    /// resolved exercise, the post target, the takedown's own scenario instant, the server wall clock and the
    /// exercise's zone. The actor is the acting staff human on a <c>system</c> actor (the other staff-action events'
    /// shape); with no human, <c>actingHumanId</c> is omitted (null), never an empty string. The payload carries the
    /// category only: no post text, no names.
    /// </summary>
    private static TelemetryEvent BuildTakenDownEvent(
        Guid exerciseId,
        Guid postId,
        DateTimeOffset deletedAt,
        string category,
        Guid? staffUserId,
        string timeZone,
        DateTimeOffset now) => new()
        {
            EventId = Guid.NewGuid().ToString(),
            SchemaVersion = "v0",
            ExerciseId = exerciseId,
            EventType = TakenDownEventType,
            Channel = TakenDownChannel,
            Actor = new TelemetryActor
            {
                Kind = SystemActorKind,
                ActingHumanId = staffUserId is { } staff && staff != Guid.Empty ? staff.ToString() : null,
            },
            WallClockTime = now,
            ScenarioTime = deletedAt,
            TimeZone = timeZone,
            Target = new TelemetryTarget { EntityType = PostEntityType, EntityId = postId.ToString() },
            Payload = JsonSerializer.Serialize(new TakenDownPayload(category)),
            EmittedAt = now,
        };

    /// <summary>
    /// Pushes <c>PostEngagementChanged</c> for a taken-down reply's parent (version first, then the shown counts).
    /// Never throws: the takedown has committed. The request's token is not used, as for <c>PostRemoved</c>.
    /// </summary>
    private async Task BroadcastParentEngagementAsync(
        Guid exerciseId, Guid parentPostId, IPostEngagementReader engagementReader)
    {
        try
        {
            var change = await PostEngagementVersion.ReadChangeAsync(
                _dbContext, engagementReader, parentPostId, CancellationToken.None);
            if (change is not null)
            {
                await _feedBroadcaster.BroadcastPostEngagementChangedAsync(exerciseId, change, CancellationToken.None);
            }
        }
#pragma warning disable CA1031 // A push fault must never turn a committed takedown into a failed request.
        catch (Exception ex)
        {
            LogParentEngagementBroadcastFailed(ex, exerciseId, parentPostId);
        }
#pragma warning restore CA1031
    }

    /// <summary>
    /// The scenario instant to stamp for <paramref name="exerciseId"/>: the running exercise clock, unclamped;
    /// otherwise the exercise's stored <c>CurrentScenarioTime</c> (or <paramref name="postScenarioTime"/> when
    /// unset), clamped to be no earlier than <paramref name="postScenarioTime"/>. Never the wall clock (COR-053).
    /// </summary>
    /// <param name="exerciseId">The resolved exercise scope.</param>
    /// <param name="postScenarioTime">The post's own creation instant (scenario time): the last fallback, and the floor for the fallbacks only.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The scenario instant to stamp on <c>Post.DeletedAt</c>.</returns>
    private async Task<DateTimeOffset> ResolveScenarioTimeAsync(
        Guid exerciseId,
        DateTimeOffset postScenarioTime,
        CancellationToken cancellationToken)
    {
        // A running clock is authoritative: never clamp it to the post's (possibly client-supplied) time.
        var clockTime = _exerciseClock.CurrentScenarioTime(exerciseId);
        if (clockTime is not null)
        {
            return clockTime.Value;
        }

        // Fallback only: the stored value can be stale (only the seed writes it), so never record a takedown
        // earlier than the post it removed.
        var fallback = await ReadStoredScenarioTimeAsync(exerciseId, cancellationToken) ?? postScenarioTime;
        return fallback < postScenarioTime ? postScenarioTime : fallback;
    }

    /// <summary>The exercise's stored <c>CurrentScenarioTime</c>, or <c>null</c>.</summary>
    /// <param name="exerciseId">The resolved exercise scope.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The stored scenario instant, or <c>null</c> when unset or out of the caller's tenant.</returns>
    private async Task<DateTimeOffset?> ReadStoredScenarioTimeAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        // Exercise is not IExerciseScoped (it IS the scope), so the central filter does not cover it. The id
        // comes from IExerciseContext, and the read is also bounded to the caller's resolved tenant. An
        // unresolved tenant matches nothing, which falls through to the post's own scenario time.
        return await _dbContext.Exercises
            .AsNoTracking()
            .InOrganization(_organizationContext.CurrentOrganizationId)
            .Where(exercise => exercise.Id == exerciseId)
            .Select(exercise => exercise.CurrentScenarioTime)
            .FirstOrDefaultAsync(cancellationToken);
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Information,
        Message = "Post {PostId} taken down in exercise {ExerciseId} by staff user {StaffUserId} (category {Category}).")]
    private partial void LogPostTakenDown(Guid exerciseId, Guid postId, Guid? staffUserId, string category);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "PostRemoved broadcast failed for post {PostId} in exercise {ExerciseId}. The takedown is committed; connected participants drop the post on their next feed read.")]
    private partial void LogPostRemovedBroadcastFailed(Exception exception, Guid exerciseId, Guid postId);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "PostEngagementChanged push failed for taken-down reply's parent {PostId} in exercise {ExerciseId}. The takedown is committed; connected participants see the new count on their next read.")]
    private partial void LogParentEngagementBroadcastFailed(Exception exception, Guid exerciseId, Guid postId);

    /// <summary>The <c>post_taken_down</c> payload: <c>{ "category": "..." }</c>.</summary>
    /// <param name="Category">The takedown category (<see cref="TakedownCategories.All"/>).</param>
    private sealed record TakenDownPayload([property: JsonPropertyName("category")] string Category);
}
