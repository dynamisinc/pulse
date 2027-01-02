namespace Pulse.WebApi.Features.Press.Authoring;

using System.Globalization;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Press.Contracts;

/// <content>
/// The author's "your scheduled release was not published" notice (<see cref="ReleaseAuthorDto.ScheduleRefused"/>).
/// </content>
/// <remarks>
/// <para>
/// <b>What it reads.</b> When the funnel refuses a due scheduled publish, <c>RecordScheduleFailureAsync</c> returns the item
/// to draft, clears its schedule and stores a STAFF-ONLY <c>LastError</c> of the form
/// <c>"Scheduled publish for {due, UTC, yyyy-MM-ddTHH:mm:ssZ} was refused: {reason}"</c>. Only the due time is read back
/// out of it (<see cref="ReleaseScheduleRefusal.TryReadDue"/>, pinned on both sides by tests); the reason never leaves here.
/// The failure telemetry event's scenario time is the tick that noticed the refusal, not the due time (it can be later
/// after a forward jump), so it is not used for the time shown.
/// </para>
/// <para>
/// <b>When it stops showing (staleness).</b> Shown only while the release reads as <c>draft</c>, and:
/// <list type="bullet">
/// <item>a new schedule clears <c>LastError</c> (the funnel's schedule path), and so does any publish; an unschedule only
/// follows a schedule, so it never meets a refusal's <c>LastError</c>;</item>
/// <item>a submission for approval made AFTER the refusal (the author's next attempt when the org needs approval) makes it
/// stale too: the release's latest approval-trail row is compared with the latest <c>content_schedule_failed</c> event for
/// the item, by server wall clock (ordering only, never shown). A trail row from before the refusal (the approval that
/// let it be scheduled) leaves it showing. While the request is open the release reads <c>pending_approval</c>, and once it
/// is returned the return banner speaks instead.</item>
/// </list>
/// Plain edits keep it: the notice tells the author to check the draft and send it again.
/// Both reads go through the scoped context's central exercise filter, and they run only for a draft carrying a refusal; the
/// telemetry read runs only when the release has an approval trail at all.
/// </para>
/// <para>
/// <b>One clock.</b> The comparison assumes a single clock source: the refusal event's <c>EmittedAt</c> and a trail row's
/// <c>WallClock</c> both come from <see cref="TimeProvider.GetUtcNow"/> on the server. On a scaled-out plan, instance clock
/// skew only matters for a refusal and a request within milliseconds of each other, which no human produces.
/// </para>
/// </remarks>
public sealed partial class ReleaseAuthorService
{
    /// <summary>The participant-safe refusal notice for a release, or null (see the remarks on this part).</summary>
    private async Task<ReleaseScheduleRefusedDto?> ScheduleRefusedAsync(
        Guid itemId, string state, string? lastError, CancellationToken cancellationToken)
    {
        if (state != PressVocabulary.StateDraft || !ReleaseScheduleRefusal.TryReadDue(lastError, out var due))
        {
            return null;
        }

        // The trail first: with no approval-trail row there is nothing to order against, so the telemetry read (TelemetryEvents
        // is indexed on ExerciseId only, so it scans the exercise's events) is skipped altogether.
        var lastTrailAt = await _dbContext.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.ContentItemId == itemId)
            .OrderByDescending(e => e.Sequence)
            .Select(e => (DateTimeOffset?)e.WallClock)
            .FirstOrDefaultAsync(cancellationToken);
        if (lastTrailAt is { } trailAt)
        {
            var entityId = itemId.ToString();
            var refusedAt = await _dbContext.TelemetryEvents
                .AsNoTracking()
                .Where(e => e.EventType == ChannelTelemetryEventTypes.ContentScheduleFailed
                    && e.Target != null
                    && e.Target.EntityType == ContentTelemetry.EntityType
                    && e.Target.EntityId == entityId)
                .OrderByDescending(e => e.EmittedAt)
                .Select(e => (DateTimeOffset?)e.EmittedAt)
                .FirstOrDefaultAsync(cancellationToken);

            // An approval-trail row after the refusal is the author's next attempt; with no refusal event to compare
            // against (telemetry pruned), any trail row fails closed.
            if (refusedAt is not { } failedAt || trailAt > failedAt)
            {
                return null;
            }
        }

        return new ReleaseScheduleRefusedDto { DueScenarioTime = ContentProjector.Iso(due) };
    }
}

/// <summary>
/// Reads the due time back out of the funnel's scheduled-publish refusal message (<c>ContentItem.LastError</c>), and
/// nothing else. The format is the funnel's (<c>ContentPublishService.RecordScheduleFailureAsync</c>); tests pin it from
/// both sides, so a change there fails here instead of silently hiding the notice.
/// </summary>
public static partial class ReleaseScheduleRefusal
{
    /// <summary>The fixed start of the funnel's message, before the due time.</summary>
    public const string Prefix = "Scheduled publish for ";

    /// <summary>The fixed text between the due time and the (staff-only) reason.</summary>
    public const string Infix = " was refused: ";

    /// <summary>The due time's format in the message (UTC, whole seconds).</summary>
    public const string DueFormat = "yyyy-MM-dd'T'HH:mm:ss'Z'";

    /// <summary>The due time of a refusal message, or false when <paramref name="lastError"/> is not one.</summary>
    /// <param name="lastError">The item's staff-only <c>LastError</c>.</param>
    /// <param name="due">The scenario time the item was scheduled for (UTC).</param>
    /// <returns>Whether the message is a scheduled-publish refusal with a readable due time.</returns>
    public static bool TryReadDue(string? lastError, out DateTimeOffset due)
    {
        due = default;
        if (string.IsNullOrEmpty(lastError) || RefusalMessage().Match(lastError) is not { Success: true } match)
        {
            return false;
        }

        return DateTimeOffset.TryParseExact(
            match.Groups["due"].Value,
            DueFormat,
            CultureInfo.InvariantCulture,
            DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal,
            out due);
    }

    [GeneratedRegex(@"\AScheduled publish for (?<due>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z) was refused: ", RegexOptions.CultureInvariant, matchTimeoutMilliseconds: 250)]
    private static partial Regex RefusalMessage();
}
