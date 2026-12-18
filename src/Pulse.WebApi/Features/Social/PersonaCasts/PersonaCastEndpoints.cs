namespace Pulse.WebApi.Features.Social.PersonaCasts;

using System.Security.Claims;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Social.PersonaAdmin;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>
/// Casts (persona-management 02, #54; COR-021): the organization-library routes <c>/api/staff/persona-casts</c> and the
/// exercise-scoped one-action seed <c>POST /api/staff/personas/seed-cast</c>. STAFF world.
/// </summary>
/// <remarks>
/// <para>
/// <b>Library gates.</b> The template library's own (<see cref="PersonaLibraryAuthorizationFilter"/>): read is any live
/// staff session of the organization; write (create, edit, archive, restore) is an <c>orgAdmin</c> session or a planner of
/// any exercise of the organization, then the read-only-session denial. The organization always comes from the
/// server-resolved session; another organization's cast id is the bare 404.
/// </para>
/// <para>
/// <b>Seed gates.</b> The persona admin writable group (planner or controller in the resolved exercise, read-only denied),
/// mapped from <see cref="PersonaAdminEndpoints.MapPersonaAdminEndpoints"/> onto that group so the gates are the same
/// objects. The body is read only inside the handler, after every gate.
/// </para>
/// <para>
/// <b>Wiring.</b> <see cref="AddPersonaCasts"/> rides on <c>AddPersonaAdmin</c> and <see cref="MapPersonaCastEndpoints"/> on
/// <c>MapPersonaAdminEndpoints</c>, so no Program.cs line is needed.
/// </para>
/// </remarks>
public static class PersonaCastEndpoints
{
    /// <summary>The collection route.</summary>
    public const string CastsRoute = "/api/staff/persona-casts";

    /// <summary>The single-cast route.</summary>
    public const string CastRoute = "/api/staff/persona-casts/{castId:guid}";

    /// <summary>The archive route.</summary>
    public const string ArchiveRoute = "/api/staff/persona-casts/{castId:guid}/archive";

    /// <summary>The restore route.</summary>
    public const string RestoreRoute = "/api/staff/persona-casts/{castId:guid}/restore";

    /// <summary>The exercise-scoped seed route.</summary>
    public const string SeedCastRoute = "/api/staff/personas/seed-cast";

    /// <summary>Registers <see cref="PersonaCastService"/> and <see cref="PersonaCastSeedService"/> (Scoped).</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddPersonaCasts(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<PersonaCastService>();
        services.TryAddScoped<PersonaCastSeedService>();
        services.TryAddSingleton(TimeProvider.System);
        return services;
    }

    /// <summary>Maps the library cast routes behind the persona-library gates.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder.</returns>
    public static IEndpointRouteBuilder MapPersonaCastEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var readers = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter(PersonaLibraryAuthorizationFilter.Readers);
        readers.MapGet(CastsRoute, ListAsync);
        readers.MapGet(CastRoute, GetAsync);

        var writers = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter(PersonaLibraryAuthorizationFilter.Writers)
            .MapGroup(string.Empty)
            .DenyReadOnlySessions();

        writers.MapPost(CastsRoute, CreateAsync);
        writers.MapPatch(CastRoute, PatchAsync);
        writers.MapPost(ArchiveRoute, ArchiveAsync);
        writers.MapPost(RestoreRoute, RestoreAsync);
        return endpoints;
    }

    /// <summary>
    /// <c>POST /api/staff/personas/seed-cast</c>: 200 <c>{ created, skipped }</c>; 400 for a bad body; 401 without a staff
    /// user or scope; 404 for an unknown or another organization's cast; 409 outside build/staged or for an archived cast;
    /// 415 for a non-JSON content type. Mapped onto the persona admin writable group.
    /// </summary>
    /// <param name="request">The request whose body names the cast.</param>
    /// <param name="user">The server-resolved session principal (the creating staff user).</param>
    /// <param name="service">The seed service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 400, 401, 404, 409 or 415.</returns>
    internal static async Task<IResult> SeedCastAsync(
        HttpRequest request,
        ClaimsPrincipal user,
        [FromServices] PersonaCastSeedService service,
        CancellationToken cancellationToken)
    {
        // Fail closed: every created persona records its creator (the create service's rule), checked before the body.
        if (SessionPrincipal.Read(user)?.StaffUserId is not { } staffUserId || staffUserId == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        var body = await PersonaLibraryEndpoints.ReadJsonAsync(request, PersonaCastMessages.SeedBodyNotObject, cancellationToken);
        if (body.Refusal is not null)
        {
            return body.Refusal;
        }

        if (!PersonaCastSeedRequestParser.TryParse(body.Root, out var seed, out var error))
        {
            return Results.BadRequest(error);
        }

        var result = await service.SeedAsync(seed, staffUserId, cancellationToken);
        return result.Outcome switch
        {
            PersonaCastSeedOutcome.Seeded => Results.Ok(result.Response),
            PersonaCastSeedOutcome.NotFound => Results.NotFound(),
            PersonaCastSeedOutcome.Conflict => Results.Conflict(result.Error),
            PersonaCastSeedOutcome.ScopeUnresolved => Results.Unauthorized(),

            // Unreachable; fail closed rather than emit a bare 200.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    private static async Task<IResult> ListAsync(
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Read, cancellationToken);
        return caller is null ? Results.Unauthorized() : Results.Ok(await service.ListAsync(caller, cancellationToken));
    }

    private static async Task<IResult> GetAsync(
        Guid castId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Read, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.GetAsync(caller, castId, cancellationToken));
    }

    private static async Task<IResult> CreateAsync(
        HttpRequest request,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        if (caller is null)
        {
            return Results.Unauthorized();
        }

        var body = await PersonaLibraryEndpoints.ReadJsonAsync(request, PersonaCastMessages.CreateBodyNotObject, cancellationToken);
        if (body.Refusal is not null)
        {
            return body.Refusal;
        }

        if (!PersonaCastRequestParser.TryParseCreate(body.Root, out var input, out var error))
        {
            return Results.BadRequest(error);
        }

        return ToResult(await service.CreateAsync(caller, input, cancellationToken));
    }

    private static async Task<IResult> PatchAsync(
        Guid castId,
        HttpRequest request,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        if (caller is null)
        {
            return Results.Unauthorized();
        }

        var body = await PersonaLibraryEndpoints.ReadJsonAsync(request, PersonaAdminMessages.BodyNotObject, cancellationToken);
        if (body.Refusal is not null)
        {
            return body.Refusal;
        }

        if (!PersonaCastRequestParser.TryParsePatch(body.Root, out var patch, out var error))
        {
            return Results.BadRequest(error);
        }

        return ToResult(await service.UpdateAsync(caller, castId, patch, cancellationToken));
    }

    private static async Task<IResult> ArchiveAsync(
        Guid castId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.ArchiveAsync(caller, castId, cancellationToken));
    }

    private static async Task<IResult> RestoreAsync(
        Guid castId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaCastService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.RestoreAsync(caller, castId, cancellationToken));
    }

    /// <summary>
    /// Re-resolves the caller inside the handler (the filter already passed; the resolution is memoized per request), so
    /// a handler never runs without a server-resolved organization even if the filter were removed.
    /// </summary>
    private static async Task<PersonaLibraryCaller?> CallerAsync(
        PersonaLibraryAccess access, PersonaLibraryGate gate, CancellationToken cancellationToken) =>
        (await access.ResolveAsync(gate, cancellationToken)).Caller;

    private static IResult ToResult(PersonaCastResult result) => result.Outcome switch
    {
        PersonaCastOutcome.Created => Results.Json(result.Cast, statusCode: StatusCodes.Status201Created),
        PersonaCastOutcome.Updated => Results.Ok(result.Cast),
        PersonaCastOutcome.Invalid => Results.BadRequest(result.Error),
        PersonaCastOutcome.NotFound => Results.NotFound(),
        PersonaCastOutcome.Conflict => Results.Conflict(result.Error),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}
