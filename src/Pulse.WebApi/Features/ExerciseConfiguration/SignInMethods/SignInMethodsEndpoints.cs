namespace Pulse.WebApi.Features.ExerciseConfiguration.SignInMethods;

using Microsoft.AspNetCore.Mvc;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.ExerciseResolution;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// The per-exercise participant sign-in methods (identity-auth-roles/22, #577): the planner's setting, and the pre-auth
/// read the participant sign-in page uses to leave out a form that is switched off.
/// </summary>
public static class SignInMethodsEndpoints
{
    /// <summary>The staff setting (read: any assigned staff; write: planner).</summary>
    public const string StaffRoute = "/api/staff/sign-in-methods";

    /// <summary>The pre-auth read for the participant sign-in page.</summary>
    public const string ParticipantRoute = "/api/auth/participant/methods";

    /// <summary>The 409 body when the last method would be switched off.</summary>
    public const string LastMethodMessage =
        "This exercise has participants, so at least one sign-in method must stay on.";

    /// <summary>Registers the service.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddSignInMethods(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        return services.AddScoped<SignInMethodsService>();
    }

    /// <summary>Maps the three routes.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapSignInMethodsEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(StaffRoute, GetAsync)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        endpoints.MapPut(StaffRoute, UpdateAsync)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOnly);

        // PRE-AUTH (PreAuthAllowlist): the sign-in page asks before anyone has a session. The exercise is the
        // host-resolved one, an unknown host is the same bare 404 as /api/exercise-context, and the answer is only what
        // the page shows anyway.
        endpoints.MapGet(ParticipantRoute, GetForSignInPageAsync)
            .RequireScopeLookup()
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AllowAnonymousPreAuth();

        return endpoints;
    }

    private static async Task<IResult> GetAsync(
        [FromServices] SignInMethodsService service,
        CancellationToken cancellationToken) =>
        ToResponse(await service.GetAsync(cancellationToken));

    private static async Task<IResult> UpdateAsync(
        [FromBody] UpdateSignInMethodsRequest? request,
        [FromServices] SignInMethodsService service,
        CancellationToken cancellationToken) =>
        ToResponse(await service.UpdateAsync(request ?? new UpdateSignInMethodsRequest(), cancellationToken));

    private static async Task<IResult> GetForSignInPageAsync(
        [FromServices] SignInMethodsService service,
        CancellationToken cancellationToken) =>
        await service.ReadAsync(cancellationToken) is { } methods
            ? Results.Ok(new ParticipantSignInMethodsDto
            {
                PersonalLink = methods.HasFlag(ExerciseSignInMethods.PersonalLink),
                DayWord = methods.HasFlag(ExerciseSignInMethods.DayWord),
                Password = methods.HasFlag(ExerciseSignInMethods.Password),
            })
            : Results.NotFound();

    private static IResult ToResponse(SignInMethodsResult result) => result.Outcome switch
    {
        SignInMethodsOutcome.Ok => Results.Ok(result.State),
        SignInMethodsOutcome.Invalid => Results.BadRequest("Send at least one of personalLink, dayWord and password (true or false)."),
        SignInMethodsOutcome.LastMethod => Results.Conflict(LastMethodMessage),
        SignInMethodsOutcome.ScopeUnresolved => Results.Unauthorized(),
        SignInMethodsOutcome.NotFound => Results.NotFound(),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}
