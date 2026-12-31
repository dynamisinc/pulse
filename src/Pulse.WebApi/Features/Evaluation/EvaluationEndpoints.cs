namespace Pulse.WebApi.Features.Evaluation;

using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Press.Evaluation;

/// <summary>
/// Evaluation-timeline story 05: the staff-only, read-only timeline route and its registrations, plus evaluator-tools story
/// 02's evaluator-note write (the remarks below). The orchestrator-owned
/// <c>Program.cs</c> calls <see cref="AddEvaluation"/> and <see cref="MapEvaluation"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Gate.</b> <see cref="NoStoreEndpointFilter"/> first (every response, refusals included, is <c>Cache-Control:
/// no-store</c>), then <see cref="PressEvaluatorRoleFilter"/> as is: an evaluator or controller enrolled on the resolved
/// exercise reads; a participant, PIO or shared read-only session gets 403; no session, or a staff session with no
/// resolved exercise (org scope), gets 401; a planner, or staff with no live enrollment on the exercise (an org admin
/// included), gets 403. A refusal carries no row data.
/// </para>
/// <para>
/// <b>Read-only, staff-only (XC-002).</b> No participant route or SignalR message is added or changed; the response is a
/// staff DTO (wall clock, acting humans, the original text of taken-down and retracted content).
/// </para>
/// <para>
/// <b>Evaluator notes (evaluator-tools story 02).</b> <c>POST /api/evaluation/notes</c> sits behind
/// <see cref="NoStoreEndpointFilter"/> and its own <see cref="EvaluatorNoteWriterRoleFilter"/> (evaluators only; the
/// timeline gate admits controllers, so it is not reused). The body is read inside the handler, after the gate, so a
/// refused caller gets <c>401</c>/<c>403</c>, never a binding <c>400</c>. The timeline includes <c>note</c> rows only for a
/// caller <see cref="EvaluatorNotePolicy.MayRead"/> admits. No route updates or deletes a note; no SignalR message or
/// telemetry event carries one.
/// </para>
/// </remarks>
public static class EvaluationEndpoints
{
    /// <summary>The timeline route.</summary>
    public const string TimelineRoute = "/api/evaluation/timeline";

    /// <summary>The evaluator-note write route (evaluator-tools story 02).</summary>
    public const string NotesRoute = "/api/evaluation/notes";

    /// <summary>The largest note request body, in bytes; a bigger one is refused with <c>413</c> while it is read.</summary>
    public const int MaxNoteRequestBodyBytes = 16 * 1024;

    /// <summary>Registers the timeline read model, the evaluator-note writer and the exercise facts reader they share.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddEvaluation(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<TimelineService>();
        services.TryAddScoped<EvaluatorNoteService>();
        return services;
    }

    /// <summary>
    /// Maps <c>GET /api/evaluation/timeline</c> behind the no-store filter and the evaluator role gate, and
    /// <c>POST /api/evaluation/notes</c> behind the no-store filter and the evaluator-only note gate.
    /// </summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapEvaluation(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter<PressEvaluatorRoleFilter>()
            .MapGet(TimelineRoute, GetTimelineAsync);

        endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter<EvaluatorNoteWriterRoleFilter>()
            .MapPost(NotesRoute, CreateNoteAsync)
            .WithMetadata(new RequestSizeLimitAttribute(MaxNoteRequestBodyBytes));
        return endpoints;
    }

    private static async Task<IResult> CreateNoteAsync(
        HttpContext httpContext, [FromServices] EvaluatorNoteService service, CancellationToken cancellationToken)
    {
        // The gate resolved (and memoized) the caller; the author is the server-issued staff session's person, never a body value.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var request = await ReadNoteBodyAsync(httpContext, cancellationToken);

        var result = await service.CreateAsync(request, caller.PersonId, cancellationToken);
        return result.Outcome switch
        {
            EvaluatorNoteOutcome.Created when result.Row is { } row => Results.Json(row, statusCode: StatusCodes.Status201Created),
            EvaluatorNoteOutcome.Invalid => Results.Problem(
                detail: result.Error, statusCode: StatusCodes.Status400BadRequest, title: "Invalid note"),

            // The same bare 404 for a missing post and another exercise's post (COR-001).
            EvaluatorNoteOutcome.PostNotFound or EvaluatorNoteOutcome.ExerciseNotFound => Results.NotFound(),
            EvaluatorNoteOutcome.ScopeUnresolved => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Reads the note body inside the handler, after the gate (the <c>PortalConfigEndpoints</c> pattern). A missing,
    /// non-JSON or malformed body is <c>null</c> (a 400); an oversized one still surfaces as the server's <c>413</c>.
    /// </summary>
    private static async Task<EvaluatorNoteRequest?> ReadNoteBodyAsync(HttpContext httpContext, CancellationToken cancellationToken)
    {
        if (!httpContext.Request.HasJsonContentType())
        {
            return null;
        }

        try
        {
            return await httpContext.Request.ReadFromJsonAsync<EvaluatorNoteRequest>(cancellationToken);
        }
        catch (Exception ex) when (ex is JsonException
            or InvalidOperationException { InnerException: ArgumentException }
            or BadHttpRequestException { StatusCode: not StatusCodes.Status413PayloadTooLarge })
        {
            return null;
        }
    }

    private static async Task<IResult> GetTimelineAsync(
        HttpContext httpContext, [FromServices] TimelineService service, CancellationToken cancellationToken)
    {
        if (!TimelineQuery.TryParse(httpContext.Request.Query, out var query, out var error))
        {
            return Results.Problem(detail: error, statusCode: StatusCodes.Status400BadRequest, title: "Invalid timeline query");
        }

        // Note rows only for a caller the note policy admits (evaluators); the gate above already resolved the caller.
        var caller = await ExerciseCallerRole.ResolveAsync(httpContext);
        var result = await service.ReadAsync(query, EvaluatorNotePolicy.MayRead(caller), cancellationToken);
        return result.Outcome switch
        {
            TimelineOutcome.Ok when result.Page is { } page => Results.Json(page),
            TimelineOutcome.ScopeUnresolved => Results.Unauthorized(),
            TimelineOutcome.NotFound => Results.NotFound(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}
