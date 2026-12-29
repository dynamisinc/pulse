namespace Pulse.WebApi.Features.DirectMessages;

using Microsoft.AspNetCore.Mvc;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.SharedAccess;

/// <summary>
/// The participant direct-message routes (story 01), all under <c>/api/dms</c>:
/// <list type="bullet">
///   <item><c>GET /api/dms/conversations</c> — the caller's conversations.</item>
///   <item><c>GET /api/dms/conversations/{id}/messages?before=&amp;limit=</c> — one page of a conversation.</item>
///   <item><c>POST /api/dms/messages</c> <c>{recipientPersonaId, body, clientMessageId}</c> — send.</item>
///   <item><c>POST /api/dms/conversations/{id}/read</c> <c>{upToSequence}</c> — move the read marker (204).</item>
/// </list>
/// </summary>
/// <remarks>
/// <para>
/// <b>Gate order on every route</b> (the press-room precedent: who may use the surface is answered before whether it is
/// switched on): <c>DenyReadOnlySessions()</c> (403, COR-015) → <see cref="DmIdentityFilter"/> (401 unresolved scope, 403
/// for a staff, observer or persona-less session) → <see cref="DirectMessagesEnabledFilter"/> (404 while
/// <c>DirectMessages:Enabled</c> is off) → the writes' <c>RefuseWhenWritesPaused()</c> (409 while paused or frozen) → the
/// handler. The lifecycle gate covers <c>/api/dms</c> like the post routes.
/// </para>
/// <para>
/// <b>Writes.</b> Both POSTs are participant sim writes: request-size capped and rate limited per session
/// (<see cref="DmRateLimiterPolicy"/>; the send and the read marker have separate buckets). Marking read is held while
/// paused like every other participant write (no ruling exempts it, as one exempts the personal pin).
/// </para>
/// </remarks>
public static class DmEndpoints
{
    /// <summary>The route prefix of every participant DM route (lifecycle-gated).</summary>
    public const string RoutePrefix = "/api/dms";

    /// <summary>The largest accepted request body on a DM write (a 1,000-code-point body plus JSON overhead fits easily).</summary>
    public const long MaxRequestBodyBytes = 16 * 1024;

    /// <summary>Maps the participant routes onto <paramref name="endpoints"/>.</summary>
    /// <param name="endpoints">The endpoint route builder.</param>
    /// <returns><paramref name="endpoints"/>, for chaining.</returns>
    public static IEndpointRouteBuilder MapParticipantDmEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var group = endpoints.MapGroup(RoutePrefix)
            .DenyReadOnlySessions()
            .AddEndpointFilter<RouteGroupBuilder, DmIdentityFilter>()
            .AddEndpointFilter<RouteGroupBuilder, DirectMessagesEnabledFilter>();

        group.MapGet("/conversations", ListConversationsAsync);
        group.MapGet("/conversations/{conversationId:guid}/messages", ReadMessagesAsync);

        group.MapPost("/messages", SendAsync)
            .RefuseWhenWritesPaused()
            .RequireRateLimiting(DmRateLimiterPolicy.PolicyName)
            .WithMetadata(new RequestSizeLimitAttribute(MaxRequestBodyBytes));

        group.MapPost("/conversations/{conversationId:guid}/read", MarkReadAsync)
            .RefuseWhenWritesPaused()
            .RequireRateLimiting(DmRateLimiterPolicy.MarkReadPolicyName)
            .WithMetadata(new RequestSizeLimitAttribute(MaxRequestBodyBytes));

        return endpoints;
    }

    private static async Task<IResult> ListConversationsAsync(
        IDmIdentityResolver resolver, DmReadService readService, CancellationToken cancellationToken)
    {
        var identities = await resolver.ResolveAsync(cancellationToken);
        if (Refusal(identities) is { } refusal)
        {
            return refusal;
        }

        return Results.Ok(await readService.ListConversationsAsync(identities, cancellationToken));
    }

    private static async Task<IResult> ReadMessagesAsync(
        Guid conversationId,
        long? before,
        int? limit,
        IDmIdentityResolver resolver,
        DmReadService readService,
        CancellationToken cancellationToken)
    {
        var identities = await resolver.ResolveAsync(cancellationToken);
        if (Refusal(identities) is { } refusal)
        {
            return refusal;
        }

        var result = await readService.ReadMessagesAsync(conversationId, before, limit, identities, cancellationToken);
        return result.Outcome switch
        {
            DmReadOutcome.Ok => Results.Ok(result.Value),
            DmReadOutcome.NotFound => Results.NotFound(),
            DmReadOutcome.Invalid => Results.BadRequest(new DmErrorDto { Error = result.Error! }),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> SendAsync(
        SendDmRequest? request,
        IDmIdentityResolver resolver,
        DmMessageWriter writer,
        CancellationToken cancellationToken)
    {
        var identities = await resolver.ResolveAsync(cancellationToken);
        if (Refusal(identities) is { } refusal)
        {
            return refusal;
        }

        if (request is null)
        {
            return Results.BadRequest(new DmErrorDto { Error = "A request body is required." });
        }

        // Sender, origin and acting human come from the session, never the body (today: the one session persona).
        var self = identities.Identities[0];
        var result = await writer.SendAsync(
            new DmSendCommand(
                identities.ExerciseId,
                self.PersonaId,
                request.RecipientPersonaId,
                request.Body,
                request.ClientMessageId,
                self.Origin,
                self.ActingHumanId,
                self.SessionId),
            cancellationToken);

        return result.Outcome switch
        {
            // A retry answers exactly like the first send, so a client cannot tell them apart (idempotent).
            DmSendOutcome.Created or DmSendOutcome.Replayed =>
                Results.Ok(ParticipantDmMessageDto.FromMessage(result.Message!, identities)),
            DmSendOutcome.Invalid => Results.BadRequest(new DmErrorDto { Error = result.Error! }),
            DmSendOutcome.ScopeUnresolved => Results.Unauthorized(),

            // The key names a message that was removed: refuse with the house 409 {reason} shape (as a held world or a
            // closed edit window is refused), never replay the removed body.
            DmSendOutcome.Removed => Results.Json(
                new DmRefusalDto { Reason = DmRefusalDto.MessageRemovedReason },
                statusCode: StatusCodes.Status409Conflict),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> MarkReadAsync(
        Guid conversationId,
        MarkDmReadRequest? request,
        IDmIdentityResolver resolver,
        DmReadService readService,
        CancellationToken cancellationToken)
    {
        var identities = await resolver.ResolveAsync(cancellationToken);
        if (Refusal(identities) is { } refusal)
        {
            return refusal;
        }

        var result = await readService.MarkReadAsync(conversationId, request?.UpToSequence, identities, cancellationToken);
        return result.Outcome switch
        {
            DmReadOutcome.Ok => Results.NoContent(),
            DmReadOutcome.NotFound => Results.NotFound(),
            DmReadOutcome.Invalid => Results.BadRequest(new DmErrorDto { Error = result.Error! }),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>The fail-closed answer for a caller without identities (the filter already refused; this is depth).</summary>
    /// <param name="identities">The resolution.</param>
    /// <returns>401/403, or <c>null</c> when the caller has identities.</returns>
    internal static IResult? Refusal(DmIdentityResolution identities) => identities.Outcome switch
    {
        DmIdentityOutcome.Resolved when identities.Identities.Count > 0 => null,
        DmIdentityOutcome.ScopeUnresolved => Results.Unauthorized(),
        _ => Results.StatusCode(StatusCodes.Status403Forbidden),
    };
}

/// <summary>
/// Refuses a caller with no DM identity before the handler: 401 when no exercise scope is resolved, 403 for a staff,
/// read-only/observer or persona-less session (story 01). Applied to the whole participant group.
/// </summary>
public sealed class DmIdentityFilter : IEndpointFilter
{
    private readonly IDmIdentityResolver _resolver;

    /// <summary>Creates the filter.</summary>
    /// <param name="resolver">The request's identity resolver (memoized, so the handler reuses this lookup).</param>
    public DmIdentityFilter(IDmIdentityResolver resolver)
    {
        ArgumentNullException.ThrowIfNull(resolver);
        _resolver = resolver;
    }

    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var identities = await _resolver.ResolveAsync(context.HttpContext.RequestAborted);
        return DmEndpoints.Refusal(identities) ?? await next(context);
    }
}
