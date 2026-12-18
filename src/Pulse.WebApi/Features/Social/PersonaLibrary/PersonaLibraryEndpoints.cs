namespace Pulse.WebApi.Features.Social.PersonaLibrary;

using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.ExerciseLifecycleAdmin;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.AvatarLibrary;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The organization persona library API (persona-management 01, #53; COR-020): <c>/api/staff/persona-templates</c>.
/// STAFF world, ORGANIZATION scope: a template belongs to the caller's customer tenant, never to an exercise, so these
/// routes take no exercise scope and work from an org-scope session as well as an exercise-bound one.
/// </summary>
/// <remarks>
/// <para>
/// <b>Gates.</b> Read (<c>GET</c>): any live staff session of the organization (<see cref="PersonaLibraryAuthorizationFilter.Readers"/>).
/// Write (create, edit, clone, archive, restore): an <c>orgAdmin</c> session, or a staff user with an active
/// <c>planner</c> enrollment on any exercise of the organization (<see cref="PersonaLibraryAuthorizationFilter.Writers"/>),
/// then the read-only-session denial. No staff session / tenant → 401; a staff caller without the write right → 403.
/// The body is read only inside the handler, after the gates.
/// </para>
/// <para>
/// <b>Isolation.</b> The organization always comes from the server-resolved session; no route, query or body carries
/// one. Another organization's template id answers the bare 404, exactly like an unknown id.
/// </para>
/// <para>
/// <b>Responses.</b> <c>GET</c> 200 (array). <c>POST</c> 201 with the template (no <c>Location</c>: there is no GET by
/// id). <c>PATCH</c> 200. Clone 201. Archive / restore 200 (idempotent). 400 / 409 / 415 bodies are plain JSON strings.
/// Wired from <see cref="PersonaAdminEndpoints"/>' own <c>AddPersonaAdmin</c> / <c>MapPersonaAdminEndpoints</c>, so it
/// needs no Program.cs line.
/// </para>
/// </remarks>
public static class PersonaLibraryEndpoints
{
    /// <summary>The collection route.</summary>
    public const string TemplatesRoute = "/api/staff/persona-templates";

    /// <summary>The single-template route.</summary>
    public const string TemplateRoute = "/api/staff/persona-templates/{templateId:guid}";

    /// <summary>The clone route.</summary>
    public const string CloneRoute = "/api/staff/persona-templates/{templateId:guid}/clone";

    /// <summary>The archive route.</summary>
    public const string ArchiveRoute = "/api/staff/persona-templates/{templateId:guid}/archive";

    /// <summary>The restore route.</summary>
    public const string RestoreRoute = "/api/staff/persona-templates/{templateId:guid}/restore";

    /// <summary>
    /// The template avatar upload route (persona-management 05, #57): one multipart image into the caller's organization
    /// media. 201 <c>{ id, url }</c>.
    /// </summary>
    public const string TemplateAvatarRoute = "/api/staff/persona-templates/avatar";

    /// <summary>
    /// Registers <see cref="PersonaTemplateService"/>, <see cref="PersonaLibraryAccess"/> and (TryAdd) the
    /// <see cref="StaffCallerContext"/> and server clock they need.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddPersonaLibrary(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<StaffCallerContext>();
        services.TryAddScoped<PersonaLibraryAccess>();
        services.TryAddScoped<PersonaTemplateService>();
        services.TryAddSingleton(TimeProvider.System);

        // persona-management 05 (#57): the bundled avatar library, template avatars and the avatar copies between media
        // scopes. The media services they use (MediaUploadService, OrganizationMediaService, the signers and the blob
        // reader) come from AddMedia, which Program.cs already wires.
        services.AddAvatarLibrary();
        services.TryAddScoped<PersonaTemplateAvatarService>();
        services.TryAddScoped<PersonaAvatarCopyService>();
        return services;
    }

    /// <summary>Maps the library routes behind their gates.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder.</returns>
    public static IEndpointRouteBuilder MapPersonaLibraryEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        endpoints.MapGroup(string.Empty)
            .AddEndpointFilter(PersonaLibraryAuthorizationFilter.Readers)
            .MapGet(TemplatesRoute, ListAsync);

        var writers = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter(PersonaLibraryAuthorizationFilter.Writers)
            .MapGroup(string.Empty)
            .DenyReadOnlySessions();

        writers.MapPost(TemplatesRoute, CreateAsync);
        writers.MapPatch(TemplateRoute, PatchAsync);
        writers.MapPost(CloneRoute, CloneAsync);
        writers.MapPost(ArchiveRoute, ArchiveAsync);
        writers.MapPost(RestoreRoute, RestoreAsync);

        // #57: the template avatar upload, same write gate, rate-limited per account like every upload (NFR-009).
        writers.MapPost(TemplateAvatarRoute, UploadAvatarAsync)
            .RequireRateLimiting(MediaEndpoints.MediaUploadRateLimitPolicy);

        // #57: the bundled avatar library rides on this mapping too, so it needs no Program.cs line of its own.
        endpoints.MapAvatarLibraryEndpoints();

        return endpoints;
    }

    private static async Task<IResult> ListAsync(
        bool? includeArchived,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Read, cancellationToken);
        return caller is null
            ? Results.Unauthorized()
            : Results.Ok(await service.ListAsync(caller, includeArchived == true, cancellationToken));
    }

    private static async Task<IResult> CreateAsync(
        HttpRequest request,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        if (caller is null)
        {
            return Results.Unauthorized();
        }

        var body = await ReadJsonAsync(request, PersonaTemplateMessages.CreateBodyNotObject, cancellationToken);
        if (body.Refusal is not null)
        {
            return body.Refusal;
        }

        if (!PersonaTemplateRequestParser.TryParseCreate(body.Root, out var input, out var error))
        {
            return Results.BadRequest(error);
        }

        return ToResult(await service.CreateAsync(caller, input, cancellationToken));
    }

    private static async Task<IResult> PatchAsync(
        Guid templateId,
        HttpRequest request,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        if (caller is null)
        {
            return Results.Unauthorized();
        }

        var body = await ReadJsonAsync(request, PersonaAdminMessages.BodyNotObject, cancellationToken);
        if (body.Refusal is not null)
        {
            return body.Refusal;
        }

        if (!PersonaTemplateRequestParser.TryParsePatch(body.Root, out var patch, out var error))
        {
            return Results.BadRequest(error);
        }

        return ToResult(await service.UpdateAsync(caller, templateId, patch, cancellationToken));
    }

    private static async Task<IResult> CloneAsync(
        Guid templateId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.CloneAsync(caller, templateId, cancellationToken));
    }

    private static async Task<IResult> ArchiveAsync(
        Guid templateId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.ArchiveAsync(caller, templateId, cancellationToken));
    }

    private static async Task<IResult> RestoreAsync(
        Guid templateId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaTemplateService service,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        return caller is null ? Results.Unauthorized() : ToResult(await service.RestoreAsync(caller, templateId, cancellationToken));
    }

    /// <summary>
    /// <c>POST /api/staff/persona-templates/avatar</c> (#57): 201 <c>{ id, url }</c>; 400 / 413 / 415 as an upload; 503 when no
    /// store is configured (or the URL could not be signed after the row was written).
    /// </summary>
    private static async Task<IResult> UploadAvatarAsync(
        HttpContext httpContext,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] OrganizationMediaService media,
        [FromServices] IOptions<MediaUploadOptions> uploadOptions,
        CancellationToken cancellationToken)
    {
        var caller = await CallerAsync(access, PersonaLibraryGate.Write, cancellationToken);
        if (caller is null)
        {
            return Results.Unauthorized();
        }

        MediaEndpoints.ApplyRequestSizeLimit(httpContext, uploadOptions.Value);
        var result = await media.UploadAsync(
            caller.OrganizationId, caller.StaffUserId, httpContext.Request.ContentType, httpContext.Request.Body, cancellationToken);
        return result.Outcome switch
        {
            MediaUploadOutcome.Created => Results.Json(result.View, statusCode: StatusCodes.Status201Created),
            MediaUploadOutcome.Invalid => Results.BadRequest(result.Error),
            MediaUploadOutcome.TooLarge => Results.Json(result.Error, statusCode: StatusCodes.Status413PayloadTooLarge),
            MediaUploadOutcome.UnsupportedMediaType => Results.Json(result.Error, statusCode: StatusCodes.Status415UnsupportedMediaType),
            MediaUploadOutcome.StoreUnavailable => Results.Json(
                new MediaErrorDto(MediaEndpoints.StoreUnavailableErrorCode), statusCode: StatusCodes.Status503ServiceUnavailable),

            // Unreachable; fail closed rather than emit a bare 200.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Re-resolves the caller inside the handler (the filter already passed; the resolution is memoized per request), so
    /// a handler never runs without a server-resolved organization even if the filter were removed.
    /// </summary>
    private static async Task<PersonaLibraryCaller?> CallerAsync(
        PersonaLibraryAccess access, PersonaLibraryGate gate, CancellationToken cancellationToken) =>
        (await access.ResolveAsync(gate, cancellationToken)).Caller;

    private static IResult ToResult(PersonaTemplateResult result) => result.Outcome switch
    {
        PersonaTemplateOutcome.Created => Results.Json(result.Template, statusCode: StatusCodes.Status201Created),
        PersonaTemplateOutcome.Updated => Results.Ok(result.Template),
        PersonaTemplateOutcome.Invalid => Results.BadRequest(result.Error),
        PersonaTemplateOutcome.NotFound => Results.NotFound(),
        PersonaTemplateOutcome.Conflict => Results.Conflict(result.Error),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>
    /// Content-type check, capped read and JSON parse, with the persona endpoints' exact refusals. Shared with the cast
    /// routes (persona-management 02, #54).
    /// </summary>
    /// <param name="request">The request.</param>
    /// <param name="notObjectMessage">The 400 text for a missing or malformed body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The parsed root, or the refusal.</returns>
    internal static async Task<JsonBody> ReadJsonAsync(HttpRequest request, string notObjectMessage, CancellationToken cancellationToken)
    {
        if (!PersonaAdminEndpoints.HasAcceptedContentType(request))
        {
            return new JsonBody(default, Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType));
        }

        var body = await PersonaAdminEndpoints.ReadBodyAsync(request, cancellationToken);
        if (body.TooLarge)
        {
            return new JsonBody(default, Results.BadRequest(PersonaAdminMessages.BodyTooLarge));
        }

        try
        {
            using var document = JsonDocument.Parse(body.Bytes);
            var root = document.RootElement.Clone();

            // Touch every string once here, so invalid UTF-8 / a lone surrogate surfaces inside this try (Gate-1 M-1)
            // rather than in the parser.
            Validate(root);
            return new JsonBody(root, null);
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            return new JsonBody(default, Results.BadRequest(notObjectMessage));
        }
    }

    private static void Validate(JsonElement element)
    {
        switch (element.ValueKind)
        {
            case JsonValueKind.Object:
                foreach (var property in element.EnumerateObject())
                {
                    _ = property.Name;
                    Validate(property.Value);
                }

                break;
            case JsonValueKind.Array:
                foreach (var item in element.EnumerateArray())
                {
                    Validate(item);
                }

                break;
            case JsonValueKind.String:
                _ = element.GetString();
                break;
        }
    }

    /// <summary>A parsed body, or the refusal to answer instead.</summary>
    /// <param name="Root">The parsed root (a clone; valid UTF-8 throughout).</param>
    /// <param name="Refusal">The 400 / 415 to answer, or <c>null</c>.</param>
    internal sealed record JsonBody(JsonElement Root, IResult? Refusal);
}
