namespace Pulse.WebApi.Features.Channels.Social;

using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Social;

/// <summary>
/// The FC-7 <see cref="IPairedSocialPoster"/> (channels-foundation story 18, NWS-004, PRS-013, WX-020): when a publish asks
/// for a paired post, the item's outlet posts a link card to Social as its paired persona. Channel-neutral: news, press and
/// weather all reach it the same way, through the funnel's <c>PublishOptions.pairedPost</c>. Scoped, sharing the publish's
/// <see cref="PulseDbContext"/> unit of work and its <see cref="IExerciseContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>One post path.</b> The post is written by <see cref="PostIngestService"/> (through <see cref="IPairedPostPublisher"/>),
/// never as a hand-built <c>Post</c> row, so it is sanitized, scenario-stamped, telemetered and broadcast participant-safe
/// exactly like any persona post. Its text is the lead line and then the item's host-relative participant permalink on its
/// own line, which the link-preview resolver (story 06) turns into a card.
/// </para>
/// <para>
/// <b>Who, and when (COR-018, COR-053).</b> The author is the outlet's <c>PairedPersonaId</c>. The acting human is the
/// PUBLISH CALL's (<see cref="ContentCaller.ActingHumanId"/>), never the persona's owner (press FU-8). The post origin follows
/// the publish call, mapped onto the post vocabulary (<see cref="PostOriginOf"/>), exactly as the alert source and the
/// <c>content_published</c> event do. The scenario time is the item's publish instant, which the exercise clock stamped;
/// the ingest funnel re-reads the same clock when it is started, so the two agree.
/// </para>
/// <para>
/// <b>Text.</b> No text (or text that sanitizes to nothing) means the headline verbatim (D4-011). Supplied text is
/// sanitized (strip, never encode) and must be at most <see cref="MaxTextCodePoints"/> code points.
/// </para>
/// <para>
/// <b>Isolation (COR-001).</b> Scope comes only from <see cref="IExerciseContext"/>. The item, its outlet and the persona
/// must all be in that exercise; anything else reads exactly like "no paired persona" (null: nothing written, nothing
/// revealed). Every lookup restates the exercise predicate over the central filter.
/// </para>
/// <para>
/// <b>Outcomes.</b> Null = no post because the outlet has no usable paired persona (the funnel reports
/// <c>NoPairedPersonaMessage</c>; the poster logs one Information line). A refusal throws <see cref="PairedPostRefusedException"/>, which the funnel catches,
/// logs once and reports as <c>PairedPostFailedMessage</c>; the publish itself is never blocked. Nothing is retried.
/// </para>
/// <para>
/// <b>At most one post per item.</b> The funnel calls this only after it won the item's <c>Version</c>-guarded publish
/// transition, and publish happens once in the FC-1 table (restore does not replay side effects). On top of that, an item
/// that already carries a <see cref="ContentItem.PairedPostId"/> returns it and posts nothing.
/// </para>
/// </remarks>
public sealed partial class PairedSocialPoster : IPairedSocialPoster
{
    /// <summary>The longest supplied post text, in Unicode code points (the composer's and the funnel's rule).</summary>
    public const int MaxTextCodePoints = 280;

    /// <summary>The refusal for supplied text over <see cref="MaxTextCodePoints"/>.</summary>
    public const string TextTooLongMessage = "The paired post text must be at most 280 characters.";

    /// <summary>The refusal for an item that is not published (its link card would not resolve).</summary>
    public const string NotPublishedMessage = "Only a published item can be shared to Social.";

    /// <summary>The refusal for a publish-call origin the post vocabulary has no mapping for.</summary>
    public const string UnknownOriginMessage = "The publish call's origin cannot author a paired post.";

    /// <summary>The prefix of the refusal when the post funnel refused the write.</summary>
    public const string IngestRefusedMessage = "The post funnel refused the paired post";

    /// <summary>The time zone used when the exercise has none on record (the ingest funnel requires one).</summary>
    private const string FallbackTimeZone = "UTC";

    private readonly PulseDbContext _db;
    private readonly IExerciseContext _exerciseContext;
    private readonly IPairedPostPublisher _publisher;
    private readonly ExerciseFactsReader _facts;
    private readonly ILogger<PairedSocialPoster> _logger;

    /// <summary>Creates the poster.</summary>
    /// <param name="db">The publish's scoped unit of work.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope (the sole scoping source).</param>
    /// <param name="publisher">The post funnel call.</param>
    /// <param name="facts">The exercise facts read (the time zone the ingest funnel requires).</param>
    /// <param name="logger">Diagnostics for an out-of-scope call (an isolation signal); optional.</param>
    public PairedSocialPoster(
        PulseDbContext db,
        IExerciseContext exerciseContext,
        IPairedPostPublisher publisher,
        ExerciseFactsReader facts,
        ILogger<PairedSocialPoster>? logger = null)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(publisher);
        ArgumentNullException.ThrowIfNull(facts);

        _db = db;
        _exerciseContext = exerciseContext;
        _publisher = publisher;
        _facts = facts;
        _logger = logger ?? NullLogger<PairedSocialPoster>.Instance;
    }

    /// <inheritdoc />
    public async Task<Guid?> PostLinkCardAsync(
        ContentItem item, string? text, ContentCaller caller, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(caller);

        // Already shared: never a second post for the same item (a retried or repeated call).
        if (item.PairedPostId is { } existing)
        {
            return existing;
        }

        // Fail closed: no scope, or an item outside it, posts nothing and reveals nothing (an unknown id).
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty || item.ExerciseId != exerciseId)
        {
            LogOutOfScope(item.Id);
            return null;
        }

        if (item.Status != ChannelVocabulary.StatusPublished || item.PublishedScenarioTime is not { } publishedAt)
        {
            throw new PairedPostRefusedException(NotPublishedMessage);
        }

        var origin = PostOriginOf(caller.Origin) ?? throw new PairedPostRefusedException(UnknownOriginMessage);

        var outlet = await _db.Outlets
            .AsNoTracking()
            .Where(candidate => candidate.Id == item.OutletId && candidate.ExerciseId == exerciseId)
            .Select(candidate => new { candidate.Slug, candidate.PairedPersonaId })
            .FirstOrDefaultAsync(cancellationToken);
        if (outlet?.PairedPersonaId is not { } personaId)
        {
            LogNoPairedPersona(item.Id);
            return null;
        }

        // The persona must exist in THIS exercise: another exercise's persona id reads exactly like none.
        var personaInScope = await _db.Personas
            .AsNoTracking()
            .AnyAsync(persona => persona.Id == personaId && persona.ExerciseId == exerciseId, cancellationToken);
        if (!personaInScope)
        {
            LogNoPairedPersona(item.Id);
            return null;
        }

        var lead = ComposeLead(text, item.Headline);
        var permalink = ContentPermalinks.Build(item.ChannelId, outlet.Slug, item.Slug);
        var facts = await _facts.GetAsync(exerciseId, cancellationToken);
        var timeZone = string.IsNullOrWhiteSpace(facts?.TimeZone) ? FallbackTimeZone : facts.TimeZone;

        var request = new CreatePostRequest
        {
            Text = $"{lead}\n{permalink}",
            ScenarioTime = publishedAt.ToString("O", CultureInfo.InvariantCulture),
            TimeZone = timeZone,
            InjectId = origin == PostOrigins.Inject ? caller.InjectId?.ToString() : null,
        };
        var attribution = new PostAttribution
        {
            AuthorPersonaId = personaId,
            Origin = origin,
            ActingHumanId = caller.ActingHumanId,
        };
        var share = new SharedContentReference { ContentItemId = item.Id, ChannelId = item.ChannelId };

        var result = await _publisher.PublishAsync(request, attribution, share, cancellationToken);
        if (result is { Outcome: PostIngestOutcome.Created, Post: { } post })
        {
            return post.Id;
        }

        throw new PairedPostRefusedException(
            result.ValidationError is { Length: > 0 } reason
                ? $"{IngestRefusedMessage}: {reason}"
                : $"{IngestRefusedMessage} ({result.Outcome}).");
    }

    /// <summary>
    /// The post origin for a publish-call origin: a controller publishing is the console operating the outlet's persona
    /// (<c>controller-as-persona</c>); <c>participant</c>, <c>inject</c> and <c>engine</c> carry over. Null for anything else.
    /// </summary>
    /// <param name="contentOrigin">The publish call's content origin.</param>
    /// <returns>The post origin, or null.</returns>
    public static string? PostOriginOf(string? contentOrigin) => contentOrigin switch
    {
        ChannelVocabulary.OriginController => PostOrigins.ControllerAsPersona,
        ChannelVocabulary.OriginParticipant => PostOrigins.Participant,
        ChannelVocabulary.OriginInject => PostOrigins.Inject,
        ChannelVocabulary.OriginEngine => PostOrigins.Engine,
        _ => null,
    };

    /// <summary>
    /// The lead line: the headline verbatim when no text is supplied (or the supplied text sanitizes to nothing), else the
    /// sanitized supplied text, refused when it is over <see cref="MaxTextCodePoints"/> code points.
    /// </summary>
    /// <param name="text">The supplied text, or null.</param>
    /// <param name="headline">The item's stored headline.</param>
    /// <returns>The lead line.</returns>
    /// <exception cref="PairedPostRefusedException">The sanitized supplied text is too long.</exception>
    public static string ComposeLead(string? text, string headline)
    {
        ArgumentNullException.ThrowIfNull(headline);
        if (string.IsNullOrWhiteSpace(text))
        {
            return headline;
        }

        var clean = PostSanitizer.Sanitize(text).Trim();
        if (clean.Length == 0)
        {
            return headline;
        }

        if (clean.EnumerateRunes().Count() > MaxTextCodePoints)
        {
            throw new PairedPostRefusedException(TextTooLongMessage);
        }

        return clean;
    }

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "Paired post for item {ItemId} was asked outside the item's resolved exercise scope (COR-001); nothing was posted.")]
    private partial void LogOutOfScope(Guid itemId);

    // Weather story 04 (deviation 5): the "no paired persona" outcome's one log line is the poster's, not the funnel's.
    // An unresolvable persona (unknown, or another exercise's) logs the same line, so the log reveals nothing more either.
    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Information,
        Message = "Paired post for item {ItemId} skipped: its outlet has no paired persona in this exercise.")]
    private partial void LogNoPairedPersona(Guid itemId);

    /// <summary>The post-vocabulary origins this poster writes (<c>PostIngestService</c>'s <c>PostOrigin</c> union).</summary>
    private static class PostOrigins
    {
        public const string ControllerAsPersona = "controller-as-persona";
        public const string Participant = "participant";
        public const string Inject = "inject";
        public const string Engine = "engine";
    }
}
