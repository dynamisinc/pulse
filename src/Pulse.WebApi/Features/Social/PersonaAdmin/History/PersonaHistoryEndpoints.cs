namespace Pulse.WebApi.Features.Social.PersonaAdmin.History;

using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The persona history routes (persona-management 04, #56), STAFF world, mapped onto the persona admin groups by
/// <see cref="PersonaAdminEndpoints.MapPersonaAdminEndpoints"/> (no <c>Program.cs</c> line):
/// <list type="bullet">
///   <item><c>POST /api/staff/personas/{personaId:guid}/history</c> — add backdated setup posts, all or nothing (201 with
///   the staff post DTOs). Writable group: an assigned, non-read-only planner or controller.</item>
///   <item><c>GET /api/staff/personas/{personaId:guid}/history</c> — the persona's setup posts, newest first (200). Planner
///   or controller.</item>
///   <item><c>DELETE /api/staff/personas/{personaId:guid}/history/{postId:guid}</c> — remove one of the persona's setup
///   posts (soft delete, no live push; 204). Writable group: planners may remove history (the live take-down stays
///   controller-only).</item>
///   <item><c>POST /api/staff/personas/{personaId:guid}/history/generate</c> — AI drafts, nothing saved (200). Writable
///   group, plus the per-staff-user <see cref="PersonaHistoryGenerateRateLimiterPolicy"/>.</item>
/// </list>
/// </summary>
/// <remarks>
/// <para>
/// <b>Statuses.</b> 400 (plain JSON string) for an invalid body or item (an item refusal names the item, 1-based);
/// 404 (bare) for an unknown or another exercise's persona, and on delete for any post that is not a live setup post of
/// that persona in this exercise; 409 (plain JSON string) outside build/staged or for an archived persona (add and
/// generate only: an archived persona's history may be removed); 415 unless the body is JSON; 401 when the session
/// carries no staff user id (fail closed: the acting human is always recorded); 503 (plain JSON string) when AI
/// generation is not set up or the provider failed; 429 when generating too fast.
/// </para>
/// <para>
/// <b>Telemetry.</b> Each added post writes its one XC-004 <c>post</c> event server-side (scenario time = the backdated
/// instant). The console emits <c>steering_action</c> <c>persona_history_add</c>. Drafts write nothing.
/// </para>
/// </remarks>
public static class PersonaHistoryEndpoints
{
    /// <summary>The add / list route.</summary>
    public const string HistoryRoute = "/api/staff/personas/{personaId:guid}/history";

    /// <summary>The remove-one-history-post route.</summary>
    public const string HistoryPostRoute = "/api/staff/personas/{personaId:guid}/history/{postId:guid}";

    /// <summary>The draft generation route.</summary>
    public const string GenerateRoute = "/api/staff/personas/{personaId:guid}/history/generate";

    /// <summary>
    /// The largest add body read: 50 items of up to 2,000 characters (three UTF-8 bytes each in a non-Latin script) plus
    /// JSON overhead fit well inside it.
    /// </summary>
    public const int MaxAddBodyBytes = 512 * 1024;

    /// <summary>Registers the history and draft services and the generate rate-limit policy. Idempotent.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddPersonaHistory(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        // Idempotent as a whole: AddPolicy throws on a duplicate policy name.
        if (services.Any(descriptor => descriptor.ServiceType == typeof(PersonaHistoryService)))
        {
            return services;
        }

        services.TryAddSingleton(TimeProvider.System);
        services.TryAddScoped<PersonaHistoryService>();
        services.TryAddScoped<PersonaHistoryDraftService>();

        // AddRateLimiter is additive across slices; enforcement is the single app.UseRateLimiter() in Program.cs.
        services.AddRateLimiter(options =>
            options.AddPolicy<string, PersonaHistoryGenerateRateLimiterPolicy>(PersonaHistoryGenerateRateLimiterPolicy.PolicyName));

        return services;
    }

    /// <summary>Maps the four history routes onto the persona admin groups.</summary>
    /// <param name="personaEditors">The staff + planner-or-controller group (reads).</param>
    /// <param name="writable">The same group with read-only sessions denied (writes).</param>
    public static void MapPersonaHistoryEndpoints(RouteGroupBuilder personaEditors, RouteGroupBuilder writable)
    {
        ArgumentNullException.ThrowIfNull(personaEditors);
        ArgumentNullException.ThrowIfNull(writable);

        personaEditors.MapGet(HistoryRoute, ListHistoryAsync);
        writable.MapPost(HistoryRoute, AddHistoryAsync);
        writable.MapDelete(HistoryPostRoute, DeleteHistoryPostAsync);
        writable.MapPost(GenerateRoute, GenerateDraftsAsync)
            .RequireRateLimiting(PersonaHistoryGenerateRateLimiterPolicy.PolicyName);
    }

    /// <summary>Adds backdated history (all or nothing). The gates have authorized the caller; the body is read now.</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="request">The request.</param>
    /// <param name="user">The server-resolved session principal (the acting staff user).</param>
    /// <param name="service">The history service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>201, 400, 401, 404, 409 or 415.</returns>
    internal static async Task<IResult> AddHistoryAsync(
        Guid personaId,
        HttpRequest request,
        ClaimsPrincipal user,
        [FromServices] PersonaHistoryService service,
        CancellationToken cancellationToken)
    {
        if (SessionPrincipal.Read(user)?.StaffUserId is not { } staffUserId || staffUserId == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        if (!PersonaAdminEndpoints.HasAcceptedContentType(request))
        {
            return Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType);
        }

        var body = await PersonaAdminEndpoints.ReadBodyAsync(request, MaxAddBodyBytes, cancellationToken);
        if (body.TooLarge)
        {
            return Results.BadRequest(PersonaHistoryMessages.BodyTooLarge);
        }

        IReadOnlyList<PersonaHistoryItem>? items;
        string? error;
        bool confirmed;
        try
        {
            using var document = JsonDocument.Parse(body.Bytes);
            if (!PersonaHistoryRequestParser.TryParseAdd(document.RootElement, out items, out error))
            {
                return Results.BadRequest(error);
            }

            confirmed = document.RootElement.TryGetProperty("confirmParticipantAccount", out var flag)
                && flag.ValueKind == JsonValueKind.True;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            // Malformed JSON or invalid UTF-8 / UTF-16 (as the persona PATCH); the exception text is never echoed.
            return Results.BadRequest(PersonaHistoryMessages.AddBodyInvalid);
        }

        var result = await service.AddAsync(personaId, items, staffUserId, confirmed, cancellationToken);
        return result.Outcome switch
        {
            PersonaHistoryOutcome.Ok => Results.Json(result.Posts, statusCode: StatusCodes.Status201Created),
            _ => Refusal(result.Outcome, result.Error),
        };
    }

    /// <summary>Removes one of the persona's setup posts (soft delete, no live push).</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="postId">The history post (route).</param>
    /// <param name="user">The server-resolved session principal (the acting staff user).</param>
    /// <param name="service">The history service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>204, 401, 404 or 409.</returns>
    internal static async Task<IResult> DeleteHistoryPostAsync(
        Guid personaId,
        Guid postId,
        ClaimsPrincipal user,
        [FromServices] PersonaHistoryService service,
        CancellationToken cancellationToken)
    {
        if (SessionPrincipal.Read(user)?.StaffUserId is not { } staffUserId || staffUserId == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        var result = await service.DeleteAsync(personaId, postId, staffUserId, cancellationToken);
        return result.Outcome == PersonaHistoryOutcome.Ok
            ? Results.NoContent()
            : Refusal(result.Outcome, result.Error);
    }

    /// <summary>Lists the persona's setup posts, newest first.</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="service">The history service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 401 or 404.</returns>
    internal static async Task<IResult> ListHistoryAsync(
        Guid personaId,
        [FromServices] PersonaHistoryService service,
        CancellationToken cancellationToken)
    {
        var result = await service.ListAsync(personaId, cancellationToken);
        return result.Outcome == PersonaHistoryOutcome.Ok
            ? Results.Ok(result.Posts)
            : Refusal(result.Outcome, result.Error);
    }

    /// <summary>Generates drafts; nothing is saved.</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="request">The request.</param>
    /// <param name="service">The draft service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 400, 401, 404, 409, 415 or 503.</returns>
    internal static async Task<IResult> GenerateDraftsAsync(
        Guid personaId,
        HttpRequest request,
        [FromServices] PersonaHistoryDraftService service,
        CancellationToken cancellationToken)
    {
        if (!PersonaAdminEndpoints.HasAcceptedContentType(request))
        {
            return Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType);
        }

        var body = await PersonaAdminEndpoints.ReadBodyAsync(request, cancellationToken);
        if (body.TooLarge)
        {
            return Results.BadRequest(PersonaHistoryMessages.BodyTooLarge);
        }

        PersonaHistoryGenerateRequest? generate;
        string? error;
        try
        {
            using var document = JsonDocument.Parse(body.Bytes);
            if (!PersonaHistoryRequestParser.TryParseGenerate(document.RootElement, out generate, out error))
            {
                return Results.BadRequest(error);
            }
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            return Results.BadRequest(PersonaHistoryMessages.GenerateBodyInvalid);
        }

        var result = await service.GenerateAsync(personaId, generate, cancellationToken);
        return result.Outcome == PersonaHistoryOutcome.Ok
            ? Results.Ok(result.Response)
            : Refusal(result.Outcome, result.Error);
    }

    /// <summary>Maps a refusal outcome to its status. Unknown and cross-exercise personas are the same bare 404.</summary>
    private static IResult Refusal(PersonaHistoryOutcome outcome, string? error) => outcome switch
    {
        PersonaHistoryOutcome.Invalid => Results.BadRequest(error),
        PersonaHistoryOutcome.NotFound => Results.NotFound(),
        PersonaHistoryOutcome.Conflict => Results.Conflict(error),
        PersonaHistoryOutcome.Unavailable => Results.Json(error, statusCode: StatusCodes.Status503ServiceUnavailable),
        PersonaHistoryOutcome.ScopeUnresolved => Results.Unauthorized(),

        // Unreachable. Fail closed rather than fall through to a success.
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}
