namespace Pulse.WebApi.Features.Social;

/// <summary>
/// The all-or-nothing SETUP batch (persona-management 04, #56): pre-exercise history for one persona, written through
/// exactly the same funnel as every other post.
/// </summary>
public sealed partial class PostIngestService
{
    /// <summary>The only origin a setup batch may carry: a staff console writing as a persona.</summary>
    private const string SetupBatchOrigin = ControllerAsPersonaOrigin;

    /// <summary>
    /// Ingests a batch of SETUP posts (pre-exercise history) all-or-nothing. Every request runs the full funnel (scope,
    /// text rules, sanitizing, the engagement-baseline rules, media and parent checks) exactly as
    /// <see cref="IngestAsync(CreatePostRequest, PostAttribution, CancellationToken)"/> does, and each post is stamped
    /// <see cref="Data.Entities.Post.IsSetupContent"/> with its client scenario instant kept verbatim (the caller has
    /// checked it against the history limit; a started exercise clock does NOT override it). Every post and its one
    /// XC-004 <c>post</c> event are saved in ONE <c>SaveChangesAsync</c>: any refused request refuses the whole batch
    /// with nothing written.
    /// </summary>
    /// <remarks>
    /// <b>Never published live (Tom, review fold 2026-12-18, decision 3).</b> Unlike the single-post paths, a setup post is
    /// NOT broadcast to connected clients and does NOT notify the in-process <see cref="IPostPublishedObserver"/>s (the
    /// engine's reaction inbox): backdated history is not a new event in the run, so it must neither pop into a live feed
    /// as "new" nor give the engine something to react to. It appears on the next feed or profile load, sorted by its
    /// scenario time. Only the participant projection is built after the commit (the response's counts / media).
    /// </remarks>
    /// <param name="requests">The posts, in order (at least one).</param>
    /// <param name="attribution">
    /// Who is posting, stated by the trusted in-process caller. Must be <c>controller-as-persona</c> with a non-empty
    /// acting human: setup history is staff-authored.
    /// </param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The batch outcome.</returns>
    public async Task<PostIngestBatchResult> IngestSetupBatchAsync(
        IReadOnlyList<CreatePostRequest> requests,
        PostAttribution attribution,
        CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(requests);
        ArgumentNullException.ThrowIfNull(attribution);

        if (requests.Count == 0)
        {
            throw new ArgumentException("A setup batch needs at least one post.", nameof(requests));
        }

        if (!string.Equals(attribution.Origin, SetupBatchOrigin, StringComparison.Ordinal))
        {
            throw new ArgumentException("Setup content is staff-authored: the origin must be controller-as-persona.", nameof(attribution));
        }

        var prepared = new List<PreparedIngest>(requests.Count);
        for (var index = 0; index < requests.Count; index++)
        {
            var item = await PrepareAsync(requests[index], attribution, share: null, setupContent: true, cancellationToken);
            if (item.Failure is { } failure)
            {
                return failure.Outcome == PostIngestOutcome.ScopeUnresolved
                    ? PostIngestBatchResult.ScopeUnresolved()
                    : PostIngestBatchResult.Invalid(index, failure.ValidationError ?? string.Empty);
            }

            prepared.Add(item);
        }

        // ONE unit of work for the whole batch: every post, media row and telemetry event commits together or not at all.
        foreach (var item in prepared)
        {
            Stage(item);
        }

        await _dbContext.SaveChangesAsync(cancellationToken);

        var created = new List<PostIngestResult>(prepared.Count);
        foreach (var item in prepared)
        {
            // Projection only: no observers, no broadcast (decision 3). The request's token is not used: the batch has
            // committed, and a projection fault falls back to the baseline view rather than failing it.
            var view = await ProjectCommittedPostAsync(
                item.Post!, item.MediaItems.Count > 0, item.InReplyTo, CancellationToken.None);
            created.Add(PostIngestResult.Created(item.Post!, view));
        }

        return PostIngestBatchResult.Created(created);
    }
}

/// <summary>The result of <see cref="PostIngestService.IngestSetupBatchAsync"/>.</summary>
public sealed class PostIngestBatchResult
{
    private PostIngestBatchResult(
        PostIngestOutcome outcome, IReadOnlyList<PostIngestResult> posts, int? failedIndex, string? validationError)
    {
        Outcome = outcome;
        Posts = posts;
        FailedIndex = failedIndex;
        ValidationError = validationError;
    }

    /// <summary>Which outcome occurred (for the whole batch).</summary>
    public PostIngestOutcome Outcome { get; }

    /// <summary>The created posts in request order (empty unless <see cref="PostIngestOutcome.Created"/>).</summary>
    public IReadOnlyList<PostIngestResult> Posts { get; }

    /// <summary>The 0-based index of the refused request (only for <see cref="PostIngestOutcome.Invalid"/>).</summary>
    public int? FailedIndex { get; }

    /// <summary>The refused request's validation message (only for <see cref="PostIngestOutcome.Invalid"/>).</summary>
    public string? ValidationError { get; }

    /// <summary>Every post was created.</summary>
    /// <param name="posts">The per-post results.</param>
    /// <returns>A created batch.</returns>
    public static PostIngestBatchResult Created(IReadOnlyList<PostIngestResult> posts) =>
        new(PostIngestOutcome.Created, posts, null, null);

    /// <summary>One request was refused; nothing was written.</summary>
    /// <param name="index">The 0-based index of the refused request.</param>
    /// <param name="validationError">Its message.</param>
    /// <returns>An invalid batch.</returns>
    public static PostIngestBatchResult Invalid(int index, string validationError) =>
        new(PostIngestOutcome.Invalid, [], index, validationError);

    /// <summary>No exercise scope was resolved; nothing was written.</summary>
    /// <returns>A scope-unresolved batch.</returns>
    public static PostIngestBatchResult ScopeUnresolved() =>
        new(PostIngestOutcome.ScopeUnresolved, [], null, null);
}
