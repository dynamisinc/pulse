namespace Pulse.WebApi.Features.Social.AvatarLibrary;

using System.Text.Json.Serialization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Options;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Media;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>One library item on the wire (persona-management 05, #57): <c>{ id, personaType, kind, label, url }</c>.</summary>
public sealed class AvatarLibraryItemDto
{
    /// <summary>The item id, <c>{personaType}/{slug}</c> (what a template's <c>avatarLibraryId</c> names).</summary>
    [JsonPropertyName("id")]
    public required string Id { get; init; }

    /// <summary>The persona type folder.</summary>
    [JsonPropertyName("personaType")]
    public required string PersonaType { get; init; }

    /// <summary><c>mark</c> (an organization mark) or <c>portrait</c> (a head-and-shoulders portrait).</summary>
    [JsonPropertyName("kind")]
    public required string Kind { get; init; }

    /// <summary>The display label.</summary>
    [JsonPropertyName("label")]
    public required string Label { get; init; }

    /// <summary>
    /// The image route, API-relative: <c>/api/staff/avatar-library/{personaType}/{slug}</c>. It is staff-only (bearer), so a
    /// client fetches it as an authenticated blob rather than using it as a bare <c>img src</c>.
    /// </summary>
    [JsonPropertyName("url")]
    public required string Url { get; init; }

    /// <summary>Projects a catalog item.</summary>
    /// <param name="item">The item.</param>
    /// <returns>The wire shape.</returns>
    public static AvatarLibraryItemDto FromItem(AvatarLibraryItem item)
    {
        ArgumentNullException.ThrowIfNull(item);

        return new AvatarLibraryItemDto
        {
            Id = item.Id,
            PersonaType = item.PersonaType,
            Kind = item.Kind,
            Label = item.Label,
            Url = AvatarLibraryEndpoints.UrlFor(item.Id),
        };
    }
}

/// <summary>
/// The bundled avatar library API (persona-management 05, #57; COR-024). STAFF world. Wired from
/// <c>AddPersonaAdmin</c> / <c>MapPersonaAdminEndpoints</c>, so it needs no Program.cs line.
/// </summary>
/// <remarks>
/// <para>
/// <b>Reads</b> (<c>GET /api/staff/avatar-library</c>, <c>GET /api/staff/avatar-library/{personaType}/{slug}</c>): any
/// live staff session of the organization (<see cref="PersonaLibraryAuthorizationFilter.Readers"/>), exercise-bound or
/// org scope, because the template editor in the org area picks from the library too. The library is bundled and
/// rights-cleared, the same for every organization, so it is not exercise data; it is still staff-only. The image is
/// served with its SNIFFED content type, <c>nosniff</c> and a private one-day cache; an unknown id is the bare 404.
/// </para>
/// <para>
/// <b>Copy</b> (<c>POST /api/staff/avatar-library/{personaType}/{slug}/copy</c>): copies the item into the CURRENT
/// exercise's media through <see cref="MediaUploadService.ImportImageAsync"/> (the same sniff, store, row and
/// <see cref="MediaAssetView"/> as an upload) and answers 201. Gates, in order: a live staff session assigned to the
/// resolved exercise (<see cref="EngineCockpitStaffAuthorizationFilter"/>: 401 / 403), planner or controller (an
/// evaluator is 403), a read-only session 403, then the per-account <c>media-upload</c> rate limit (429). 404 for an
/// unknown id; 413 / 415 / 503 as an upload.
/// </para>
/// </remarks>
public static class AvatarLibraryEndpoints
{
    /// <summary>The list route.</summary>
    public const string ListRoute = "/api/staff/avatar-library";

    /// <summary>The image route.</summary>
    public const string ItemRoute = "/api/staff/avatar-library/{personaType}/{slug}";

    /// <summary>The copy route.</summary>
    public const string CopyRoute = "/api/staff/avatar-library/{personaType}/{slug}/copy";

    /// <summary>The <c>Cache-Control</c> of an image response (private: staff-only; bundled, so it changes only on deploy).</summary>
    public const string ImageCacheControl = "private, max-age=86400";

    /// <summary>The API-relative image URL of an item id.</summary>
    /// <param name="id">The item id (<c>{personaType}/{slug}</c>).</param>
    /// <returns>The URL: <c>/api/staff/avatar-library/{personaType}/{slug}</c>.</returns>
    public static string UrlFor(string id)
    {
        ArgumentNullException.ThrowIfNull(id);
        return ListRoute + "/" + id;
    }

    /// <summary>Registers the options, the catalog singleton and its startup scan.</summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection.</returns>
    public static IServiceCollection AddAvatarLibrary(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.AddOptions<AvatarLibraryOptions>().BindConfiguration(AvatarLibraryOptions.SectionName);
        services.TryAddSingleton(provider =>
        {
            var options = provider.GetRequiredService<IOptions<AvatarLibraryOptions>>().Value;
            var environment = provider.GetRequiredService<IHostEnvironment>();
            var upload = provider.GetRequiredService<IOptions<MediaUploadOptions>>().Value;
            var configured = string.IsNullOrWhiteSpace(options.Path) ? AvatarLibraryOptions.DefaultPath : options.Path;
            var root = Path.GetFullPath(Path.Combine(environment.ContentRootPath, configured));
            return AvatarLibraryCatalog.Load(
                root,
                upload.ImageMaxBytes,
                provider.GetRequiredService<ILoggerFactory>().CreateLogger<AvatarLibraryCatalog>());
        });
        services.AddHostedService<AvatarLibraryWarmup>();
        return services;
    }

    /// <summary>Maps the three routes behind their gates.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder.</returns>
    public static IEndpointRouteBuilder MapAvatarLibraryEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var readers = endpoints.MapGroup(string.Empty).AddEndpointFilter(PersonaLibraryAuthorizationFilter.Readers);
        readers.MapGet(ListRoute, List);
        readers.MapGet(ItemRoute, GetImage);

        var copiers = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .MapGroup(string.Empty)
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOrController)
            .MapGroup(string.Empty)
            .DenyReadOnlySessions();
        copiers.MapPost(CopyRoute, CopyAsync)
            .RequireRateLimiting(MediaEndpoints.MediaUploadRateLimitPolicy);

        return endpoints;
    }

    private static IResult List([FromServices] AvatarLibraryCatalog catalog) =>
        Results.Ok(catalog.Items.Select(AvatarLibraryItemDto.FromItem).ToList());

    private static IResult GetImage(
        string personaType,
        string slug,
        HttpContext httpContext,
        [FromServices] AvatarLibraryCatalog catalog)
    {
        if (!catalog.TryGet(personaType + "/" + slug, out var item) || AvatarLibraryCatalog.OpenRead(item) is not { } stream)
        {
            return Results.NotFound();
        }

        httpContext.Response.Headers.XContentTypeOptions = "nosniff";
        httpContext.Response.Headers.CacheControl = ImageCacheControl;
        return Results.Stream(stream, item.ContentType);
    }

    private static async Task<IResult> CopyAsync(
        string personaType,
        string slug,
        [FromServices] AvatarLibraryCatalog catalog,
        [FromServices] MediaUploadService uploadService,
        CancellationToken cancellationToken)
    {
        if (!catalog.TryGet(personaType + "/" + slug, out var item))
        {
            return Results.NotFound();
        }

        await using var stream = AvatarLibraryCatalog.OpenRead(item);
        if (stream is null)
        {
            return Results.NotFound();
        }

        var result = await uploadService.ImportImageAsync(stream, Path.GetFileName(item.FilePath), cancellationToken);
        return result.Outcome switch
        {
            MediaUploadOutcome.Created => Results.Json(result.View, statusCode: StatusCodes.Status201Created),
            MediaUploadOutcome.ScopeUnresolved => Results.Unauthorized(),
            MediaUploadOutcome.Forbidden => Results.StatusCode(StatusCodes.Status403Forbidden),
            MediaUploadOutcome.Invalid => Results.BadRequest(result.Error),
            MediaUploadOutcome.TooLarge => Results.Json(result.Error, statusCode: StatusCodes.Status413PayloadTooLarge),
            MediaUploadOutcome.UnsupportedMediaType => Results.Json(result.Error, statusCode: StatusCodes.Status415UnsupportedMediaType),
            MediaUploadOutcome.StoreUnavailable => Results.Json(
                new MediaErrorDto(MediaEndpoints.StoreUnavailableErrorCode), statusCode: StatusCodes.Status503ServiceUnavailable),

            // Unreachable; fail closed rather than emit a bare 200.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }
}
