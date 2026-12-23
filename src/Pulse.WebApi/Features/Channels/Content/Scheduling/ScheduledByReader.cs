namespace Pulse.WebApi.Features.Channels.Content.Scheduling;

using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>Who scheduled each of a batch of items (story 05): the seam the runner reads through, once per exercise per sweep.</summary>
public interface IScheduledByReader
{
    /// <summary>
    /// Who scheduled each of <paramref name="itemIds"/>, and when, in the ambient exercise scope. An item that is not
    /// visible in this scope (deleted, another exercise) is absent from the result.
    /// </summary>
    /// <param name="itemIds">The scheduled items, all of the ambient exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The scheduling human's caller and the scenario time of the schedule, by item id.</returns>
    Task<IReadOnlyDictionary<Guid, ScheduledBy>> ReadManyAsync(
        IReadOnlyCollection<Guid> itemIds, CancellationToken cancellationToken = default);
}

/// <summary>
/// Who a scheduled publish acts as (story 05): the human who SCHEDULED the item, with the origin of that schedule call,
/// read back from the item's latest <c>content_scheduled</c> (<c>action: schedule</c>) event — the funnel's durable record
/// of the schedule call, written in the same unit of work as the state change. No column holds it, and the item's own
/// <c>ActingHumanId</c> is whoever drafted it.
/// </summary>
/// <remarks>
/// <para>
/// The same event's scenario time is when the schedule was made: the floor for the publish stamp, so a schedule set for
/// a time already past never back-dates the item. An event whose scenario time equals its wall-clock time was stamped
/// while the exercise's scenario time was unknown (the funnel's wall-clock fallback), so it gives NO floor; the same rule
/// applies to the item's creation stamp in the fallback below.
/// </para>
/// <para>
/// The read runs in the items' exercise scope (the central filter confines it) and is one telemetry query per chunk of at
/// most <see cref="ChunkSize"/> ids (<c>Target.EntityId IN (…)</c>; in practice one query per batch), grouped in memory.
/// <c>TelemetryEvents</c> is indexed on <c>ExerciseId</c> only, so each query scans that exercise's events; an index on
/// the target (a migration) is a logged follow-up. When no schedule event can be read (telemetry pruned, a row written
/// before the funnel), the item's own attribution is used, with a staff <c>controller</c> origin for an engine draft,
/// since only staff schedule those (NWS-022), and the item's creation time as the floor (none when that stamp was the
/// wall-clock fallback, as above).
/// </para>
/// </remarks>
public sealed class ScheduledByReader : IScheduledByReader
{
    /// <summary>The most ids one query names in its <c>IN</c> list (H-1): a larger batch is read in chunks.</summary>
    internal const int ChunkSize = 500;

    private readonly PulseDbContext _db;

    /// <summary>Creates the reader.</summary>
    /// <param name="db">The items' exercise-scoped unit of work.</param>
    public ScheduledByReader(PulseDbContext db)
    {
        ArgumentNullException.ThrowIfNull(db);
        _db = db;
    }

    /// <summary>Who scheduled item <paramref name="itemId"/>, and when; null when it is not visible in this scope.</summary>
    /// <param name="itemId">The scheduled item.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The scheduling human's caller and the scenario time of the schedule.</returns>
    public async Task<ScheduledBy?> ReadAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        (await ReadManyAsync([itemId], cancellationToken).ConfigureAwait(false)).GetValueOrDefault(itemId);

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, ScheduledBy>> ReadManyAsync(
        IReadOnlyCollection<Guid> itemIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(itemIds);
        var result = new Dictionary<Guid, ScheduledBy>();
        if (itemIds.Count == 0)
        {
            return result;
        }

        var entityIds = itemIds.Select(id => id.ToString()).Distinct().ToList();
        var events = new List<ScheduleEventRow>();
        foreach (var chunk in entityIds.Chunk(ChunkSize))
        {
            var ids = chunk.ToList();
            events.AddRange(await _db.TelemetryEvents
                .AsNoTracking()
                .Where(e => e.EventType == ContentTelemetry.ContentScheduled
                    && e.Target != null
                    && e.Target.EntityType == ContentTelemetry.EntityType
                    && ids.Contains(e.Target.EntityId!))
                .Select(e => new ScheduleEventRow(
                    e.Target!.EntityId!,
                    e.Origin,
                    e.InjectId,
                    e.Actor.ActingHumanId,
                    e.Payload,
                    e.ScenarioTime,
                    e.WallClockTime,
                    e.EmittedAt))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false));
        }

        // The latest schedule is the current one (an unschedule or a refusal ends it, and the next schedule writes anew).
        // "Latest" is the server's emission instant; two schedule calls on one item within one clock tick have no defined
        // order (the event carries no sequence), which a reschedule (unschedule, then schedule) never produces in practice.
        foreach (var group in events.GroupBy(e => e.EntityId, StringComparer.Ordinal))
        {
            var scheduledBy = group.OrderByDescending(e => e.EmittedAt).FirstOrDefault(e => IsScheduleAction(e.Payload));
            if (scheduledBy is null
                || string.IsNullOrWhiteSpace(scheduledBy.ActingHumanId)
                || !Guid.TryParse(group.Key, out var itemId))
            {
                continue;
            }

            // The envelope origin is the v0 union (ContentTelemetry.TelemetryOriginOf): null is a controller action.
            var origin = scheduledBy.Origin ?? ChannelVocabulary.OriginController;
            var caller = new ContentCaller
            {
                Origin = origin,
                ActingHumanId = scheduledBy.ActingHumanId,
                InjectId = origin == ChannelVocabulary.OriginInject && Guid.TryParse(scheduledBy.InjectId, out var injectId)
                    ? injectId
                    : null,
            };
            result[itemId] = new ScheduledBy(caller, Floor(scheduledBy.ScenarioTime, scheduledBy.WallClockTime));
        }

        var missing = itemIds.Where(id => !result.ContainsKey(id)).Distinct().ToList();
        if (missing.Count == 0)
        {
            return result;
        }

        var items = new List<ItemAttributionRow>();
        foreach (var chunk in missing.Chunk(ChunkSize))
        {
            var ids = chunk.ToList();
            items.AddRange(await _db.ContentItems
                .AsNoTracking()
                .Where(candidate => ids.Contains(candidate.Id))
                .Select(candidate => new ItemAttributionRow(
                    candidate.Id,
                    candidate.Origin,
                    candidate.ActingHumanId,
                    candidate.CreatedScenarioTime,
                    candidate.CreatedWallClock))
                .ToListAsync(cancellationToken)
                .ConfigureAwait(false));
        }

        foreach (var item in items)
        {
            var fallbackOrigin = item.Origin is ChannelVocabulary.OriginEngine or ChannelVocabulary.OriginInject
                ? ChannelVocabulary.OriginController
                : item.Origin;
            result[item.Id] = new ScheduledBy(
                new ContentCaller { Origin = fallbackOrigin, ActingHumanId = item.ActingHumanId },
                Floor(item.CreatedScenarioTime, item.CreatedWallClock));
        }

        return result;
    }

    /// <summary>
    /// A scenario stamp equal to its wall-clock stamp is the funnel's wall-clock fallback: no known floor. (A genuine
    /// scenario instant that happens to equal the wall clock to the tick also loses its floor; that only means a past
    /// schedule may be stamped at its due time, never a future one, so the rule is kept deliberately simple.)
    /// </summary>
    private static DateTimeOffset? Floor(DateTimeOffset scenarioTime, DateTimeOffset wallClock) =>
        scenarioTime == wallClock ? null : scenarioTime;

    private sealed record ScheduleEventRow(
        string EntityId,
        string? Origin,
        string? InjectId,
        string? ActingHumanId,
        string? Payload,
        DateTimeOffset ScenarioTime,
        DateTimeOffset WallClockTime,
        DateTimeOffset EmittedAt);

    private sealed record ItemAttributionRow(
        Guid Id, string Origin, string ActingHumanId, DateTimeOffset CreatedScenarioTime, DateTimeOffset CreatedWallClock);

    private static bool IsScheduleAction(string? payload)
    {
        if (string.IsNullOrEmpty(payload))
        {
            return false;
        }

        try
        {
            using var document = JsonDocument.Parse(payload);
            return document.RootElement.ValueKind == JsonValueKind.Object
                && document.RootElement.TryGetProperty("action", out var action)
                && action.ValueKind == JsonValueKind.String
                && action.GetString() == ContentTransitions.Schedule;
        }
        catch (JsonException)
        {
            return false;
        }
    }
}

/// <summary>Who scheduled an item and the scenario time they did it at.</summary>
/// <param name="Caller">The caller the scheduled publish acts as.</param>
/// <param name="ScheduledAt">The scenario time of the schedule call (the publish stamp's floor), or null if unknown.</param>
public sealed record ScheduledBy(ContentCaller Caller, DateTimeOffset? ScheduledAt);
