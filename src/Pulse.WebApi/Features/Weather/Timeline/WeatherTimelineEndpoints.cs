namespace Pulse.WebApi.Features.Weather.Timeline;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;

/// <summary>
/// The staff weather timeline routes (weather-source story 05, #756), mapped by <c>MapWeather()</c>:
/// <c>GET /api/weather/timeline?zone=&amp;from=&amp;to=</c> and <c>POST /api/weather/products/{id}/issue-update</c>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Staff only</b>, exactly as <c>InjectEndpoints</c> and the staff content API: both routes behind the SHIPPED
/// <see cref="EngineCockpitStaffAuthorizationFilter"/> (no staff session or unresolved scope → <c>401</c>, so a participant
/// is refused; a staff user not assigned to the exercise → <c>403</c>); the POST also behind
/// <see cref="ChannelContentRoleFilter"/>, so a read-only staff role can GET the timeline but not issue a follow-up.
/// The exercise is never a route, query or body value. No channel gate: like <c>/api/content-items</c>, staff authoring is
/// not a participant surface.
/// </para>
/// <para>
/// <b>Errors are ProblemDetails</b> with a readable <c>detail</c> (the client shows it) and an <c>errors</c> array; the issue-update
/// success is <c>200</c> with the created draft's <c>ChannelContentStaffDto</c> (the frozen story 11 client contract).
/// </para>
/// </remarks>
public static class WeatherTimelineEndpoints
{
    /// <summary>The timeline route.</summary>
    public const string TimelineRoute = "/api/weather/timeline";

    /// <summary>The issue-update route.</summary>
    public const string IssueUpdateRoute = "/api/weather/products/{id:guid}/issue-update";

    /// <summary>The ProblemDetails extension listing every refusal message.</summary>
    public const string ErrorsExtension = "errors";

    /// <summary>Maps the two staff routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapWeatherTimeline(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var staff = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();
        var writers = staff
            .MapGroup(string.Empty)
            .RequireChannelContentWriter();

        staff.MapGet(TimelineRoute, TimelineAsync);
        writers.MapPost(IssueUpdateRoute, IssueUpdateAsync);
        return endpoints;
    }

    private static async Task<IResult> TimelineAsync(
        [FromQuery] string? zone,
        [FromQuery] string? from,
        [FromQuery] string? to,
        [FromServices] WeatherTimelineService timeline,
        CancellationToken cancellationToken) =>
        ToResult(await timeline.GetTimelineAsync(zone, from, to, cancellationToken));

    private static async Task<IResult> IssueUpdateAsync(
        Guid id,
        WeatherIssueUpdateRequest? request,
        [FromServices] WeatherIssueUpdateService helper,
        CancellationToken cancellationToken) =>
        ToResult(await helper.IssueUpdateAsync(id, request, cancellationToken));

    /// <summary>Maps a result onto exactly one status: fail closed, never a default/empty <c>200</c>.</summary>
    private static IResult ToResult<TValue>(WeatherTimelineResult<TValue> result)
        where TValue : class => result.Outcome switch
        {
            WeatherTimelineOutcome.Ok when result.Value is { } value => Results.Json(value),
            WeatherTimelineOutcome.Invalid => Problem(result.Errors, StatusCodes.Status400BadRequest),
            WeatherTimelineOutcome.NotFound => Problem(result.Errors, StatusCodes.Status404NotFound),
            WeatherTimelineOutcome.Conflict => Problem(result.Errors, StatusCodes.Status409Conflict),
            WeatherTimelineOutcome.Unauthorized => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };

    private static IResult Problem(IReadOnlyList<string> errors, int statusCode) =>
        Results.Problem(
            detail: string.Join(" ", errors),
            statusCode: statusCode,
            extensions: new Dictionary<string, object?> { [ErrorsExtension] = errors });
}
