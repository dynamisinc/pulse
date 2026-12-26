namespace Pulse.WebApi.Features.Evaluation;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Evaluation;

/// <summary>
/// Evaluation-timeline story 05: the staff-only, read-only timeline route and its registrations. The orchestrator-owned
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
/// </remarks>
public static class EvaluationEndpoints
{
    /// <summary>The timeline route.</summary>
    public const string TimelineRoute = "/api/evaluation/timeline";

    /// <summary>Registers the timeline read model and the exercise facts reader it shares.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddEvaluation(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<TimelineService>();
        return services;
    }

    /// <summary>Maps <c>GET /api/evaluation/timeline</c> behind the no-store filter and the evaluator role gate.</summary>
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
        return endpoints;
    }

    private static async Task<IResult> GetTimelineAsync(
        HttpContext httpContext, [FromServices] TimelineService service, CancellationToken cancellationToken)
    {
        if (!TimelineQuery.TryParse(httpContext.Request.Query, out var query, out var error))
        {
            return Results.Problem(detail: error, statusCode: StatusCodes.Status400BadRequest, title: "Invalid timeline query");
        }

        var result = await service.ReadAsync(query!, cancellationToken);
        return result.Outcome switch
        {
            TimelineOutcome.Ok when result.Page is { } page => Results.Json(page),
            TimelineOutcome.ScopeUnresolved => Results.Unauthorized(),
            TimelineOutcome.NotFound => Results.NotFound(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}
