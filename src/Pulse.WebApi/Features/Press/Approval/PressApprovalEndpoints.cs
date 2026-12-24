namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.AspNetCore.Mvc;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Publishing;

/// <summary>
/// The approval routes (press-room story 06, #742). Mapped by <c>PressEndpoints.MapPress</c>, so no <c>Program.cs</c> edit.
/// Participant routes use the press participant session and the press channel switch like stories 04/05; approve and return
/// ride the write group (read-only sessions 403, a paused world refused, the <c>press-confirm</c> rate limit). Staff routes are
/// gated by <see cref="PressStaffFilter"/> and are not channel-gated (a controller configures approval with press off).
/// </summary>
public static class PressApprovalEndpoints
{
    /// <summary>The approver inbox.</summary>
    public const string InboxRoute = "/api/press/approvals";

    /// <summary>One release under review.</summary>
    public const string DetailRoute = "/api/press/approvals/{releaseId:guid}";

    /// <summary>Approve.</summary>
    public const string ApproveRoute = "/api/press/approvals/{releaseId:guid}/approve";

    /// <summary>Return with a note.</summary>
    public const string ReturnRoute = "/api/press/approvals/{releaseId:guid}/return";

    /// <summary>The author org's audit trail of a release.</summary>
    public const string AuthorAuditRoute = "/api/press/releases/{id:guid}/audit";

    /// <summary>The approval settings (GET: controller, planner, evaluator; PUT: controller).</summary>
    public const string SettingsRoute = "/api/press/settings";

    /// <summary>The full audit trail of a release (any assigned staff).</summary>
    public const string StaffAuditRoute = "/api/press/staff/releases/{id:guid}/audit";

    /// <summary>Maps the approval routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapPressApproval(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var participant = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<PressParticipantSessionFilter>()
            .RequireChannelEnabled(ChannelVocabulary.Press);
        participant.MapGet(InboxRoute, InboxAsync);
        participant.MapGet(DetailRoute, DetailAsync);
        participant.MapGet(AuthorAuditRoute, AuthorAuditAsync);

        var writes = participant
            .MapGroup(string.Empty)
            .DenyReadOnlySessions()
            .RefuseWhenWritesPaused();
        writes.MapPost(ApproveRoute, ApproveAsync).RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);
        writes.MapPost(ReturnRoute, ReturnAsync).RequireRateLimiting(PressConfirmRateLimiterPolicy.PolicyName);

        // Story 14: the console reads the settings as any of controller / planner / evaluator; only a controller writes them.
        endpoints.MapGroup(string.Empty).AddEndpointFilter(new PressStaffFilter(PressStaffFilter.SettingsReaderRoles))
            .MapGet(SettingsRoute, GetSettingsAsync);
        endpoints.MapGroup(string.Empty).AddEndpointFilter(new PressStaffFilter(requireController: true))
            .MapPut(SettingsRoute, PutSettingsAsync);

        var staff = endpoints.MapGroup(string.Empty).AddEndpointFilter(new PressStaffFilter(requireController: false));
        staff.MapGet(StaffAuditRoute, StaffAuditAsync);

        return endpoints;
    }

    private static async Task<IResult> InboxAsync(
        HttpContext httpContext, [FromServices] PressApprovalService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.InboxAsync(humanId, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> DetailAsync(
        Guid releaseId, HttpContext httpContext, [FromServices] PressApprovalService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.DetailAsync(humanId, releaseId, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> ApproveAsync(
        Guid releaseId,
        PressApproveRequest? request,
        HttpContext httpContext,
        [FromServices] PressApprovalService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.ApproveAsync(humanId, releaseId, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> ReturnAsync(
        Guid releaseId,
        PressReturnRequest? request,
        HttpContext httpContext,
        [FromServices] PressApprovalService service,
        CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.ReturnAsync(humanId, releaseId, request, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> AuthorAuditAsync(
        Guid id, HttpContext httpContext, [FromServices] PressApprovalService service, CancellationToken cancellationToken) =>
        PressParticipantSession.HumanOf(httpContext) is { } humanId
            ? ToResult(await service.AuthorAuditAsync(humanId, id, cancellationToken))
            : Results.Unauthorized();

    private static async Task<IResult> GetSettingsAsync(
        [FromServices] PressApprovalSettingsService service, CancellationToken cancellationToken) =>
        await service.GetAsync(cancellationToken) is { } settings ? Results.Json(settings) : Results.Unauthorized();

    private static async Task<IResult> PutSettingsAsync(
        PressApprovalSettingsWriteRequest? request,
        HttpContext httpContext,
        [FromServices] PressApprovalSettingsService service,
        CancellationToken cancellationToken)
    {
        if (PressStaffFilter.StaffUserOf(httpContext) is not { } staffUserId)
        {
            return Results.Unauthorized();
        }

        var result = await service.UpdateAsync(staffUserId, request, cancellationToken);
        return result.Outcome switch
        {
            PressSettingsOutcome.Ok => Results.Json(result.Value),
            PressSettingsOutcome.Unauthorized => Results.Unauthorized(),
            PressSettingsOutcome.Invalid => Problem(result.Errors, null, StatusCodes.Status400BadRequest),
            PressSettingsOutcome.Conflict => Problem(result.Errors, result.Value, StatusCodes.Status409Conflict),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> StaffAuditAsync(
        Guid id, [FromServices] PressApprovalService service, CancellationToken cancellationToken) =>
        ToResult(await service.StaffAuditAsync(id, cancellationToken));

    private static IResult ToResult<T>(PressApprovalResult<T> result)
        where T : class => result.Outcome switch
    {
        PressApprovalOutcome.Ok => Results.Json(result.Value),
        PressApprovalOutcome.Unauthorized => Results.Unauthorized(),

        // Bare: an unknown, cross-exercise, never-requested and not-routed id must be indistinguishable (XC-001).
        PressApprovalOutcome.NotFound => Results.NotFound(),
        PressApprovalOutcome.Forbidden => Problem(result.Errors, null, StatusCodes.Status403Forbidden),
        PressApprovalOutcome.Invalid => Problem(result.Errors, null, StatusCodes.Status400BadRequest),
        PressApprovalOutcome.Conflict => Problem(result.Errors, null, StatusCodes.Status409Conflict),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>The story 04/05 refusal shape: every reason in <c>detail</c> and in the <c>errors</c> extension.</summary>
    private static IResult Problem(IReadOnlyList<string> errors, object? item, int statusCode)
    {
        var extensions = new Dictionary<string, object?> { [PressEndpoints.ErrorsExtension] = errors };
        if (item is not null)
        {
            extensions[PressEndpoints.ConflictItemExtension] = item;
        }

        return Results.Problem(detail: string.Join(" ", errors), statusCode: statusCode, extensions: extensions);
    }
}
