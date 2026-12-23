namespace Pulse.WebApi.Features.Press.Approval;

using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Content.Publish;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// The one clock read of an approval action (COR-053): the native scenario clock, then the stored scenario instant, then the
/// wall clock, exactly as stories 04 and 05 read it. Scoped.
/// </summary>
/// <remarks>Not sealed, and <see cref="NowAsync"/> is virtual, only so a test can interleave a competing write at this read.</remarks>
public class PressApprovalClock
{
    private const string FallbackTimeZone = "UTC";

    private readonly IExerciseClock _clock;
    private readonly ExerciseFactsReader _facts;
    private readonly TimeProvider _time;

    /// <summary>Creates the clock read.</summary>
    /// <param name="clock">The native scenario clock.</param>
    /// <param name="facts">The exercise's time zone and stored scenario instant.</param>
    /// <param name="time">The server wall clock.</param>
    public PressApprovalClock(IExerciseClock clock, ExerciseFactsReader facts, TimeProvider time)
    {
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(facts);
        ArgumentNullException.ThrowIfNull(time);
        _clock = clock;
        _facts = facts;
        _time = time;
    }

    /// <summary>Reads the clock once for <paramref name="exerciseId"/>.</summary>
    /// <param name="exerciseId">The resolved exercise.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Wall clock, scenario time and time zone.</returns>
    public virtual async Task<ContentEventTime> NowAsync(Guid exerciseId, CancellationToken cancellationToken = default)
    {
        var facts = await _facts.GetAsync(exerciseId, cancellationToken);
        var now = _time.GetUtcNow();
        var scenario = _clock.CurrentScenarioTime(exerciseId) ?? facts?.StoredScenarioTime ?? now;
        var timeZone = facts?.TimeZone is { } zone && !string.IsNullOrWhiteSpace(zone) ? zone : FallbackTimeZone;
        return new ContentEventTime(now, scenario, timeZone);
    }
}

/// <summary>Display names of participant humans (Q-E5-4): never an id on a participant DTO.</summary>
internal static class PressHumanNames
{
    /// <summary>
    /// The display name of each human id among the exercise's participant accounts (the session rule: <c>ActingHumanId</c>,
    /// or the account id when the account carries none). Unknown humans (staff, deleted) are absent.
    /// </summary>
    public static async Task<IReadOnlyDictionary<string, string>> ResolveAsync(
        PulseDbContext db, IEnumerable<string?> humanIds, CancellationToken cancellationToken)
    {
        var ids = humanIds.Where(id => !string.IsNullOrWhiteSpace(id)).Select(id => id!).Distinct(StringComparer.Ordinal).ToList();
        if (ids.Count == 0)
        {
            return new Dictionary<string, string>(StringComparer.Ordinal);
        }

        var accountIds = ids.Select(id => Guid.TryParse(id, out var parsed) ? parsed : Guid.Empty).Where(id => id != Guid.Empty).ToList();
        var rows = await db.Accounts
            .AsNoTracking()
            .Where(a => (a.ActingHumanId != null && ids.Contains(a.ActingHumanId))
                || ((a.ActingHumanId == null || a.ActingHumanId == string.Empty) && accountIds.Contains(a.Id)))
            .Select(a => new { a.Id, a.ActingHumanId, a.DisplayName })
            .ToListAsync(cancellationToken);

        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var row in rows)
        {
            var humanId = string.IsNullOrEmpty(row.ActingHumanId) ? row.Id.ToString() : row.ActingHumanId;
            if (!string.IsNullOrWhiteSpace(row.DisplayName))
            {
                names.TryAdd(humanId, row.DisplayName);
            }
        }

        return names;
    }
}

/// <summary>
/// The release content as the approval sees it: the <c>ContentItemRevision</c> snapshot shape (headline, dek, body, media,
/// payload) and its SHA-256. An approval holds only while the release's fingerprint equals the approved one (and the intent
/// matches, <see cref="ReleaseIntentTerms"/>), so an edit after an approval (by anyone) always needs a new one; a publish or
/// schedule never changes the fingerprint.
/// </summary>
internal static class ReleaseContentSnapshot
{
    private static readonly JsonSerializerOptions SnapshotOptions = new(JsonSerializerDefaults.Web);

    /// <summary>The snapshot JSON of <paramref name="item"/> (its media read from the scoped context).</summary>
    public static async Task<string> BuildAsync(PulseDbContext db, ContentItem item, CancellationToken cancellationToken)
    {
        var media = await db.ContentItemMedia
            .AsNoTracking()
            .Where(row => row.ContentItemId == item.Id)
            .OrderBy(row => row.SortOrder)
            .Select(row => new { mediaId = row.MediaAssetId, role = row.Role, alt = row.Alt })
            .ToListAsync(cancellationToken);

        JsonNode? payload;
        try
        {
            payload = JsonNode.Parse(item.PayloadJson);
        }
        catch (JsonException)
        {
            payload = null;
        }

        return JsonSerializer.Serialize(
            new { headline = item.Headline, dek = item.Dek, bodyHtml = item.BodyHtml, media, payload },
            SnapshotOptions);
    }

    /// <summary>The lowercase hex SHA-256 of a snapshot.</summary>
    public static string Fingerprint(string snapshotJson) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(snapshotJson)));

    /// <summary>The fingerprint of <paramref name="item"/> as it is now.</summary>
    public static async Task<string> FingerprintAsync(PulseDbContext db, ContentItem item, CancellationToken cancellationToken) =>
        Fingerprint(await BuildAsync(db, item, cancellationToken));
}

/// <summary>The approver routing (stored on a request as <c>RoutingJson</c>, and resolved from the settings).</summary>
/// <param name="Role">A participant-world enrollment role, or null.</param>
/// <param name="PersonaId">A persona, or null.</param>
/// <param name="AllowSelfApproval">Whether a sole-approver author may approve their own release.</param>
internal sealed record PressApprovalRouting(
    [property: JsonPropertyName("role")] string? Role,
    [property: JsonPropertyName("personaId")] Guid? PersonaId,
    [property: JsonPropertyName("allowSelfApproval")] bool AllowSelfApproval)
{
    /// <summary>The route as the wire shows it.</summary>
    public PressApproverRouteDto ToDto() => new() { Role = Role, PersonaId = PersonaId?.ToString() };
}

/// <summary>What the author confirmed (stored on a request as <c>IntentJson</c>).</summary>
/// <param name="Action"><c>publish</c> or <c>schedule</c>.</param>
/// <param name="ScenarioTime">The embargo time for a schedule.</param>
/// <param name="CrossPost">Whether a cross-post was asked for.</param>
/// <param name="CrossPostText">The cross-post text, or null.</param>
/// <param name="RevisionHighWater">
/// On an APPROVED row only (re-review W-1): the release's highest <c>ContentItemRevision.Number</c> when it was approved, the
/// boundary of "own" for the next request's self-approval check. Null (and not written) on a request.
/// </param>
internal sealed record StoredIntent(
    [property: JsonPropertyName("action")] string Action,
    [property: JsonPropertyName("scenarioTime")] string? ScenarioTime,
    [property: JsonPropertyName("crossPost")] bool CrossPost,
    [property: JsonPropertyName("crossPostText")] string? CrossPostText,
    [property: JsonPropertyName("revisionHighWater"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? RevisionHighWater = null);

/// <summary>
/// What an approval covers besides the content (cold review CR-2): the action, the embargo instant of a schedule, whether a
/// cross-post goes out, and its EFFECTIVE text (the stored text, or the headline the poster would use). A publish or schedule
/// that rides an approval must match these exactly; otherwise it needs a new approval.
/// </summary>
/// <param name="Action"><c>publish</c> or <c>schedule</c>.</param>
/// <param name="Embargo">The embargo instant of a schedule, else null.</param>
/// <param name="CrossPost">Whether a cross-post goes out.</param>
/// <param name="CrossPostText">The text that would be posted (null when no cross-post).</param>
internal sealed record ReleaseIntentTerms(string Action, DateTimeOffset? Embargo, bool CrossPost, string? CrossPostText)
{
    /// <summary>The terms of a stored intent; null when it is missing, names an unknown action, or a schedule time does not parse.</summary>
    public static ReleaseIntentTerms? FromStored(StoredIntent? intent, string headline)
    {
        if (intent is null || !TryAction(intent.Action, intent.ScenarioTime, out var embargo))
        {
            return null;
        }

        return new(intent.Action, embargo, intent.CrossPost, intent.CrossPost ? EffectiveText(intent.CrossPostText, headline) : null);
    }

    /// <summary>The terms an author's publish or schedule asks for; null when its schedule time does not parse.</summary>
    public static ReleaseIntentTerms? FromRequest(ReleaseApprovalIntent intent, string headline)
    {
        ArgumentNullException.ThrowIfNull(intent);
        if (!TryAction(intent.Action, intent.ScenarioTime, out var embargo))
        {
            return null;
        }

        return new(intent.Action, embargo, intent.CrossPost, intent.CrossPost ? EffectiveText(intent.CrossPostText, headline) : null);
    }

    /// <summary>The terms a SCHEDULED release will publish with (the F05 runner): its time and its persisted options.</summary>
    public static ReleaseIntentTerms? FromScheduled(ContentItem item)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (item.ScheduledScenarioTime is not { } at)
        {
            return null;
        }

        var post = PublishOptionsResolver.Deserialize(item.PublishOptionsJson)?.PairedPost;
        return new(ReleaseApprovalIntent.ActionSchedule, at, post is not null, post is null ? null : post.Text ?? item.Headline);
    }

    /// <summary>The text a cross-post would carry: the requested text, or what the poster uses for none (D4-004).</summary>
    public static string EffectiveText(string? text, string headline) =>
        Publishing.ReleasePublishService.CrossPostText(text, headline) ?? headline;

    /// <summary>
    /// Whether an approval of <paramref name="approved"/> covers <paramref name="requested"/>: the same cross-post decision and
    /// text, and the same action and embargo instant. A schedule whose embargo has already passed at <paramref name="now"/> is
    /// also covered by a publish now (approve applies such an intent as a publish, <c>embargoLapsed</c>).
    /// </summary>
    public static bool Covers(ReleaseIntentTerms? approved, ReleaseIntentTerms? requested, DateTimeOffset now)
    {
        if (approved is null || requested is null
            || approved.CrossPost != requested.CrossPost
            || !string.Equals(approved.CrossPostText, requested.CrossPostText, StringComparison.Ordinal))
        {
            return false;
        }

        if (string.Equals(approved.Action, requested.Action, StringComparison.Ordinal) && approved.Embargo == requested.Embargo)
        {
            return true;
        }

        return approved is { Action: ReleaseApprovalIntent.ActionSchedule, Embargo: { } until }
            && until <= now
            && requested.Action == ReleaseApprovalIntent.ActionPublish;
    }

    private static bool TryAction(string? action, string? scenarioTime, out DateTimeOffset? embargo)
    {
        embargo = null;
        switch (action)
        {
            case ReleaseApprovalIntent.ActionPublish:
                return true;
            case ReleaseApprovalIntent.ActionSchedule
                when !string.IsNullOrWhiteSpace(scenarioTime)
                    && DateTimeOffset.TryParse(scenarioTime, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out var at):
                embargo = at;
                return true;
            default:
                return false;
        }
    }
}

/// <summary>One per-org override (stored in <c>PressApprovalSettings.OrgOverridesJson</c>).</summary>
/// <param name="OrgPersonaId">The organization persona.</param>
/// <param name="Required">true / false, or null to follow the exercise switch.</param>
/// <param name="ApproverRole">The override approver role, or null.</param>
/// <param name="ApproverPersonaId">The override approver persona, or null.</param>
internal sealed record StoredOrgOverride(
    [property: JsonPropertyName("orgPersonaId")] Guid OrgPersonaId,
    [property: JsonPropertyName("required")] bool? Required,
    [property: JsonPropertyName("approverRole")] string? ApproverRole,
    [property: JsonPropertyName("approverPersonaId")] Guid? ApproverPersonaId);

/// <summary>The approval service's JSON and time helpers.</summary>
internal static class PressApprovalJson
{
    private static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web);

    /// <summary>Serializes a stored shape.</summary>
    public static string Write<T>(T value) => JsonSerializer.Serialize(value, Options);

    /// <summary>Reads a stored shape; null when absent or unreadable (fail closed: the caller treats it as missing).</summary>
    public static T? Read<T>(string? json)
        where T : class
    {
        if (string.IsNullOrWhiteSpace(json))
        {
            return null;
        }

        try
        {
            return JsonSerializer.Deserialize<T>(json, Options);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    /// <summary>An instant as the wire carries it (round-trip, COR-053).</summary>
    public static string Iso(DateTimeOffset value) => value.ToString("o", CultureInfo.InvariantCulture);

    /// <summary>Whether a save failed on a unique index (SQL Server 2601 duplicate key, 2627 unique constraint).</summary>
    public static bool IsUniqueViolation(DbUpdateException exception) =>
        exception.InnerException is SqlException { Number: 2601 or 2627 };
}
