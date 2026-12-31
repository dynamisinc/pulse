namespace Pulse.WebApi.Telemetry;

using System.Collections.Frozen;
using System.Text.RegularExpressions;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.DirectMessages;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Social.Moderation;

/// <summary>
/// The telemetry <c>eventType</c> values only the SERVER may write: the ones a server slice or the shared
/// content-publish funnel emits in-process, which evaluator read models and AAR treat as the record of what
/// happened. <c>POST /api/telemetry</c> refuses every one of them (<see cref="TelemetryEnvelopeAuthority"/>), so
/// a row of one of these types can only have come from the server (press-room story 12, #748, Gate 1 W-1).
/// </summary>
/// <remarks>
/// <para>
/// <b>Why a refusal list rather than an allowlist.</b> The client vocabulary is deliberately open
/// (<see cref="ChannelTelemetryEventTypes"/>: "eventType stays an open string, so the sink still accepts an
/// unregistered type"), and closing it would drop client telemetry whenever a client story lands before its
/// server registration. The server-owned names are a short, closed, known set, so listing them closes the forgery
/// path without touching that rule.
/// </para>
/// <para>
/// <b>What is in it.</b> Every type <see cref="ChannelTelemetryEventTypes"/> marks <c>Server</c>, plus the two
/// funnel types declared on <see cref="ContentTelemetry"/> (<c>content_scheduled</c>, and <c>press_release</c>,
/// the Phase-1 name a participant release publishes instead of <c>content_published</c>), plus the press-owned
/// <c>press_crosspost_outcome</c> (<see cref="PressTelemetry.CrossPostOutcomeEventType"/>). That covers every PC-5 press
/// type. No browser code emits any of them: in <c>src/frontend</c> they appear only in the registered
/// vocabulary lists (<c>KNOWN_TELEMETRY_EVENT_TYPES</c>, the wire-contract JSON, and the press and portal contract
/// shape tables, which mark each one <c>emitter: 'server'</c> or <c>'funnel'</c>). Social moderation adds one:
/// <c>post_taken_down</c> (<see cref="PostTakedownService.TakenDownEventType"/>, evaluation-timeline story 07), which
/// the evaluator timeline reads to name who took a post down; no browser code emits it either. Direct messages add
/// <c>dm</c> (<see cref="DmTelemetry.EventType"/>, direct-messages story 01), which only <c>DmMessageWriter</c> emits.
/// </para>
/// <para>
/// <b>Matching is case-insensitive and ignores surrounding whitespace.</b> The database collation is
/// <c>SQL_Latin1_General_CP1_CI_AS</c> and SQL Server ignores trailing spaces in <c>=</c>, so a stored
/// <c>"PRESS_RELEASE "</c> would match a read model's <c>EventType == "press_release"</c> filter. An exact ordinal
/// check would leave exactly that gap open.
/// </para>
/// </remarks>
public static partial class ServerOwnedTelemetryEventTypes
{
    /// <summary>
    /// The strict ASCII grammar every <c>eventType</c> must match at HTTP ingress: letters, digits, <c>_</c>, <c>.</c> and
    /// <c>-</c>, nothing else (<c>^[A-Za-z0-9_.\-]+\z</c>).
    /// </summary>
    public const string EventTypePattern = @"^[A-Za-z0-9_.\-]+\z";

    /// <summary>The server-owned types, for listing and tests. Membership checks go through <see cref="Contains"/>.</summary>
    public static FrozenSet<string> All { get; } = new[]
    {
        // The shared content-publish funnel (F04).
        ChannelTelemetryEventTypes.ContentPublished,
        ChannelTelemetryEventTypes.ContentRevised,
        ChannelTelemetryEventTypes.ContentRetracted,
        ChannelTelemetryEventTypes.ContentScheduleFailed,
        ContentTelemetry.ContentScheduled,
        ContentTelemetry.PressRelease,

        // Other channel-foundation server emitters.
        ChannelTelemetryEventTypes.ContentShare,
        ChannelTelemetryEventTypes.AlertIssued,
        ChannelTelemetryEventTypes.AlertCleared,
        ChannelTelemetryEventTypes.OutletAction,

        // E5 press (PC-5).
        ChannelTelemetryEventTypes.PressDraftCreated,
        ChannelTelemetryEventTypes.PressEmbargoSet,
        ChannelTelemetryEventTypes.PressEmbargoCancelled,
        ChannelTelemetryEventTypes.PressApprovalRequested,
        ChannelTelemetryEventTypes.PressApprovalApproved,
        ChannelTelemetryEventTypes.PressApprovalReturned,
        PressTelemetry.CrossPostOutcomeEventType,

        // E6 weather and E3 portal.
        ChannelTelemetryEventTypes.WeatherZoneChanged,
        ChannelTelemetryEventTypes.PortalConfigChanged,
        ChannelTelemetryEventTypes.DisplayCommand,
        ChannelTelemetryEventTypes.DisplaySessionStarted,

        // F2.7 direct messages (story 01): only DmMessageWriter emits a dm event.
        DmTelemetry.EventType,

        // Social moderation: the takedown record the evaluator timeline names the human from (evaluation-timeline 07).
        PostTakedownService.TakenDownEventType,

        // The exercise's own state history (COR-032): only ExerciseLifecycleService emits it.
        ExerciseLifecycleService.TransitionedEventType,

        // An exercise put back to Build without its run (#580): only the org tier's reset emits it.
        ExerciseRunStart.ResetEventType,
    }.ToFrozenSet(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Whether <paramref name="eventType"/> fits <see cref="EventTypePattern"/>. The set check below is not enough on its own:
    /// the <c>SQL_Latin1_General_CP1_CI_AS</c> collation compares as equal strings that no .NET comparison treats as equal
    /// (full-width letters, a trailing NUL, ignorable code points such as U+2D00 or a zero-width space), so a lookalike would
    /// pass an in-memory check and still match a read model's <c>EventType == "press_release"</c> filter. Every type any
    /// client, the e2e suite or the load test emits fits the grammar.
    /// </summary>
    /// <param name="eventType">The envelope's <c>eventType</c>, as the client sent it.</param>
    /// <returns><c>true</c> when it is plain ASCII of the allowed characters.</returns>
    public static bool IsWellFormed(string eventType) => EventTypeGrammar().IsMatch(eventType);

    /// <summary>
    /// Whether <paramref name="eventType"/> names a server-owned type, compared case-insensitively after trimming
    /// surrounding whitespace (see the class remarks for why).
    /// </summary>
    /// <param name="eventType">The envelope's <c>eventType</c>, as the client sent it. <c>null</c> is never server-owned.</param>
    /// <returns><c>true</c> when an HTTP client must not write this type.</returns>
    public static bool Contains(string? eventType) =>
        eventType is not null && All.Contains(eventType.Trim());

    [GeneratedRegex(EventTypePattern, RegexOptions.CultureInvariant)]
    private static partial Regex EventTypeGrammar();
}
