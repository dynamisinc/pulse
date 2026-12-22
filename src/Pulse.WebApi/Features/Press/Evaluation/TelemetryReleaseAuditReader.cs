namespace Pulse.WebApi.Features.Press.Evaluation;

using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// The default <see cref="IReleaseAuditReader"/> (press-room story 12, #748), built from what exists before story 06: the
/// telemetry store. It returns each release's <c>press_embargo_set</c> / <c>press_embargo_cancelled</c> events (story 05
/// emits them in the same unit of work as the state change) and NO approval events; <see cref="ApprovalsAvailable"/> is
/// false so the read model labels approvals unavailable. Story 06's <c>PressReleaseEvent</c>-backed reader replaces it.
/// </summary>
/// <remarks>
/// Every read goes through the request's <see cref="PulseDbContext"/>, so the central exercise filter confines it to the
/// resolved scope (XC-001). It reads only rows on channel <c>press</c> whose type is a declared PC-5 embargo type. Those types
/// are server-owned: <c>POST /api/telemetry</c> refuses them from every client (<c>ServerOwnedTelemetryEventTypes</c>), so a
/// matching row was written in-process by the press slice. The channel and type filter selects the rows; the HTTP refusal is
/// what makes them trustworthy. Payloads are parsed defensively: an unreadable value is null, never an error.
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
    public bool ApprovalsAvailable => false;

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
        var types = PressActionEvents.EmbargoEventTypes.ToList();
        var rows = await _dbContext.TelemetryEvents
            .AsNoTracking()
            .Where(e => e.Channel == PressTelemetry.Channel && types.Contains(e.EventType) && ids.Contains(e.Target!.EntityId!))
            .Select(e => new
            {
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
                group => new ReleaseAuditTrail(
                    group
                        .OrderBy(row => row.WallClockTime)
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
                        .ToList(),
                    []));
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
