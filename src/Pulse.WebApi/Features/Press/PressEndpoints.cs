namespace Pulse.WebApi.Features.Press;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Press.Approval;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;
using Pulse.WebApi.Features.Press.Evaluation;
using Pulse.WebApi.Features.Press.Publishing;

/// <summary>
/// The press room's participant routes (PC-3; press-room story 04, #740), mapped once from the orchestrator-owned
/// <c>Program.cs</c> by <see cref="MapPress"/>: the orgs a human may release as, the release drafts of those orgs, and the
/// release PDF upload. No exercise id in any URL or body: the scope is the session's (COR-001).
/// </summary>
/// <remarks>
/// <para>
/// <b>Filters, outermost first.</b> <see cref="PressParticipantSessionFilter"/> (no session or scope → 401; anything but a
/// participant session bound to the resolved exercise → 403, so staff never reach a press handler), then
/// <c>RequireChannelEnabled("press")</c> (a disabled channel is the bare 404). The writes add
/// <c>DenyReadOnlySessions()</c>, <c>RefuseWhenWritesPaused()</c> (a paused or frozen world, #379) and the per-account
/// <see cref="PressWriteRateLimiterPolicy"/>; the upload reuses the media upload limit and request-size ceiling.
/// <c>/api/press</c> is lifecycle-gated (<c>ExerciseLifecycleGatedRoutes</c>).
/// </para>
/// <para>
/// <b>Answers.</b> 404 is bare and identical for an unknown, cross-exercise, deleted or other-org release (and for a
/// persona or media id the human may not use); a human who may release as no org gets 403 on the orgs, list, create and
/// upload routes. A 409 is ProblemDetails with the release as it is now (the author view) in the <c>item</c> extension.
/// There is NO participant retract route (Q6): retract is the staff F07 route, which a participant session cannot pass.
/// </para>
/// </remarks>
public static class PressEndpoints
{
    /// <summary>The orgs route.</summary>
    public const string OrgsRoute = "/api/press/orgs";

    /// <summary>The release collection route.</summary>
    public const string ReleasesRoute = "/api/press/releases";

    /// <summary>One release.</summary>
    public const string ReleaseRoute = "/api/press/releases/{id:guid}";

    /// <summary>The release PDF upload route (story 02's pipeline).</summary>
    public const string DocumentsRoute = "/api/press/documents";

    /// <summary>Publish now (story 05).</summary>
    public const string PublishRoute = "/api/press/releases/{id:guid}/publish";

    /// <summary>Embargo until a scenario time (story 05).</summary>
    public const string ScheduleRoute = "/api/press/releases/{id:guid}/schedule";

    /// <summary>Cancel the embargo (story 05).</summary>
    public const string UnscheduleRoute = "/api/press/releases/{id:guid}/unschedule";

    /// <summary>Revise a published release as an update (story 05).</summary>
    public const string ReviseRoute = "/api/press/releases/{id:guid}/revise";

    /// <summary>The cross-post link card preview (story 05).</summary>
    public const string CrossPostPreviewRoute = "/api/press/releases/{id:guid}/crosspost-preview";

    /// <summary>One earlier version of a release: the wording a visible revision replaced (story 11).</summary>
    public const string RevisionRoute = "/api/press/releases/{id:guid}/revisions/{number:int}";

    /// <summary>
    /// The request-body ceiling of the JSON release create / autosave / revise (NFR-009), applied by endpoint routing to the
    /// server's body-size feature before the JSON is read; Kestrel answers 413 above it. Sized from the funnel's raw body
    /// cap (<c>ContentPublishService.MaxRawBodyLength</c>, 400,000 characters): up to 3 UTF-8 bytes per character plus JSON
    /// escaping and the other fields, so a legal body always fits and an absurd one is never buffered. A body over the
    /// funnel's character cap is still refused by the funnel (400).
    /// </summary>
    public const long MaxReleaseRequestBodyBytes = 2 * 1024 * 1024;

    /// <summary>The ProblemDetails extension carrying the release's current state on a 409.</summary>
    public const string ConflictItemExtension = "item";

    /// <summary>
    /// The ProblemDetails extension carrying the new release's id on a 500 from a create that committed (with a
    /// <c>Location</c> header): the client adopts it and switches to PUT rather than retrying the create.
    /// </summary>
    public const string CommittedIdExtension = "id";

    /// <summary>The ProblemDetails extension listing every refusal message.</summary>
    public const string ErrorsExtension = "errors";

    /// <summary>Maps the <c>/api/press/*</c> participant routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPress(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var press = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<PressParticipantSessionFilter>()
            .RequireChannelEnabled(ChannelVocabulary.Press);

        press.MapGet(OrgsRoute, ListOrgsAsync);
        press.MapGet(ReleasesRoute, ListAsync);
        press.MapGet(ReleaseRoute, GetAsync);

        // Story 11: an author read like GET /api/press/releases/{id}: open in a paused world and, like the other author GETs,
        // no rate limit, so browsing earlier versions can never spend the autosave's press-write budget.
        press.MapGet(RevisionRoute, GetRevisionAsync);

        var writes = press
            .MapGroup(string.Empty)
            .DenyReadOnlySessions()
            .RefuseWhenWritesPaused();

        writes.MapPost(ReleasesRoute, CreateAsync)
            .WithMetadata(new RequestSizeLimitAttribute(MaxReleaseRequestBodyBytes))
            .RequireRateLimiting(PressWriteRateLimiterPolicy.PolicyName);
        writes.MapPut(ReleaseRoute, UpdateAsync)
            .WithMetadata(new RequestSizeLimitAttribute(MaxReleaseRequestBodyBytes))
            .RequireRateLimiting(PressWriteRateLimiterPolicy.PolicyName);
        writes.MapDelete(ReleaseRoute, DeleteAsync).RequireRateLimiting(PressWriteRateLimiterPolicy.PolicyName);
        writes.MapPost(DocumentsRoute, UploadDocumentAsync).RequireRateLimiting(MediaEndpoints.MediaUploadRateLimitPolicy);

        MapPublishing(writes);

        // ---- Story 12 (#748): the staff evaluation routes and the composer's disclosure (their own filters). ----
        endpoints.MapPressEvaluation();

        // Story 06 (#742): the approval inbox, review, approve/return, audits and the staff settings.
        endpoints.MapPressApproval();
        return endpoints;
    }

    private static async Task<IResult> ListOrgsAsync(
        HttpContext httpContext, [FromServices] ReleaseAuthorService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.ListOrgsAsync(humanId, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> ListAsync(
        HttpContext httpContext,
        [FromQuery] string? org,
        [FromQuery] string? state,
        [FromServices] ReleaseAuthorService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.ListAsync(humanId, org, state, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> GetAsync(
        Guid id, HttpContext httpContext, [FromServices] ReleaseAuthorService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.GetAsync(humanId, id, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> GetRevisionAsync(
        Guid id,
        int number,
        HttpContext httpContext,
        [FromServices] ReleaseAuthorService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.GetRevisionAsync(humanId, id, number, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> CreateAsync(
        ReleaseWriteRequest? request,
        HttpContext httpContext,
        [FromServices] ReleaseAuthorService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.CreateAsync(humanId, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> UpdateAsync(
        Guid id,
        ReleaseWriteRequest? request,
        HttpContext httpContext,
        [FromServices] ReleaseAuthorService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.UpdateAsync(humanId, id, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> DeleteAsync(
        Guid id, HttpContext httpContext, [FromServices] ReleaseAuthorService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.DeleteAsync(humanId, id, cancellationToken))
            : Results.Unauthorized();

    /// <summary>
    /// <c>POST /api/press/documents</c>: story 02's document pipeline (sniff, size cap, deny-list scan, attachment-only
    /// storage). <see cref="PressDocumentUploadAuthorizer"/> admits only a human who may release as an org. 201
    /// <c>{ mediaId, fileName, sizeBytes }</c>.
    /// </summary>
    private static async Task<IResult> UploadDocumentAsync(
        HttpContext httpContext,
        [FromServices] MediaUploadService uploadService,
        [FromServices] IOptions<MediaUploadOptions> uploadOptions,
        CancellationToken cancellationToken)
    {
        MediaEndpoints.ApplyRequestSizeLimit(httpContext, uploadOptions.Value);

        var result = await uploadService.UploadDocumentAsync(httpContext.Request.ContentType, httpContext.Request.Body, cancellationToken);
        return result.Outcome switch
        {
            MediaUploadOutcome.Created => Results.Json(result.Document, statusCode: StatusCodes.Status201Created),
            MediaUploadOutcome.ScopeUnresolved => Results.Unauthorized(),
            MediaUploadOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            MediaUploadOutcome.Invalid => Results.BadRequest(result.Error),
            MediaUploadOutcome.TooLarge => Results.Json(result.Error, statusCode: StatusCodes.Status413PayloadTooLarge),
            MediaUploadOutcome.UnsupportedMediaType => Results.Json(result.Error, statusCode: StatusCodes.Status415UnsupportedMediaType),
            MediaUploadOutcome.Rejected => Results.Json(
                new DocumentRejectedDto(MediaEndpoints.DocumentRejectedErrorCode, result.Reason!),
                statusCode: StatusCodes.Status422UnprocessableEntity),
            MediaUploadOutcome.StoreUnavailable => Results.Json(
                new MediaErrorDto(MediaEndpoints.StoreUnavailableErrorCode), statusCode: StatusCodes.Status503ServiceUnavailable),

            // Unreachable; fail closed rather than emit a bare 200.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Story 05 (#741): the publish verbs and the cross-post preview, all on the write group
    /// (read-only sessions refused, paused world refused). The four state-changing verbs have their
    /// own <c>press-confirm</c> rate limit, so autosave and live-preview traffic on
    /// <c>press-write</c> can never 429 a publish (cold review S-3). The preview writes nothing,
    /// but it is a POST from the composer and a paused world cannot publish either, so it follows
    /// the write rules (#661 coverage). Every verb answers <see cref="ReleaseActionResultDto"/>;
    /// 202 is a hold by the approval gate (story 06).
    /// </summary>
    private static void MapPublishing(RouteGroupBuilder writes)
    {
        writes.MapPost(PublishRoute, PublishAsync).RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);
        writes.MapPost(ScheduleRoute, ScheduleAsync).RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);
        writes.MapPost(UnscheduleRoute, UnscheduleAsync).RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);
        writes.MapPost(ReviseRoute, ReviseAsync)
            .WithMetadata(new RequestSizeLimitAttribute(MaxReleaseRequestBodyBytes))
            .RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);
        // The preview is re-fetched live as the composer types (story 08), so it rides the autosave's press-write bucket and
        // can never use up the confirm bucket a publish needs.
        writes.MapPost(CrossPostPreviewRoute, PreviewCrossPostAsync).RequireRateLimiting(PressWriteRateLimiterPolicy.PolicyName);
    }

    private static async Task<IResult> PublishAsync(
        Guid id,
        ReleasePublishRequest? request,
        HttpContext httpContext,
        [FromServices] ReleasePublishService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToPublishResult(await service.PublishAsync(humanId, id, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> ScheduleAsync(
        Guid id,
        ReleaseScheduleRequest? request,
        HttpContext httpContext,
        [FromServices] ReleasePublishService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToPublishResult(await service.ScheduleAsync(humanId, id, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> UnscheduleAsync(
        Guid id,
        ReleaseUnscheduleRequest? request,
        HttpContext httpContext,
        [FromServices] ReleasePublishService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToPublishResult(await service.UnscheduleAsync(humanId, id, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> ReviseAsync(
        Guid id,
        ReleaseReviseRequest? request,
        HttpContext httpContext,
        [FromServices] ReleasePublishService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToPublishResult(await service.ReviseAsync(humanId, id, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> PreviewCrossPostAsync(
        Guid id, HttpContext httpContext, [FromServices] ReleasePublishService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToPublishResult(await service.PreviewCrossPostAsync(humanId, id, cancellationToken))
            : Results.Unauthorized();

    /// <summary>Maps a story 05 result onto exactly one status: fail closed, never a default/empty 200.</summary>
    internal static IResult ToPublishResult<T>(ReleasePublishResult<T> result) => result.Outcome switch
    {
        ReleasePublishOutcome.Ok => Results.Json(result.Value),
        ReleasePublishOutcome.Held => Results.Json(result.Value, statusCode: StatusCodes.Status202Accepted),
        ReleasePublishOutcome.Unauthorized => Results.Unauthorized(),

        // Bare: an unknown, cross-exercise and other-org id must be indistinguishable (XC-001).
        ReleasePublishOutcome.NotFound => Results.NotFound(),
        ReleasePublishOutcome.Invalid => PublishProblem(result, StatusCodes.Status400BadRequest),
        ReleasePublishOutcome.Conflict => PublishProblem(result, StatusCodes.Status409Conflict),

        // A seam fault (nothing changed) or a committed-but-unshown change: logged by the service, a detail-free 500.
        ReleasePublishOutcome.Failed or ReleasePublishOutcome.ServerError => Results.StatusCode(StatusCodes.Status500InternalServerError),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    private static IResult PublishProblem<T>(ReleasePublishResult<T> result, int statusCode) =>
        RefusalProblem(result.Errors, result.Current, statusCode);

    /// <summary>Maps a result onto exactly one status: fail closed, never a default/empty 200.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="result">The service result.</param>
    /// <returns>The HTTP result.</returns>
    internal static IResult ToResult<T>(ReleaseAuthorResult<T> result) => result.Outcome switch
    {
        ReleaseAuthorOutcome.Ok => Results.Json(result.Value),
        ReleaseAuthorOutcome.Created => Results.Json(result.Value, statusCode: StatusCodes.Status201Created),
        ReleaseAuthorOutcome.Deleted => Results.NoContent(),
        ReleaseAuthorOutcome.Unauthorized => Results.Unauthorized(),
        ReleaseAuthorOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),

        // Bare: an unknown, cross-exercise and other-org id must be indistinguishable (XC-001).
        ReleaseAuthorOutcome.NotFound => Results.NotFound(),
        ReleaseAuthorOutcome.Invalid => Problem(result, StatusCodes.Status400BadRequest),
        ReleaseAuthorOutcome.Conflict => Problem(result, StatusCodes.Status409Conflict),

        // Logged by the service; nothing about the failure reaches the client, except the id of a create that committed.
        ReleaseAuthorOutcome.ServerError => ServerError(result.CommittedId),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    private static IResult ServerError(string? committedId)
    {
        if (committedId is null)
        {
            return Results.Problem(statusCode: StatusCodes.Status500InternalServerError);
        }

        var problem = Results.Problem(
            statusCode: StatusCodes.Status500InternalServerError,
            extensions: new Dictionary<string, object?> { [CommittedIdExtension] = committedId });
        return new LocatedResult(problem, $"{ReleasesRoute}/{committedId}");
    }

    private static IResult Problem<T>(ReleaseAuthorResult<T> result, int statusCode) =>
        RefusalProblem(result.Errors, result.Current, statusCode);

    /// <summary>
    /// The one ProblemDetails shape of a press refusal (stories 04 and 05): every message in <c>detail</c> and in the
    /// <c>errors</c> extension, and on a 409 the release as it is now (the author view) in the <c>item</c> extension.
    /// </summary>
    private static IResult RefusalProblem(IReadOnlyList<string> errors, ReleaseAuthorDto? current, int statusCode)
    {
        var extensions = new Dictionary<string, object?> { [ErrorsExtension] = errors };
        if (current is not null)
        {
            extensions[ConflictItemExtension] = current;
        }

        return Results.Problem(detail: string.Join(" ", errors), statusCode: statusCode, extensions: extensions);
    }
}

/// <summary>Executes an inner result after setting the <c>Location</c> header (a 500 that names a committed create).</summary>
/// <param name="inner">The result to execute.</param>
/// <param name="location">The <c>Location</c> header value.</param>
internal sealed class LocatedResult(IResult inner, string location) : IResult
{
    /// <summary>The <c>Location</c> header value.</summary>
    public string Location { get; } = location;

    /// <inheritdoc />
    public Task ExecuteAsync(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        httpContext.Response.Headers.Location = Location;
        return inner.ExecuteAsync(httpContext);
    }
}
