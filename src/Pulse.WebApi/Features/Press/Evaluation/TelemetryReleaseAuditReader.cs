namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// The <see cref="IReleaseAuditReader"/> (press-room story 12, #748): reads the release audit trail from the telemetry store.
/// It returns each release's <c>press_embargo_set</c> / <c>press_embargo_cancelled</c> events (story 05 emits them in the same
/// unit of work as the state change) and its <c>press_approval_requested</c> / <c>press_approval_approved</c> /
/// <c>press_approval_returned</c> events (story 06 emits them the same way, from <c>ReleaseApprovalGate</c> and
/// <c>PressApprovalService</c>); <see cref="ApprovalsAvailable"/> is true.
/// </summary>
/// <remarks>
/// <para>
/// Every read goes through the request's <see cref="PulseDbContext"/>, so the central exercise filter confines it to the
/// resolved scope (XC-001). It reads only rows on channel <c>press</c> whose type is a declared PC-5 embargo or approval type.
/// Those types are server-owned: <c>POST /api/telemetry</c> refuses them from every client
/// (<c>ServerOwnedTelemetryEventTypes</c>), so a matching row was written in-process by the press slice. The channel and type
/// filter selects the rows; the HTTP refusal is what makes them trustworthy. Payloads are parsed defensively: an unreadable
/// value is null, never an error, and an approval row with no readable <c>approvalId</c> is skipped.
/// </para>
/// <para>
/// <b>Known limit.</b> Only the three approval events are read. Three paths close a pending approval without one: a staff
/// bypass (<c>ReleaseApprovalBypassObserver</c>), a settings save that closes it, and the gate's <c>CloseLapsedAsync</c> (an
/// open request of an org that no longer requires approval). None writes a <c>press_approval_*</c> event, so such a request
/// still reads as pending here (story 12 follow-up). Entries are oldest first: wall clock, then scenario time, then a request
/// before a decision, then the event id, so equal instants read the same way every time.
/// </para>
/// </remarks>
public sealed class TelemetryReleaseAuditReader : IReleaseAuditReader
{
    private readonly PulseDbContext _dbContext;

    /// <summary>Creates the reader.</summary>
    /// <param name="dbContext">The exercise-scoped unit of work.</param>
    public TelemetryReleaseAuditReader(PulseDbContext dbContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        _dbContext = dbContext;
    }

    /// <inheritdoc />
    public bool ApprovalsAvailable => true;

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, ReleaseAuditTrail>> ReadAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(releaseIds);
        if (releaseIds.Count == 0)
        {
            return new Dictionary<Guid, ReleaseAuditTrail>();
        }

        var ids = releaseIds.Select(id => id.ToString()).ToList();
        var types = PressActionEvents.EmbargoEventTypes.Concat(PressActionEvents.ApprovalEventTypes).ToList();
        var rows = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Channel == PressTelemetry.Channel && types.Contains(e.EventType) && ids.Contains(e.Target!.EntityId!))
            .Select(e => new
            {
                e.EventId,
                e.EventType,
                EntityId = e.Target!.EntityId,
                e.ScenarioTime,
                e.WallClockTime,
                e.Actor.ActingHumanId,
                e.Payload,
            })
            .ToListAsync(cancellationToken);

        return rows
            .Where(row => Guid.TryParse(row.EntityId, out _))
            .GroupBy(row => Guid.Parse(row.EntityId!))
            .ToDictionary(
                group => group.Key,
                group =>
                {
                    // At an equal instant a request reads before a decision (a decision never precedes the request it
                    // decides; a frozen or coarse clock can stamp both alike). Then the event id (the primary key): EmittedAt
                    // is the same clock read as WallClockTime, so it cannot split a tie; the id makes equal-instant rows read
                    // the same way every time.
                    var ordered = group
                        .OrderBy(row => row.WallClockTime)
                        .ThenBy(row => row.ScenarioTime)
                        .ThenBy(row => IsApprovalDecision(row.EventType) ? 1 : 0)
                        .ThenBy(row => row.EventId, StringComparer.Ordinal)
                        .ToList();
                    var embargo = ordered
                        .Where(row => PressActionEvents.EmbargoEventTypes.Contains(row.EventType, StringComparer.Ordinal))
                        .Select(row =>
                        {
                            var payload = TryParse(row.Payload);
                            return new ReleaseEmbargoEntry(
                                row.EventType == ChannelTelemetryEventTypes.PressEmbargoSet
                                    ? ReleaseAuditKinds.EmbargoSet
                                    : ReleaseAuditKinds.EmbargoCancelled,
                                ReadInstant(payload, "scheduledScenarioTime"),
                                row.ScenarioTime,
                                row.WallClockTime,
                                row.ActingHumanId,
                                ReadInt(payload, "approversNotified"));
                        })
                        .ToList();
                    var approvals = ordered
                        .Where(row => PressActionEvents.ApprovalEventTypes.Contains(row.EventType, StringComparer.Ordinal))
                        .Select(row => ApprovalEntry(row.EventType, TryParse(row.Payload), row.ScenarioTime, row.WallClockTime, row.ActingHumanId))
                        .OfType<ReleaseApprovalEntry>()
                        .ToList();
                    return new ReleaseAuditTrail(embargo, approvals);
                });
    }

    /// <summary>
    /// One approval row as an entry: the approval id, latency, approver and note length from the payload (PC-5's approval
    /// shape: <c>approvalId</c>, <c>latencySec</c>, <c>approverHumanId</c>, <c>noteLength</c>); the acting human and both clocks
    /// from the envelope. Null when the payload has no readable approval id.
    /// </summary>
    private static ReleaseApprovalEntry? ApprovalEntry(
        string eventType, JsonObject? payload, DateTimeOffset scenarioTime, DateTimeOffset wallClock, string? actingHumanId)
    {
        if (!Guid.TryParse(ReadString(payload, "approvalId"), out var approvalId))
        {
            return null;
        }

        var kind = eventType switch
        {
            ChannelTelemetryEventTypes.PressApprovalRequested => ReleaseAuditKinds.ApprovalRequested,
            ChannelTelemetryEventTypes.PressApprovalApproved => ReleaseAuditKinds.ApprovalApproved,
            _ => ReleaseAuditKinds.ApprovalReturned,
        };
        return new ReleaseApprovalEntry(
            kind,
            approvalId,
            scenarioTime,
            wallClock,
            actingHumanId,
            ReadString(payload, "approverHumanId"),
            ReadDouble(payload, "latencySec"),
            ReadInt(payload, "noteLength"));
    }

    /// <summary>Parses a stored payload, or null when it is not a JSON object.</summary>
    /// <param name="payload">The stored payload.</param>
    /// <returns>The object, or null.</returns>
    internal static JsonObject? TryParse(string? payload)
    {
        if (string.IsNullOrWhiteSpace(payload))
        {
            return null;
        }

        try
        {
            return JsonNode.Parse(payload) as JsonObject;
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>Reads an ISO-8601 instant, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The instant, or null.</returns>
    internal static DateTimeOffset? ReadInstant(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() == JsonValueKind.String
            && DateTimeOffset.TryParse(value.GetValue<string>(), CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var instant)
            ? instant
            : null;

    /// <summary>Reads an integer, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The integer, or null.</returns>
    internal static int? ReadInt(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() == JsonValueKind.Number && value.TryGetValue<int>(out var number)
            ? number
            : null;

    /// <summary>Whether <paramref name="eventType"/> decides an approval (approved or returned), as opposed to requesting one.</summary>
    private static bool IsApprovalDecision(string eventType) =>
        eventType is ChannelTelemetryEventTypes.PressApprovalApproved or ChannelTelemetryEventTypes.PressApprovalReturned;

    /// <summary>Reads a number as a double, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The number, or null.</returns>
    internal static double? ReadDouble(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() == JsonValueKind.Number && value.TryGetValue<double>(out var number)
            ? number
            : null;

    /// <summary>Reads a long, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The long, or null.</returns>
    internal static long? ReadLong(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() == JsonValueKind.Number && value.TryGetValue<long>(out var number)
            ? number
            : null;

    /// <summary>Reads a boolean, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The boolean, or null.</returns>
    internal static bool? ReadBool(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() is JsonValueKind.True or JsonValueKind.False
            ? value.GetValue<bool>()
            : null;

    /// <summary>Reads a string, or null.</summary>
    /// <param name="payload">The payload.</param>
    /// <param name="key">The key.</param>
    /// <returns>The string, or null.</returns>
    internal static string? ReadString(JsonObject? payload, string key) =>
        payload?[key] is JsonValue value && value.GetValueKind() == JsonValueKind.String ? value.GetValue<string>() : null;
}
