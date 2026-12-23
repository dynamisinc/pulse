namespace Pulse.WebApi.Features.Channels.Contracts;

using System.Text.Json.Nodes;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// FC-7, what a content kind contributes (the interface is channels-foundation story 02's; the
/// implementations are E4 news, E5 press and E6 weather). A channel adds a kind by registering one of these
/// in DI, never by editing the <c>ContentItem</c> entity (FC-1 additive registry).
/// </summary>
/// <remarks>
/// Descriptors are <b>scoped</b> DI services, so validation can read the exercise's own data (zone existence,
/// supersession) through <see cref="PayloadValidationContext"/>. Validation is async-only: no synchronous
/// payload validation is offered (weather FU-3).
/// </remarks>
public interface IContentKindDescriptor
{
    /// <summary>The kind this descriptor owns (<see cref="ChannelVocabulary.ContentKinds"/>).</summary>
    string Kind { get; }

    /// <summary>The channel the kind belongs to (<see cref="ChannelVocabulary.ContentChannelIds"/>).</summary>
    string ChannelId { get; }

    /// <summary>
    /// The NAMED sanitizer profile for the body (<see cref="ISanitizerProfileRegistry"/>). An unregistered name
    /// is a startup failure.
    /// </summary>
    string BodyPolicy { get; }

    /// <summary>The media kinds an item of this kind may attach (<see cref="ChannelVocabulary.ContentMediaKinds"/>).</summary>
    IReadOnlySet<string> AllowedMediaKinds { get; }

    /// <summary>
    /// The alert the staff publish dialog PRE-FILLS for this kind, or null. A suggestion only: the funnel never
    /// raises an alert from it (FC-7a, E4-Q8).
    /// </summary>
    PublishAlertOptions? DefaultAlertMapping { get; }

    /// <summary>Validates the kind-specific payload against the item being written.</summary>
    /// <param name="payload">The untrusted payload from the write request.</param>
    /// <param name="context">The resolved exercise scope and scoped services.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The result; any error fails the write with a 400.</returns>
    Task<PayloadValidationResult> ValidatePayloadAsync(
        JsonObject payload, PayloadValidationContext context, CancellationToken cancellationToken = default);

    /// <summary>
    /// Projects the stored payload to its participant-safe form (the <c>payload</c> on
    /// <see cref="ChannelContentDto"/>). Drops anything staff-only (XC-002).
    /// </summary>
    /// <param name="payload">The stored payload.</param>
    /// <returns>The participant-safe projection.</returns>
    JsonObject ProjectPayload(JsonObject payload);

    /// <summary>
    /// Step (3) of FC-7a: publish options derived from the item itself (e.g. weather reads its payload
    /// <c>delivery</c> block), used only when neither the call nor the persisted options supply any.
    /// </summary>
    /// <param name="item">The item being published.</param>
    /// <returns>The options, or null (the default) for none.</returns>
    /// <remarks>A default interface member: the funnel calls it through <see cref="IContentKindDescriptor"/>.</remarks>
    PublishOptions? ResolvePublishOptions(ContentItem item) => null;

    /// <summary>
    /// The alert suggestion for ONE item: what the staff publish dialog pre-fills when it opens on <paramref name="item"/>.
    /// Defaults to <see cref="DefaultAlertMapping"/>; a kind whose suggestion depends on the item (news suggests an
    /// <c>advisory</c> only for a breaking article, NWS-012) overrides it. Like <see cref="DefaultAlertMapping"/> it is a
    /// suggestion only: the funnel never raises an alert from it (FC-7a).
    /// </summary>
    /// <param name="item">The item the dialog is publishing.</param>
    /// <returns>The suggestion, or null for none.</returns>
    /// <remarks>Additive default interface member (news story 01). Dialogs should call this rather than read the property.</remarks>
    PublishAlertOptions? SuggestAlert(ContentItem item) => DefaultAlertMapping;

    /// <summary>
    /// Whether the kind OWNS its publish options (weather story 04, gate-1 CR-1): the funnel then takes them ONLY from
    /// <see cref="ResolvePublishOptions"/> and ignores both the options on the call and any persisted
    /// <c>PublishOptionsJson</c> (FC-7a steps 1 and 2), on publish and on schedule. For a kind whose side effects are
    /// rules, not choices (a weather warning always raises its emergency alert with its headline verbatim), so no dialog,
    /// stored option or raw API call can suppress or rewrite them. Supplied options that ask for something are reported
    /// and logged, never a 400 (a refused publish would delay the warning itself).
    /// </summary>
    /// <remarks>Additive default interface member (false): every other kind keeps the FC-7a order unchanged.</remarks>
    bool OwnsPublishOptions => false;

    /// <summary>
    /// Whether a PARTICIPANT caller's <see cref="PublishOptions.PairedPost"/> is honoured for this kind (press-room story 05,
    /// PRS-013: a PIO decides whether their release is cross-posted). The funnel otherwise treats both halves of the
    /// options as staff levers and ignores a participant's. Even when true, a participant's <see cref="PublishOptions.Alert"/>
    /// is still dropped: only the paired post is taken from the call, and persisted by <c>ScheduleAsync</c> for the runner.
    /// </summary>
    /// <remarks>Additive default interface member (false): every other kind keeps the participant rule unchanged.</remarks>
    bool AcceptsParticipantPairedPost => false;

    /// <summary>
    /// The payload of the ONE telemetry event a publish emits, when the kind declares its own shape for it (press-room story
    /// 05: a participant <c>release</c> publish is <c>press_release</c> with the PC-5 payload). Null (the default) keeps the
    /// funnel's own payload. Called once per publish, after the state change and before the save, so the event still lands
    /// in the same unit of work. Must be pure: no I/O, and it must not change <paramref name="item"/>.
    /// </summary>
    /// <param name="item">The item AFTER the publish (status, publish instant and revision count already stamped).</param>
    /// <param name="facts">What the funnel knows about the publish that the item no longer shows.</param>
    /// <returns>The payload to emit, or null for the funnel's default.</returns>
    /// <remarks>Additive default interface member (null).</remarks>
    JsonObject? PublishTelemetryPayload(ContentItem item, PublishTelemetryFacts facts) => null;

    /// <summary>
    /// Whether the kind's download-only document attachment is DERIVED from its payload (press defect D-15-1; Tom's sign-off,
    /// 2026-12-23: the funnel derives the release attachment row from <c>payload.document</c>, for every writer). When true
    /// the funnel owns the item's <c>document</c> media rows on every create, edit and revise: any <c>document</c> entry in
    /// the write's <c>media</c> is dropped, and the document <see cref="PayloadDocumentMediaId"/> names (if any) becomes the
    /// one <c>attachment</c> row, after the other media. So the payload is the single source of the attachment, and a writer
    /// that round-trips the item's media (the staff console) can never keep a stale or duplicate document row.
    /// </summary>
    /// <remarks>Additive default interface member (false): every other kind's media are exactly what the write sends.</remarks>
    bool DerivesPayloadDocument => false;

    /// <summary>
    /// The document media id a VALIDATED, normalized payload attaches, or null for none. Read only when
    /// <see cref="DerivesPayloadDocument"/> is true, on the write's payload and on the stored payload of the item being
    /// written. Must be pure: no I/O. It is not an authorization check: the funnel resolves the id itself, in the exercise
    /// scope, as a <c>document</c> asset, under the caller's media rules.
    /// </summary>
    /// <param name="payload">The validated (or stored) payload.</param>
    /// <returns>The document's media id, or null.</returns>
    /// <remarks>Additive default interface member (null).</remarks>
    Guid? PayloadDocumentMediaId(JsonObject payload) => null;
}

/// <summary>What <see cref="IContentKindDescriptor.PublishTelemetryPayload"/> may read besides the item (press-room story 05).</summary>
public sealed record PublishTelemetryFacts
{
    /// <summary>The publish call's caller (origin and acting human).</summary>
    public required ContentCaller Caller { get; init; }

    /// <summary>The item's status before the publish (<c>scheduled</c> for an embargo the runner released).</summary>
    public required string PreviousStatus { get; init; }

    /// <summary>Whether the resolved publish options ask for a paired Social post.</summary>
    public required bool PairedPostRequested { get; init; }

    /// <summary>
    /// Whether the publish call supplied its own options (FC-7a step 1: a publish dialog or composer), rather than leaving
    /// them to be resolved from the persisted schedule or the kind (the scheduled runner and inject fire pass none). Lets a
    /// kind tell an embargo the runner released from a human publishing a scheduled item early (press-room story 05).
    /// </summary>
    public bool OptionsFromCall { get; init; }
}

/// <summary>What <see cref="IContentKindDescriptor.ValidatePayloadAsync"/> may read.</summary>
public sealed record PayloadValidationContext
{
    /// <summary>The server-resolved exercise (never client-supplied).</summary>
    public required Guid ExerciseId { get; init; }

    /// <summary>The scoped context, already filtered to <see cref="ExerciseId"/> by the central query filter.</summary>
    public required PulseDbContext Db { get; init; }

    /// <summary>The request's scoped services.</summary>
    public required IServiceProvider Services { get; init; }

    /// <summary>The item being written, or null on create.</summary>
    public Guid? ContentItemId { get; init; }

    /// <summary>The target status of the write (<see cref="ChannelVocabulary.ContentStatuses"/>).</summary>
    public required string TargetStatus { get; init; }

    /// <summary>
    /// The write's media list as the funnel resolved it: every entry names an in-scope asset the kind's
    /// <see cref="IContentKindDescriptor.AllowedMediaKinds"/> allows (or the write already failed). Empty when the write
    /// carries none. Lets a kind add media rules of its own (news: one hero, a video hero needs a poster).
    /// </summary>
    public IReadOnlyList<PayloadMediaRef> Media { get; init; } = [];

    /// <summary>The write's <c>heroMediaId</c> as the funnel resolved it, or null.</summary>
    public Guid? HeroMediaId { get; init; }

    /// <summary>
    /// The write's headline as the funnel cleaned it (sanitized, trimmed, within <c>ContentItem.MaxHeadlineLength</c>), or
    /// null when the funnel already refused it. Lets a kind hold its headline to a tighter bound of its own (weather:
    /// the 200 code points an alert can carry verbatim, story 04 H-1). Additive.
    /// </summary>
    public string? Headline { get; init; }
}

/// <summary>One media entry of the write, as passed to <see cref="PayloadValidationContext.Media"/>.</summary>
/// <param name="MediaId">The in-scope media asset id.</param>
/// <param name="Role">The role (<see cref="ChannelVocabulary.MediaRoles"/>).</param>
public sealed record PayloadMediaRef(Guid MediaId, string Role);

/// <summary>The result of <see cref="IContentKindDescriptor.ValidatePayloadAsync"/>.</summary>
/// <param name="Errors">One message per problem, keyed by payload path where useful; empty when valid.</param>
public sealed record PayloadValidationResult(IReadOnlyList<string> Errors)
{
    /// <summary>A valid result.</summary>
    public static PayloadValidationResult Valid { get; } = new([]);

    /// <summary>Whether the payload is acceptable.</summary>
    public bool IsValid => Errors.Count == 0;

    /// <summary>An invalid result. At least one error is required, so an "invalid" result can never read as valid.</summary>
    /// <param name="error">The first problem.</param>
    /// <param name="more">Any further problems.</param>
    /// <returns>The result.</returns>
    public static PayloadValidationResult Invalid(string error, params string[] more) => new([error, .. more]);
}
