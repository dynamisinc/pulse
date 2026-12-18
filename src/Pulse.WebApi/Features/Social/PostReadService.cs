namespace Pulse.WebApi.Features.Social;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Social.Follows;

/// <summary>
/// The participant feed read behind <c>GET /api/feed</c> (SOC-080, SOC-081; the thread read is
/// <c>Threads.ThreadReadService</c>). Queries <see cref="PulseDbContext.Posts"/> — which the central
/// exercise-scoping global query filter confines to the current run automatically (COR-001) — and projects every
/// row through <see cref="IParticipantPostProjector"/>, the server-side XC-002 projection. Provenance
/// (<c>origin</c>/<c>actingHumanId</c>/<c>createdWallClock</c>/<c>injectId</c>) is dropped BEFORE
/// serialization, not merely unread by the client — this is the retirement of finding S2-2: a bypassed or
/// compromised client can never recover it because it is never on the wire.
/// </summary>
/// <remarks>
/// <para>
/// Scoped lifetime (registered by <see cref="FeedEndpoints.AddSocialFeedRead"/>) so it shares the request's
/// <see cref="PulseDbContext"/> and <see cref="IExerciseContext"/>. Scenario time is emitted exactly as
/// persisted (<c>CreatedScenarioTime</c> round-trip) — the read path never substitutes or re-derives it from the
/// server clock (COR-053), and the feed is ordered by it, never by wall-clock.
/// </para>
/// <para>
/// <b>demo-polish BP.</b> The two feeds are projected through <see cref="IParticipantPostProjector"/> (counts =
/// baseline + real, media URLs, <c>inReplyTo</c>, and <c>viewer</c> for a persona-bound participant session).
/// They are top-level only unless <c>includeReplies</c> is set (DP-5), and capped at <see cref="FeedTake"/>.
/// </para>
/// </remarks>
public sealed class PostReadService
{
    /// <summary>The most posts one feed read returns (the newest by scenario time).</summary>
    public const int FeedTake = 200;

    /// <summary>The only session kind whose persona gets <c>viewer</c> state — never staff (DP-10).</summary>
    private const string ParticipantSessionKind = "participant";

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentSessionPersonaAccessor _sessionPersonaAccessor;
    private readonly FollowService _followService;
    private readonly IParticipantPostProjector _projector;

    /// <summary>Creates the service over the request-scoped persistence context, exercise scope, and follow graph.</summary>
    /// <param name="dbContext">The persistence context whose global query filter scopes every read.</param>
    /// <param name="exerciseContext">The resolved exercise scope, read for a defense-in-depth fail-closed guard.</param>
    /// <param name="sessionPersonaAccessor">Resolves the caller's session-bound persona (Following scope, viewer state).</param>
    /// <param name="followService">The follow graph the Following scope filters authors by.</param>
    /// <param name="projector">The participant projection every feed row goes through (XC-002).</param>
    public PostReadService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentSessionPersonaAccessor sessionPersonaAccessor,
        FollowService followService,
        IParticipantPostProjector projector)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(sessionPersonaAccessor);
        ArgumentNullException.ThrowIfNull(followService);
        ArgumentNullException.ThrowIfNull(projector);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _sessionPersonaAccessor = sessionPersonaAccessor;
        _followService = followService;
        _projector = projector;
    }

    /// <summary>
    /// Reads the current exercise's public feed: the newest <see cref="FeedTake"/> non-soft-deleted posts in
    /// scope (<see cref="Post.DeletedAt"/> is <c>null</c>), top-level only unless
    /// <paramref name="includeReplies"/>, newest-first by <see cref="Post.CreatedScenarioTime"/> (COR-053), each
    /// projected to the participant-safe <see cref="ParticipantPostDto"/>. The central query filter supplies the
    /// exercise scope (COR-001) — no client-supplied <c>exerciseId</c> is ever consulted.
    /// </summary>
    /// <param name="includeReplies">Whether replies are included too (DP-5); top-level only when <c>false</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The in-scope participant-safe post set, newest scenario time first.</returns>
    public async Task<IReadOnlyList<ParticipantPostDto>> GetFeedAsync(bool includeReplies, CancellationToken cancellationToken)
    {
        // Defense in depth (COR-001, fail closed): the endpoint already 401s on an unresolved scope and the
        // PulseDbContext global query filter independently collapses an unset scope to zero rows. Reading the
        // scope here too means any future/alternate caller reaching this service without the endpoint guard
        // still gets nothing, never an accidental unscoped read.
        if (_exerciseContext.CurrentExerciseId is not { } scope)
        {
            return Array.Empty<ParticipantPostDto>();
        }

        var sessionPersona = await _sessionPersonaAccessor.GetCurrentSessionPersonaAsync(cancellationToken);

        var posts = await NewestFirst(VisiblePosts(includeReplies)).ToListAsync(cancellationToken);

        return await _projector.ProjectAsync(posts, ViewerOptionsFor(sessionPersona, scope), cancellationToken);
    }

    /// <summary>
    /// Reads the FOLLOWING-scoped feed (SOC-081, <c>feeds-discovery/02</c>): the in-scope, non-soft-deleted
    /// posts authored by personas the caller's session-bound persona actually follows, newest scenario time
    /// first, each narrowed to the participant-safe <see cref="ParticipantPostDto"/>.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>An empty follow set yields an EMPTY feed — never the All-Posts fallback.</b> A caller who follows
    /// nobody (or whose session carries no persona at all) gets an empty list, not the unfiltered feed: a
    /// silent widening would be indistinguishable from the All Posts channel and would misrepresent the
    /// participant's own graph. The same is true of an unresolved scope, where the endpoint refuses first
    /// anyway.
    /// </para>
    /// <para>
    /// Exercise isolation is unchanged: the author filter is composed ON TOP of the central query filter
    /// (COR-001), and the followed-id set itself comes from the same scoped <c>Follows</c> read — so a followed
    /// persona from another exercise cannot exist to widen this result.
    /// </para>
    /// <para>
    /// The same feed rules apply as for the All Posts feed (demo-polish BP): top-level only unless
    /// <paramref name="includeReplies"/>, capped at <see cref="FeedTake"/>, projected with viewer state.
    /// </para>
    /// </remarks>
    /// <param name="includeReplies">Whether replies are included too (DP-5); top-level only when <c>false</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The in-scope posts authored by followed personas, newest scenario time first.</returns>
    public async Task<IReadOnlyList<ParticipantPostDto>> GetFollowingFeedAsync(bool includeReplies, CancellationToken cancellationToken)
    {
        if (_exerciseContext.CurrentExerciseId is not { } scope)
        {
            return Array.Empty<ParticipantPostDto>();
        }

        var sessionPersona = await _sessionPersonaAccessor.GetCurrentSessionPersonaAsync(cancellationToken);
        if (sessionPersona is null)
        {
            // No session-bound persona → no follow graph of one's own → an honest empty feed.
            return Array.Empty<ParticipantPostDto>();
        }

        var followedPersonaIds = await _followService.GetFollowingAsync(sessionPersona.PersonaId, cancellationToken);
        if (followedPersonaIds.Count == 0)
        {
            return Array.Empty<ParticipantPostDto>();
        }

        var followedSet = followedPersonaIds.ToArray();

        var posts = await NewestFirst(
                VisiblePosts(includeReplies).Where(post => followedSet.Contains(post.AuthorPersonaId)))
            .ToListAsync(cancellationToken);

        return await _projector.ProjectAsync(posts, ViewerOptionsFor(sessionPersona, scope), cancellationToken);
    }

    /// <summary>The page size of a persona timeline read when <c>take</c> is omitted.</summary>
    public const int TimelineDefaultTake = 20;

    /// <summary>The largest page a persona timeline read returns.</summary>
    public const int TimelineMaxTake = 50;

    /// <summary>The most extra posts a timeline page adds to keep posts sharing its last instant together.</summary>
    public const int TimelineTieCap = 200;

    /// <summary>
    /// Reads one persona's timeline (persona-management 04, #56): that persona's top-level, non-deleted posts in the
    /// caller's exercise, newest scenario time first (Id tie-break, COR-053), keyset-paged by <paramref name="before"/>,
    /// each projected exactly like a feed row (XC-002, with viewer state for a persona-bound participant session).
    /// Backdated setup history is included: it is an ordinary post with an earlier scenario time.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Isolation (COR-001).</b> The persona is looked up through the central query filter with the scope restated, so an
    /// unknown id and another exercise's persona are the same <see cref="PersonaTimelineOutcome.NotFound"/>; the posts are
    /// read through the same filter with the scope restated, so another exercise's posts can never appear.
    /// </para>
    /// <para>
    /// <b>Paging.</b> A page is the newest <paramref name="take"/> posts strictly before <paramref name="before"/> (all
    /// posts when it is <c>null</c>). The cursor is an instant only, so a page that ends on an instant shared with older
    /// posts also carries those posts (up to <see cref="TimelineTieCap"/> more): the next page, read strictly before that
    /// instant, then skips none of them. A page shorter than <paramref name="take"/> is the last.
    /// </para>
    /// </remarks>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="before">The keyset cursor (exclusive), or <c>null</c> for the newest page.</param>
    /// <param name="take">The page size, 1..<see cref="TimelineMaxTake"/> (validated by the endpoint).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The outcome and, when found, the page.</returns>
    public async Task<PersonaTimelineResult> GetPersonaTimelineAsync(
        Guid personaId, DateTimeOffset? before, int take, CancellationToken cancellationToken)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(take, 1);

        if (_exerciseContext.CurrentExerciseId is not { } scope || scope == Guid.Empty)
        {
            return new PersonaTimelineResult(PersonaTimelineOutcome.NotFound, []);
        }

        var exists = await _dbContext.Personas
            .AsNoTracking()
            .AnyAsync(persona => persona.Id == personaId && persona.ExerciseId == scope, cancellationToken);
        if (!exists)
        {
            return new PersonaTimelineResult(PersonaTimelineOutcome.NotFound, []);
        }

        var timeline = VisiblePosts(includeReplies: false)
            .Where(post => post.ExerciseId == scope && post.AuthorPersonaId == personaId);
        if (before is { } cursor)
        {
            timeline = timeline.Where(post => post.CreatedScenarioTime < cursor);
        }

        var page = await timeline
            .OrderByDescending(post => post.CreatedScenarioTime)
            .ThenByDescending(post => post.Id)
            .Take(take)
            .ToListAsync(cancellationToken);

        if (page.Count == take)
        {
            // Keep the posts that share the page's last instant together (the cursor is an instant only).
            // Same ordering as the page (the database's), so the ties not already on the page follow it in order.
            var lastInstant = page[^1].CreatedScenarioTime;
            var onPage = page.Select(post => post.Id).ToHashSet();
            var ties = await timeline
                .Where(post => post.CreatedScenarioTime == lastInstant)
                .OrderByDescending(post => post.Id)
                .Take(TimelineTieCap + take)
                .ToListAsync(cancellationToken);
            page.AddRange(ties.Where(post => !onPage.Contains(post.Id)));
        }

        var sessionPersona = await _sessionPersonaAccessor.GetCurrentSessionPersonaAsync(cancellationToken);
        var projected = await _projector.ProjectAsync(page, ViewerOptionsFor(sessionPersona, scope), cancellationToken);
        return new PersonaTimelineResult(PersonaTimelineOutcome.Ok, projected);
    }

    /// <summary>
    /// Viewer state only for a PARTICIPANT session bound to a persona in this exercise. A staff session (even
    /// one operating a persona) and a session with no persona get none (implementation.md §1.5.3).
    /// </summary>
    private static PostProjectionOptions ViewerOptionsFor(CurrentSessionPersona? sessionPersona, Guid scope) =>
        sessionPersona is not null
        && string.Equals(sessionPersona.Kind, ParticipantSessionKind, StringComparison.Ordinal)
        && sessionPersona.ExerciseId == scope
            ? new PostProjectionOptions(sessionPersona.PersonaId, IncludeViewerState: true)
            : new PostProjectionOptions();

    /// <summary>
    /// Newest scenario time first (COR-053 — never wall-clock), then <see cref="FeedTake"/>. The id tie-break
    /// keeps the cut-off stable when two posts share a scenario instant.
    /// </summary>
    private static IQueryable<Post> NewestFirst(IQueryable<Post> posts) =>
        posts
            .OrderByDescending(post => post.CreatedScenarioTime)
            .ThenByDescending(post => post.Id)
            .Take(FeedTake);

    /// <summary>The in-scope, non-soft-deleted posts; top-level only unless replies are asked for (DP-5).</summary>
    private IQueryable<Post> VisiblePosts(bool includeReplies)
    {
        var posts = _dbContext.Posts.AsNoTracking().Where(post => post.DeletedAt == null);
        return includeReplies ? posts : posts.Where(post => post.ParentPostId == null);
    }
}

/// <summary>The outcome of a persona timeline read (persona-management 04).</summary>
public enum PersonaTimelineOutcome
{
    /// <summary>The persona is in the caller's exercise; the page is returned.</summary>
    Ok,

    /// <summary>The persona is unknown or in another exercise (bare 404, COR-001).</summary>
    NotFound,
}

/// <summary>A persona timeline page.</summary>
/// <param name="Outcome">The outcome.</param>
/// <param name="Posts">The page, newest scenario time first (empty unless <see cref="PersonaTimelineOutcome.Ok"/>).</param>
public sealed record PersonaTimelineResult(PersonaTimelineOutcome Outcome, IReadOnlyList<ParticipantPostDto> Posts);
