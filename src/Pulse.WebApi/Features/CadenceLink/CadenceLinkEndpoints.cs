namespace Pulse.WebApi.Features.CadenceLink;

using System.Collections.Generic;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Injects;

/// <summary>
/// The Cadence connection (#529): the console's routes for the exercise's key, and the routes Cadence calls with it.
/// </summary>
public static class CadenceLinkEndpoints
{
    /// <summary>The console's route for the key.</summary>
    public const string StaffRoute = "/api/staff/cadence-link";

    /// <summary>Registers the services. The run sheet and its import must be registered too.</summary>
    /// <param name="services">The services.</param>
    /// <param name="configuration">The configuration that holds the switch.</param>
    /// <returns>The services.</returns>
    public static IServiceCollection AddCadenceLink(this IServiceCollection services, IConfiguration configuration)
    {
        ArgumentNullException.ThrowIfNull(services);
        ArgumentNullException.ThrowIfNull(configuration);

        services.Configure<CadenceLinkOptions>(configuration.GetSection(CadenceLinkOptions.SectionName));
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddScoped<ExerciseFactsReader>();
        services.TryAddScoped<CadenceLinkService>();
        services.TryAddScoped<CadencePushService>();
        return services;
    }

    /// <summary>
    /// Signs in Cadence's requests. Call it after session authentication and before organization resolution (see
    /// <see cref="CadenceLinkMiddleware"/>).
    /// </summary>
    /// <param name="app">The application.</param>
    /// <returns>The application.</returns>
    public static IApplicationBuilder UseCadenceLink(this IApplicationBuilder app) => app.UseMiddleware<CadenceLinkMiddleware>();

    /// <summary>Maps the routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The route builder.</returns>
    public static IEndpointRouteBuilder MapCadenceLink(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Controllers only: a key can fire, so making one takes the role that fires.
        var staff = endpoints.MapGroup(StaffRoute)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .AddEndpointFilter<EngineCockpitControllerRoleFilter>();
        staff.MapGet(string.Empty, GetStatusAsync);
        staff.MapPost(string.Empty, CreateAsync);
        staff.MapDelete(string.Empty, RevokeAsync);

        // The controller check runs on every call, for the person who made the key.
        var cadence = endpoints.MapGroup(CadenceLinkMiddleware.RoutePrefix.Value!)
            .AddEndpointFilter(RequireKeyAsync)
            .AddEndpointFilter<EngineCockpitControllerRoleFilter>();
        cadence.MapGet(string.Empty, GetExerciseAsync);
        cadence.MapPost("/injects", PushAsync);
        cadence.MapPost("/fire", FireAsync).RequireRateLimiting(InjectFireRateLimiterPolicy.PolicyName);

        return endpoints;
    }

    // A signed-in staff member has no business here without a key, whatever their role.
    private static async ValueTask<object?> RequireKeyAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next) =>
        context.HttpContext.GetCadenceLinkCaller() is null ? Results.Unauthorized() : await next(context);

    private static async Task<IResult> GetStatusAsync(
        CadenceLinkService service,
        IOptionsSnapshot<CadenceLinkOptions> options,
        CancellationToken cancellationToken) =>
        !options.Value.Enabled
            ? Results.Json(new CadenceLinkStatusDto { Enabled = false, Linked = false })
            : await service.GetStatusAsync(cancellationToken) is { } status ? Results.Json(status) : Results.Unauthorized();

    private static async Task<IResult> CreateAsync(
        CadenceLinkService service,
        IOptionsSnapshot<CadenceLinkOptions> options,
        CancellationToken cancellationToken)
    {
        if (!options.Value.Enabled)
        {
            return Results.NotFound();
        }

        if (await service.CreateAsync(cancellationToken) is not { } outcome)
        {
            return Results.Unauthorized();
        }

        return outcome.Key is { } key
            ? Results.Json(key)
            : Results.Problem(
                detail: "Someone else changed the connection at the same moment. Check it and try again.",
                statusCode: StatusCodes.Status409Conflict);
    }

    // Works with the switch off, so a key can always be withdrawn.
    private static async Task<IResult> RevokeAsync(CadenceLinkService service, CancellationToken cancellationToken) =>
        await service.RevokeAsync(cancellationToken) ? Results.NoContent() : Results.Unauthorized();

    private static async Task<IResult> GetExerciseAsync(
        IExerciseContext exerciseContext,
        ExerciseFactsReader facts,
        CancellationToken cancellationToken) =>
        await facts.GetAsync(exerciseContext.CurrentExerciseId ?? Guid.Empty, cancellationToken) is { } exercise
            ? Results.Json(new CadenceLinkedExerciseDto { ExerciseName = exercise.Name })
            : Results.Unauthorized();

    private static async Task<IResult> PushAsync(
        CadencePushRequest? request,
        CadencePushService service,
        CancellationToken cancellationToken)
    {
        var result = await service.PushAsync(request?.Injects, cancellationToken);
        return result.Outcome switch
        {
            InjectOutcome.Ok when result.Value is { } value => Results.Json(value),
            InjectOutcome.Invalid => Results.Problem(detail: result.Message, statusCode: StatusCodes.Status400BadRequest),
            InjectOutcome.Conflict => Results.Problem(detail: result.Message, statusCode: StatusCodes.Status409Conflict),
            _ => Results.Unauthorized(),
        };
    }

    private static async Task<IResult> FireAsync(
        CadenceInjectRequest? request,
        CadencePushService service,
        CancellationToken cancellationToken)
    {
        if (request is null)
        {
            return Results.Problem(detail: "Send the inject to fire.", statusCode: StatusCodes.Status400BadRequest);
        }

        var outcome = await service.FireAsync(request, cancellationToken);
        if (outcome.Result is { } result)
        {
            return Results.Json(result);
        }

        return outcome.RefusalCode is { } code
            ? Results.Problem(
                detail: outcome.RefusalMessage,
                statusCode: code == CadenceFireRefusals.Invalid ? StatusCodes.Status400BadRequest : StatusCodes.Status409Conflict,
                extensions: new Dictionary<string, object?> { [CadenceFireRefusals.CodeExtension] = code })
            : Results.Unauthorized();
    }
}
