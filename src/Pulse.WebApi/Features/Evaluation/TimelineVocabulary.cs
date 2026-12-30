namespace Pulse.WebApi.Features.Evaluation;

using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// The closed wire vocabulary of the evaluation timeline (evaluation-timeline story 05): row kinds, channels and the five
/// normalised origins, plus the mapping from each source table's stored origin and channel strings onto them.
/// </summary>
/// <remarks>
/// Every value the endpoint writes comes from this file, so the frozen contract story 06 builds against lives in one place.
/// An unknown stored origin normalises to <see cref="OriginEngine"/>, which never carries an acting human, so a value this
/// file does not know can never attribute a person (COR-018). An unknown stored channel normalises to
/// <see cref="ChannelSystem"/>.
/// </remarks>
public static class TimelineVocabulary
{
    /// <summary>A top-level social post.</summary>
    public const string KindPost = "post";

    /// <summary>A social reply (a post with a parent).</summary>
    public const string KindReply = "reply";

    /// <summary>A post's soft delete (console takedown, or hidden by a content retraction).</summary>
    public const string KindTakedown = "takedown";

    /// <summary>A content item's (first) publish.</summary>
    public const string KindContentPublished = "content_published";

    /// <summary>A participant-visible content revision (update or correction).</summary>
    public const string KindContentRevised = "content_revised";

    /// <summary>A content item's retraction (status still retracted).</summary>
    public const string KindContentRetracted = "content_retracted";

    /// <summary>An alert raised.</summary>
    public const string KindAlertIssued = "alert_issued";

    /// <summary>An alert cleared.</summary>
    public const string KindAlertCleared = "alert_cleared";

    /// <summary>An uncleared alert whose expiry is at or before the exercise's current scenario time.</summary>
    public const string KindAlertExpired = "alert_expired";

    /// <summary>An inject item's first release.</summary>
    public const string KindInjectFired = "inject_fired";

    /// <summary>An evaluator note (evaluator-tools story 02); listed to evaluators only.</summary>
    public const string KindNote = "note";

    /// <summary>The social channel.</summary>
    public const string ChannelSocial = "social";

    /// <summary>The news channel.</summary>
    public const string ChannelNews = "news";

    /// <summary>The press channel.</summary>
    public const string ChannelPress = "press";

    /// <summary>The weather channel.</summary>
    public const string ChannelWeather = "weather";

    /// <summary>Control rows (inject firings) and anything with a channel this vocabulary does not know.</summary>
    public const string ChannelSystem = "system";

    /// <summary>A participant's own action.</summary>
    public const string OriginParticipant = "participant";

    /// <summary>A controller acting as a persona or outlet (stored <c>controller-as-persona</c> or content <c>controller</c>).</summary>
    public const string OriginPersona = "persona";

    /// <summary>A scripted inject.</summary>
    public const string OriginInject = "inject";

    /// <summary>The engine (and any stored origin this vocabulary does not know).</summary>
    public const string OriginEngine = "engine";

    /// <summary>White noise (hidden unless <c>includeNoise=true</c>).</summary>
    public const string OriginNoise = "noise";

    /// <summary>
    /// The output-only origin of a <c>note</c> row (evaluator-tools story 02). Deliberately NOT in <see cref="Origins"/>:
    /// an <c>origin</c> filter never selects notes, and selecting any origin hides them (open question 8).
    /// </summary>
    public const string OriginEvaluator = "evaluator";

    /// <summary>The stored post origin of a controller acting as a persona.</summary>
    public const string StoredControllerAsPersona = "controller-as-persona";

    /// <summary>Every row kind, for cursor validation.</summary>
    public static IReadOnlySet<string> Kinds { get; } = new HashSet<string>(StringComparer.Ordinal)
    {
        KindPost, KindReply, KindTakedown, KindContentPublished, KindContentRevised, KindContentRetracted,
        KindAlertIssued, KindAlertCleared, KindAlertExpired, KindInjectFired, KindNote,
    };

    /// <summary>Every accepted <c>channel</c> filter value.</summary>
    public static IReadOnlySet<string> Channels { get; } = new HashSet<string>(StringComparer.Ordinal)
    {
        ChannelSocial, ChannelNews, ChannelPress, ChannelWeather, ChannelSystem,
    };

    /// <summary>Every accepted <c>origin</c> filter value.</summary>
    public static IReadOnlySet<string> Origins { get; } = new HashSet<string>(StringComparer.Ordinal)
    {
        OriginParticipant, OriginPersona, OriginInject, OriginEngine, OriginNoise,
    };

    /// <summary>The stored channel ids that map to themselves; anything else is <see cref="ChannelSystem"/>.</summary>
    internal static string[] NamedChannels { get; } = [ChannelSocial, ChannelNews, ChannelPress, ChannelWeather];

    /// <summary>The stored origin strings with a non-engine meaning (posts, content items and alerts together).</summary>
    internal static string[] KnownNonEngineStoredOrigins { get; } =
    [
        ChannelVocabulary.OriginParticipant,
        StoredControllerAsPersona,
        ChannelVocabulary.OriginController,
        ChannelVocabulary.OriginInject,
        OriginNoise,
    ];

    /// <summary>Normalises a stored origin (post, content item or alert) onto the five wire values.</summary>
    /// <param name="stored">The stored origin.</param>
    /// <returns>The wire origin.</returns>
    public static string NormalizeOrigin(string? stored) => stored switch
    {
        ChannelVocabulary.OriginParticipant => OriginParticipant,
        StoredControllerAsPersona or ChannelVocabulary.OriginController => OriginPersona,
        ChannelVocabulary.OriginInject => OriginInject,
        OriginNoise => OriginNoise,
        _ => OriginEngine,
    };

    /// <summary>Normalises a stored channel id onto the five wire values.</summary>
    /// <param name="stored">The stored channel id.</param>
    /// <returns>The wire channel.</returns>
    public static string NormalizeChannel(string? stored) =>
        stored is not null && NamedChannels.Contains(stored, StringComparer.Ordinal) ? stored : ChannelSystem;

    /// <summary>The stored origin strings that normalise to one of <paramref name="origins"/> (engine aside).</summary>
    /// <param name="origins">Selected wire origins.</param>
    /// <returns>The stored values.</returns>
    internal static string[] StoredOriginsFor(IReadOnlySet<string> origins) =>
        KnownNonEngineStoredOrigins.Where(stored => origins.Contains(NormalizeOrigin(stored))).ToArray();

    /// <summary>The display name of an alert row, by severity: words, never colour alone (NFR-001).</summary>
    /// <param name="severity">The stored severity.</param>
    /// <returns>The label.</returns>
    public static string AlertActorName(string? severity) => severity switch
    {
        ChannelVocabulary.SeverityEmergency => "Emergency alert",
        ChannelVocabulary.SeverityAdvisory => "Advisory alert",
        ChannelVocabulary.SeverityInfo => "Information alert",
        _ => "Alert",
    };

    /// <summary>Every stored severity with a label, for the <c>q</c> match on the alert actor name.</summary>
    internal static string[] Severities { get; } =
        [ChannelVocabulary.SeverityEmergency, ChannelVocabulary.SeverityAdvisory, ChannelVocabulary.SeverityInfo];

    /// <summary>The display name of an inject row: <c>Inject</c>, with the MSEL <c>Inject #</c> when it has one.</summary>
    /// <param name="externalRef">The item's external reference.</param>
    /// <returns>The label.</returns>
    public static string InjectActorName(string? externalRef) =>
        string.IsNullOrWhiteSpace(externalRef) ? InjectLabel : $"{InjectLabel} {externalRef.Trim()}";

    /// <summary>The fixed word of an inject row's actor name.</summary>
    internal const string InjectLabel = "Inject";
}
