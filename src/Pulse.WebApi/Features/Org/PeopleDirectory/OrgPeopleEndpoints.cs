namespace Pulse.WebApi.Features.Org.PeopleDirectory;

using System.Collections.Generic;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Realtime;

/// <summary>
/// The org directory's HTTP surface (identity-auth-roles/19, ADMIN-IDENTITY-MODEL §1.1 / §7.1), all org-admin only on an
/// org-scope session:
/// <list type="bullet">
///   <item><description><c>GET /api/org/people?search=&amp;page=&amp;pageSize=</c> — one page of the caller's organization's
///   people.</description></item>
///   <item><description><c>GET /api/org/people/{personId}</c> — one person.</description></item>
///   <item><description><c>PATCH /api/org/people/{personId}</c> — <c>{ "isOrgAdmin": bool }</c>,
///   <c>{ "disabled": bool }</c>, <c>{ "displayName": string }</c> or <c>{ "email": string }</c> (exactly one;
///   name and email since #884).</description></item>
///   <item><description><c>DELETE /api/org/people/{personId}</c> — soft-delete the person, history kept (#885,
///   <see cref="OrgPersonDeletionService"/>): 204.</description></item>
///   <item><description><c>GET</c> / <c>PATCH /api/staff/me</c> — the signed-in staff member's OWN profile; the PATCH
///   takes <c>{ "displayName": string }</c> (#886, <see cref="StaffProfileService"/>). Open to every staff-world session,
///   not org-admin only; takes no id.</description></item>
///   <item><description><c>POST /api/org/people/invite</c> — <c>{ "email", "displayName" }</c>: create (or reuse) the person
///   and issue a single-use invite link, returned once (#575b, <see cref="OrgInviteService"/>). <c>Cache-Control:
///   no-store</c>, including the filter's 401/403. Takes no id, so it is not on <see cref="PersonIdRoutes"/>.</description></item>
///   <item><description><c>POST /api/org/people/{personId}/invite</c> — <c>{ "email" }</c>: invite an EXISTING person of the
///   caller's organization by id, setting their email when none is on file (#849,
///   <see cref="OrgInviteService.InvitePersonAsync"/>). No-store; on <see cref="PersonIdRoutes"/> (a foreign id is the bare
///   404).</description></item>
/// </list>
/// </summary>
/// <remarks>
/// <b>WIRING:</b> the 3 additive <c>Program.cs</c> lines were approved by the orchestrator for this PR (#574): the
/// <c>using Pulse.WebApi.Features.Org.PeopleDirectory;</c> directive, <c>builder.Services.AddOrgPeople();</c> after
/// <c>AddExerciseLifecycleAdmin()</c>, and <c>app.MapOrgPeopleEndpoints();</c> with the other <c>/api/org/*</c> routes
/// (after <c>UseOrganizationResolution()</c>, like every org route). No organization id appears in any route, query or
/// body: the tenant is the caller's own, resolved server-side. The id-taking routes are on <see cref="PersonIdRoutes"/>,
/// the allow-list <c>CompositionRootWiringTests</c> pins, each driven by a foreign-tenant bare-404 test.
/// </remarks>
public static class OrgPeopleEndpoints
{
    /// <summary>The directory collection route.</summary>
    public const string PeopleRoute = "/api/org/people";

    /// <summary>One person of the caller's organization.</summary>
    public const string PersonRoute = "/api/org/people/{personId:guid}";

    /// <summary>The org admin's staff invite (#575b).</summary>
    public const string InviteRoute = "/api/org/people/invite";

    /// <summary>
    /// The signed-in staff member's OWN profile (#886): <c>GET</c> reads it, <c>PATCH</c> changes the display name. Takes
    /// no id (the person is the caller's own), so it is not on <see cref="PersonIdRoutes"/>.
    /// </summary>
    public const string StaffProfileRoute = "/api/staff/me";

    /// <summary>Invite an existing person of the caller's organization by id (#849).</summary>
    public const string PersonInviteRoute = "/api/org/people/{personId:guid}/invite";

    /// <summary>The org-tier routes of this slice that take a PERSON id (the allow-list).</summary>
    public static IReadOnlySet<(string Method, string Route)> PersonIdRoutes { get; } =
        new HashSet<(string Method, string Route)>
        {
            ("GET", PersonRoute), ("PATCH", PersonRoute), ("DELETE", PersonRoute), ("POST", PersonInviteRoute),
        };

    /// <summary>Registers the directory service (Scoped, matching the <c>PulseDbContext</c> unit of work).</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddOrgPeople(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddScoped<OrgPeopleService>();
        services.AddScoped<OrgInviteService>();

        // #885: the person delete stages the enrollment removals through EnrollmentService (AddEnrollments registers
        // it, with its swamped-mode and exercise-context dependencies) in the same scoped unit of work.
        services.AddScoped<OrgPersonDeletionService>();

        // #886: the staff member's own profile (display name self-service).
        services.AddScoped<StaffProfileService>();

        // Converge with the slices that already register these (TryAdd: same singletons / scoped services, any order).
        services.TryAddSingleton(TimeProvider.System);
        services.TryAddScoped<StaffCallerContext>();
        services.TryAddScoped<CredentialTokenService>();
        services.TryAddSingleton<IPulseMailer, NullPulseMailer>();
        services.TryAddSingleton<JoinUrlBuilder>();
        services.TryAddSingleton<SessionConnectionRegistry>();
        services.TryAddSingleton<ISessionConnectionRevoker, SessionConnectionRevoker>();

        return services;
    }

    /// <summary>Maps the three directory routes, each gated org-admin only.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same builder.</returns>
    public static IEndpointRouteBuilder MapOrgPeopleEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGet(PeopleRoute, ListAsync)
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        endpoints.MapGet(PersonRoute, GetAsync)
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        endpoints.MapPatch(PersonRoute, UpdateAsync)
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        // #885: soft delete, history kept. 204 with no body; a foreign, missing or already-deleted id is the bare 404.
        endpoints.MapDelete(PersonRoute, DeleteAsync)
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        // no-store first, so it is on every answer (the filters run outermost-first): a 200 carries a bearer link.
        endpoints.MapPost(InviteRoute, InviteAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        // #849: the same no-store + org-admin gate as the email invite.
        endpoints.MapPost(PersonInviteRoute, InvitePersonAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter(OrgAdminAuthorizationFilter.OrgAdminOnly);

        // #886: every staff-world session (planner, controller, evaluator, org admin) reads and edits its OWN name. The
        // service resolves the staff caller itself: a participant or read-only session resolves none and is a 401, like
        // StaffWorldSessionFilter's answer on the other self-service staff routes.
        // no-store: the answer is the caller's personal data (Sonnet review 4).
        endpoints.MapGet(StaffProfileRoute, GetStaffProfileAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>();
        endpoints.MapPatch(StaffProfileRoute, UpdateStaffProfileAsync)
            .AddEndpointFilter<NoStoreEndpointFilter>();

        return endpoints;
    }

    private static async Task<IResult> GetStaffProfileAsync(
        [FromServices] StaffProfileService service,
        CancellationToken cancellationToken) =>
        ToProfileResult(await service.GetAsync(cancellationToken));

    private static async Task<IResult> UpdateStaffProfileAsync(
        [FromBody] UpdateStaffProfileRequest? request,
        [FromServices] StaffProfileService service,
        CancellationToken cancellationToken) =>
        ToProfileResult(await service.UpdateAsync(request, cancellationToken));

    private static IResult ToProfileResult(StaffProfileResult result) => result.Outcome switch
    {
        StaffProfileOutcome.Ok when result.Profile is { } profile => Results.Ok(profile),
        StaffProfileOutcome.Invalid => Results.BadRequest(new OrgPeopleErrorDto { Error = result.Error ?? StaffProfileService.InvalidRequestError }),
        StaffProfileOutcome.Unauthenticated => Results.Unauthorized(),
        StaffProfileOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
        StaffProfileOutcome.Conflict => Results.Conflict(new OrgPeopleErrorDto { Error = result.Error ?? string.Empty }),

        // Unreachable: an Ok outcome always carries the profile. Fail closed.
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    private static async Task<IResult> ListAsync(
        [FromQuery] string? search,
        [FromQuery] int? page,
        [FromQuery] int? pageSize,
        [FromServices] OrgPeopleService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.ListAsync(search, page, pageSize, cancellationToken));

    private static async Task<IResult> GetAsync(
        Guid personId,
        [FromServices] OrgPeopleService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.GetAsync(personId, cancellationToken));

    private static async Task<IResult> UpdateAsync(
        Guid personId,
        [FromBody] UpdateOrgPersonRequest? request,
        [FromServices] OrgPeopleService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.UpdateAsync(personId, request, cancellationToken));

    private static async Task<IResult> DeleteAsync(
        Guid personId,
        [FromServices] OrgPersonDeletionService service,
        CancellationToken cancellationToken)
    {
        var result = await service.DeleteAsync(personId, cancellationToken);
        return result.Outcome switch
        {
            OrgPeopleOutcome.Ok => Results.NoContent(),
            OrgPeopleOutcome.Unauthenticated => Results.Unauthorized(),
            OrgPeopleOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            OrgPeopleOutcome.NotFound => Results.NotFound(),
            OrgPeopleOutcome.Conflict => Results.Conflict(new OrgPeopleErrorDto { Error = result.Error ?? string.Empty }),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> InviteAsync(
        [FromBody] InviteOrgPersonRequest? request,
        [FromServices] OrgInviteService service,
        CancellationToken cancellationToken)
    {
        var result = await service.InviteAsync(request, cancellationToken);
        return ToInviteResult(result);
    }

    private static async Task<IResult> InvitePersonAsync(
        Guid personId,
        [FromBody] InviteExistingOrgPersonRequest? request,
        [FromServices] OrgInviteService service,
        CancellationToken cancellationToken) =>
        ToInviteResult(await service.InvitePersonAsync(personId, request, cancellationToken));

    /// <summary>
    /// Maps an invite result to a status. <c>NotFound</c> (by-id invite only) is a BARE 404 with no body — the same for
    /// another customer's person as for an id that never existed.
    /// </summary>
    private static IResult ToInviteResult(OrgInviteResult result)
    {
        return result.Outcome switch
        {
            OrgInviteOutcome.Ok when result.Invite is { } invite => Results.Ok(invite),
            OrgInviteOutcome.Invalid => Results.BadRequest(new OrgPeopleErrorDto { Error = result.Error ?? OrgPeopleService.InvalidRequestError }),
            OrgInviteOutcome.Unauthenticated => Results.Unauthorized(),
            OrgInviteOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            OrgInviteOutcome.Conflict => Results.Conflict(new OrgPeopleErrorDto { Error = result.Error ?? string.Empty }),
            OrgInviteOutcome.NotFound => Results.NotFound(),
            OrgInviteOutcome.Unavailable => Results.Json(
                new OrgPeopleErrorDto { Error = result.Error ?? OrgInviteService.LinkUnavailableError },
                statusCode: StatusCodes.Status503ServiceUnavailable),

            // Unreachable: an Ok outcome always carries the invite. Fail closed rather than 200 an empty body.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Maps a result to a status. <c>NotFound</c> is a BARE 404 with no body — the same for another customer's person as
    /// for an id that never existed.
    /// </summary>
    private static IResult ToResult(OrgPeopleResult result) => result.Outcome switch
    {
        OrgPeopleOutcome.Ok when result.Page is { } page => Results.Ok(page),
        OrgPeopleOutcome.Ok when result.Person is { } person => Results.Ok(person),
        OrgPeopleOutcome.Invalid => Results.BadRequest(new OrgPeopleErrorDto { Error = result.Error ?? OrgPeopleService.InvalidRequestError }),
        OrgPeopleOutcome.Unauthenticated => Results.Unauthorized(),
        OrgPeopleOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
        OrgPeopleOutcome.NotFound => Results.NotFound(),
        OrgPeopleOutcome.Conflict => Results.Conflict(new OrgPeopleErrorDto { Error = result.Error ?? string.Empty }),

        // Unreachable: an Ok outcome always carries a body. Fail closed rather than 200 an empty one.
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}
