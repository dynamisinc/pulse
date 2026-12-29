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
using Pulse.WebApi.Features.Evaluation;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Injects;

/// <summary>
/// The Cadence connection (#529): the console's routes for the exercise's key, and the routes Cadence calls with it.
/// </summary>
public static class CadenceLinkEndpoints
{
    /// <summary>The console's route for the key.</summary>
    public const string StaffRoute = "/api/staff/cadence-link";

    /// <summary>The route the browser exchanges a sign-on code at. Pre-auth: the code is the credential.</summary>
    public const string SignOnRoute = "/api/auth/staff/cadence";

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
        services.TryAddScoped<CadenceResponseService>();
        services.TryAddScoped<CadencePauseService>();
        services.TryAddScoped<TimelineService>();

        services.Configure<CadenceSignOnOptions>(configuration.GetSection(CadenceSignOnOptions.SectionName));
        services.TryAddSingleton<JoinUrlBuilder>();
        services.TryAddSingleton<CadenceStatementReader>();
        services.TryAddScoped<CadenceSignOnService>();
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
        cadence.MapPost("/pause", SetPausedAsync);
        cadence.MapGet("/responses", GetResponsesAsync).AddEndpointFilter<NoStoreEndpointFilter>();
        cadence.MapGet("/timeline", GetTimelineAsync).AddEndpointFilter<NoStoreEndpointFilter>();
        cadence.MapPost("/sign-on", IssueSignOnAsync).AddEndpointFilter<NoStoreEndpointFilter>();

        endpoints.MapPost(SignOnRoute, RedeemSignOnAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .RequireRateLimiting(StaffAuthEndpoints.StaffLoginRateLimitPolicy)
            .WithLoginBodyLimit()
            .AllowAnonymousPreAuth();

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

    private static async Task<IResult> GetResponsesAsync(CadenceResponseService service, CancellationToken cancellationToken) =>
        await service.GetAsync(cancellationToken) is { } responses ? Results.Json(responses) : Results.Unauthorized();

    private static async Task<IResult> GetTimelineAsync(
        HttpContext context, TimelineService service, CancellationToken cancellationToken)
    {
        // Staff can search and filter, but those look at withdrawn text as well: a row that matches would give it away.
        if (context.Request.Query.Keys.Any(key => key is not ("limit" or "before")))
        {
            return Results.Problem(
                detail: "Only limit and before can be used here.", statusCode: StatusCodes.Status400BadRequest, title: "Invalid timeline query");
        }

        if (!TimelineQuery.TryParse(context.Request.Query, out var query, out var error))
        {
            return Results.Problem(detail: error, statusCode: StatusCodes.Status400BadRequest, title: "Invalid timeline query");
        }

        return (await service.ReadAsync(query, cancellationToken)).Page is { } page
            ? Results.Json(CadenceTimelineMapper.ToDto(page))
            : Results.Unauthorized();
    }

    private static async Task<IResult> IssueSignOnAsync(
        CadenceSignOnRequest? request,
        HttpContext context,
        IExerciseContext exerciseContext,
        CadenceStatementReader reader,
        CadenceSignOnService service,
        IOptionsSnapshot<CadenceSignOnOptions> options,
        CancellationToken cancellationToken)
    {
        var exerciseId = exerciseContext.CurrentExerciseId ?? Guid.Empty;
        if (!options.Value.Enabled)
        {
            await service.RecordRefusalAsync(exerciseId, CadenceSignOnRefusals.Off, cancellationToken);
            return Refuse(CadenceSignOnRefusals.Off);
        }

        var key = context.Request.Headers[CadenceLinkMiddleware.KeyHeaderName].ToString().Trim();
        if (await reader.ReadAsync(request?.Statement, key) is not { } statement)
        {
            await service.RecordRefusalAsync(exerciseId, CadenceSignOnRefusals.BadStatement, cancellationToken);
            return Refuse(CadenceSignOnRefusals.BadStatement);
        }

        var outcome = await service.IssueAsync(exerciseId, statement, cancellationToken);
        return outcome.Url is { } url
            ? Results.Json(new CadenceSignOnDto { Url = url })
            : Refuse(outcome.Refusal ?? CadenceSignOnRefusals.BadStatement);

        static IResult Refuse(string code) => Results.Problem(
            detail: CadenceSignOnRefusals.MessageFor(code),
            statusCode: StatusCodes.Status409Conflict,
            extensions: new Dictionary<string, object?> { [CadenceFireRefusals.CodeExtension] = code });
    }

    // One empty 401 for every refusal, as for every sign-in.
    private static async Task<IResult> RedeemSignOnAsync(
        CadenceSignOnCodeRequest? request,
        CadenceSignOnService service,
        CancellationToken cancellationToken) =>
        await service.RedeemAsync(request?.Code, cancellationToken) is { } session
            ? Results.Ok(StaffLoginResponseDto.From(session.Issued, session.IsLead))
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

    private static async Task<IResult> SetPausedAsync(
        CadencePauseRequest? request,
        HttpContext context,
        CadencePauseService service,
        CancellationToken cancellationToken)
    {
        if (request?.Paused is not { } paused)
        {
            return Results.Problem(detail: "Say whether Cadence is paused.", statusCode: StatusCodes.Status400BadRequest);
        }

        if (context.GetCadenceLinkCaller() is not { } caller)
        {
            return Results.Unauthorized();
        }

        var outcome = await service.SetAsync(paused, caller.StaffUserId, cancellationToken);
        if (outcome.State is { } state)
        {
            return Results.Json(state);
        }

        return outcome.RefusalCode is { } code
            ? Results.Problem(
                detail: outcome.RefusalMessage,
                statusCode: StatusCodes.Status409Conflict,
                extensions: new Dictionary<string, object?> { [CadenceFireRefusals.CodeExtension] = code })
            : Results.Unauthorized();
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
