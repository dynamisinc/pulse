namespace Pulse.WebApi.Features.Social.PersonaAdmin;

using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Net.Http.Headers;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Identity.SharedAccess;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Social.PersonaAdmin.History;
using Pulse.WebApi.Features.Social.PersonaCasts;
using Pulse.WebApi.Features.Social.PersonaLibrary;

/// <summary>
/// The staff persona endpoints: <c>PATCH /api/staff/personas/{personaId:guid}</c> (demo-polish PE-BE, story 21;
/// implementation.md §1.5.6), a JSON merge-patch (RFC 7396) of a persona's display name, bio, location, verified mark,
/// avatar, banner, imitated persona and (persona-management 03) handle; and <c>POST /api/staff/personas</c>
/// (persona-management 03, #55), mid-exercise persona creation. STAFF world. The orchestrator wires
/// <see cref="AddPersonaAdmin"/> and <see cref="MapPersonaAdminEndpoints"/> into <c>Program.cs</c>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Who may call them.</b> Only a live staff session assigned to the resolved exercise as <c>planner</c> or
/// <c>controller</c> (identity-auth-roles/17, §8.2), enforced in this order:
/// <see cref="EngineCockpitStaffAuthorizationFilter"/> (no staff session or no resolved scope → 401; staff not
/// assigned to the resolved exercise → 403), the <see cref="ExerciseRoleFilter.PlannerOrController"/> role gate (an
/// assigned evaluator → 403), then <see cref="ReadOnlyWriteDenialExtensions.DenyReadOnlySessions{TBuilder}"/>
/// (a read-only session → 403, COR-015). Anonymous, participant and shared read-only sessions are not staff
/// sessions, so they get 401 from the first gate. The body is read only inside the handler, after every gate,
/// so a refused caller learns nothing about the body rules (a malformed body from a participant is still 401).
/// </para>
/// <para>
/// <b>Responses.</b> 200 with the updated <see cref="StaffPersonaResponseDto"/> (signed <c>avatarUrl</c> /
/// <c>bannerUrl</c>). 400 (plain JSON string) for an invalid body, see <see cref="PersonaAdminMessages"/>;
/// that includes a body whose text is not valid UTF-8 / UTF-16 (a half emoji). 404 when the persona id is unknown
/// or belongs to another exercise; the response is identical in both cases (COR-001, DP-16). 415 (plain JSON
/// string) unless the <c>Content-Type</c> is <c>application/json</c> or <c>application/merge-patch+json</c>.
/// </para>
/// <para>
/// <b>Create and handle edit (persona-management 03, #55).</b> <c>POST /api/staff/personas</c> sits behind the same
/// three gates and the same content-type / body-size handling: 201 with the signed staff read-back (no
/// <c>Location</c> header: there is no GET at <c>/api/staff/personas/{id}</c>; the console reads personas through
/// <c>GET /api/personas</c>), 400 (plain JSON string) for an invalid body, 409 (plain JSON string) when the handle is
/// taken in the exercise, and 401 when the session carries no staff user id (fail closed: the creator is always
/// recorded). <b>Handle edit:</b> the PATCH may change a persona's <c>handle</c> only while the persona is
/// staff-created and unused (no post, inject or noise post, reaction, follow, byline, outlet pairing, active
/// enrollment, session or lookalike pair names it); otherwise, and when another persona in the exercise holds the
/// handle, it answers 409. The rules live in <see cref="PersonaCreateService"/>
/// and <see cref="PersonaProfileEditService"/>, so in-process callers get them too.
/// </para>
/// <para>
/// <b>Lifecycle.</b> <c>/api/staff/**</c> is not in <c>ExerciseLifecycleGatedRoutes</c>, so a controller can edit
/// a persona in any lifecycle state, including before StartEx (the seed script S1 depends on this).
/// </para>
/// <para>
/// <b>No telemetry (DP-9).</b> The console emits the <c>steering_action</c> (<c>persona_edit</c>) event.
/// </para>
/// </remarks>
public static class PersonaAdminEndpoints
{
    /// <summary>The persona edit route template.</summary>
    public const string PersonaRoute = "/api/staff/personas/{personaId:guid}";

    /// <summary>The persona create route (persona-management 03).</summary>
    public const string PersonasRoute = "/api/staff/personas";

    /// <summary>
    /// The largest body the endpoint reads. Raised from 16 KiB to 64 KiB by persona-management 01 (#53): a body may now
    /// carry 4000-character voice notes and backstory, which in a non-Latin script take up to three UTF-8 bytes per
    /// character. The cap still bounds the sanitizer's work on an oversized body.
    /// </summary>
    public const int MaxBodyBytes = 64 * 1024;

    /// <summary>The persona archive route (#53).</summary>
    public const string ArchiveRoute = "/api/staff/personas/{personaId:guid}/archive";

    /// <summary>The persona restore route (#53).</summary>
    public const string RestoreRoute = "/api/staff/personas/{personaId:guid}/restore";

    /// <summary>The persona "Include in AI cast" route (persona-management 07, #971).</summary>
    public const string CastableRoute = "/api/staff/personas/{personaId:guid}/castable";

    /// <summary>The "has this persona been used" read (#1122).</summary>
    public const string UsedRoute = "/api/staff/personas/{personaId:guid}/used";

    /// <summary>The persona save-to-library route (#53).</summary>
    public const string SaveToLibraryRoute = "/api/staff/personas/{personaId:guid}/save-to-library";

    /// <summary>The plain JSON media type (accepted).</summary>
    public const string JsonContentType = "application/json";

    /// <summary>The RFC 7396 merge-patch media type (accepted).</summary>
    public const string MergePatchContentType = "application/merge-patch+json";

    /// <summary>
    /// Registers <see cref="PersonaProfileEditService"/> and <see cref="PersonaCreateService"/> (Scoped, matching the
    /// request's <c>PulseDbContext</c>).
    /// </summary>
    /// <remarks>
    /// The service also needs registrations that other slices own: <see cref="PersonaReadService"/> and its
    /// follow-graph and URL-signer dependencies (<c>AddSocialPersonaRead</c>, with BM's <c>AddMedia</c> supplying
    /// the real signer), persistence and scoping. The route filters need <c>StaffAssignmentService</c>
    /// (<c>AddStaffIdentity</c>) and <c>IReadOnlySessionProbe</c> (the shared-access registrations). Program.cs
    /// registers all of these, so call order does not matter.
    /// </remarks>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddPersonaAdmin(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddScoped<PersonaProfileEditService>();
        services.TryAddScoped<PersonaCreateService>();
        services.TryAddScoped<PersonaLifecycleService>();
        services.TryAddScoped<PersonaCastSwitch>();
        services.TryAddScoped<Pulse.WebApi.Features.Identity.EasyLogin.ExerciseFactsReader>();

        // persona-management 04 (#56): backdated history (add, list, AI drafts) rides on this registration.
        services.AddPersonaHistory();

        // persona-management 01 (#53): the org persona library rides on this registration (save-to-library needs it),
        // so it needs no Program.cs line of its own.
        services.AddPersonaLibrary();

        // persona-management 02 (#54): casts and the one-action seed ride on this registration too.
        services.AddPersonaCasts();

        return services;
    }

    /// <summary>
    /// Maps <c>PATCH /api/staff/personas/{personaId:guid}</c> and <c>POST /api/staff/personas</c>
    /// (persona-management 03) behind the staff gate, the planner-or-controller role gate and the read-only-session
    /// denial.
    /// </summary>
    /// <param name="endpoints">The route builder to map onto.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPersonaAdminEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Same composition as ModerationEndpoints / StorylineSteeringEndpoints: the staff + assigned-exercise gate
        // on an empty-prefix group and the controller-role gate on a nested one. Outer group filters run first, so
        // a non-staff caller gets 401 before the role check, and the read-only denial (innermost) can only ever
        // see an assigned controller.
        var staff = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>();

        // identity-auth-roles/17 (§8.2): persona create / edit / archive is the planner's and the controller's (planner
        // added); an evaluator is 403 (#61).
        var personaEditors = staff
            .MapGroup(string.Empty)
            .RequireExerciseRole(ExerciseRoleFilter.PlannerOrController);

        var writable = personaEditors
            .MapGroup(string.Empty)
            .DenyReadOnlySessions();

        writable.MapPatch(PersonaRoute, PatchPersonaAsync);
        personaEditors.MapGet(UsedRoute, GetPersonaUsedAsync);
        writable.MapPost(PersonasRoute, CreatePersonaAsync);

        // persona-management 01 (#53): archive / restore (persona gates) and save-to-library (persona gates, then the
        // template write gate inside the handler).
        writable.MapPost(ArchiveRoute, ArchivePersonaAsync);
        writable.MapPost(RestoreRoute, RestorePersonaAsync);
        writable.MapPost(SaveToLibraryRoute, SaveToLibraryAsync);

        // persona-management 07 (#971): the "Include in AI cast" switch (persona gates).
        writable.MapPut(CastableRoute, SetCastableAsync);

        // persona-management 04 (#56): backdated history. Add and generate are writes (persona gates); the list is a read
        // (planner or controller).
        PersonaHistoryEndpoints.MapPersonaHistoryEndpoints(personaEditors, writable);

        // persona-management 02 (#54): seed the exercise from an organization cast (persona gates).
        writable.MapPost(PersonaCastEndpoints.SeedCastRoute, PersonaCastEndpoints.SeedCastAsync);

        // The org persona library (#53) rides on this mapping, so it needs no Program.cs line of its own.
        endpoints.MapPersonaLibraryEndpoints();

        // The org casts (#54) sit beside the templates, behind the same library gates.
        endpoints.MapPersonaCastEndpoints();

        return endpoints;
    }

    /// <summary>
    /// Reads and validates the merge-patch body, then applies it. The filters have already authorized an assigned,
    /// non-read-only planner or controller. A <c>handle</c> change is applied only to a staff-created, unused persona
    /// (409 otherwise).
    /// </summary>
    /// <param name="personaId">The persona to edit (route).</param>
    /// <param name="request">The request whose body is the merge-patch (read here, after the gates).</param>
    /// <param name="user">The server-resolved session principal (the acting staff user, for the log line only).</param>
    /// <param name="service">The edit service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 400, 401, 404, 409 or 415.</returns>
    private static async Task<IResult> PatchPersonaAsync(
        Guid personaId,
        HttpRequest request,
        ClaimsPrincipal user,
        [FromServices] PersonaProfileEditService service,
        CancellationToken cancellationToken)
    {
        // Gate-1 L-1: only a JSON body is a merge-patch. Checked after the auth gates (they run first), before
        // anything is read.
        if (!HasAcceptedContentType(request))
        {
            return Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType);
        }

        var body = await ReadBodyAsync(request, cancellationToken);
        if (body.TooLarge)
        {
            return Results.BadRequest(PersonaAdminMessages.BodyTooLarge);
        }

        PersonaProfilePatch? patch;
        string? error;
        try
        {
            using var document = JsonDocument.Parse(body.Bytes);
            if (!PersonaProfilePatchParser.TryParse(document.RootElement, out patch, out error))
            {
                return Results.BadRequest(error);
            }
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            // Missing, empty or malformed JSON (JsonException), or text that is not valid UTF-8 / UTF-16 — invalid
            // bytes, or a lone-surrogate escape such as a half emoji cut by .slice() — which System.Text.Json only
            // reports when a name or string value is read (InvalidOperationException; Gate-1 M-1). Only the parse
            // and the pure parser run in this block, so nothing else can raise these here. The exception text is
            // never echoed.
            return Results.BadRequest(PersonaAdminMessages.BodyNotObject);
        }

        // The staff user id comes from the principal SessionAuthenticationMiddleware resolved server-side, never
        // from the request. The filters have already verified it is a live, assigned controller session.
        var staffUserId = SessionPrincipal.Read(user)?.StaffUserId;

        var result = await service.EditAsync(personaId, patch, staffUserId, cancellationToken);

        return result.Outcome switch
        {
            PersonaProfileEditOutcome.Updated => Results.Ok(result.Persona),
            PersonaProfileEditOutcome.Invalid => Results.BadRequest(result.Error),

            // Same response for an unknown id and another exercise's id, so it does not reveal that a
            // cross-exercise persona exists (COR-001).
            PersonaProfileEditOutcome.NotFound => Results.NotFound(),
            PersonaProfileEditOutcome.ScopeUnresolved => Results.Unauthorized(),

            // persona-management 03: a handle that can no longer change, or that another persona holds.
            PersonaProfileEditOutcome.Conflict => Results.Conflict(result.Error),

            // Unreachable: every outcome is handled above. Fail closed rather than fall through to a 200.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// Reads and validates the create body, then creates the persona (persona-management 03). The filters have already
    /// authorized an assigned, non-read-only planner or controller; the body is read only now, after every gate.
    /// </summary>
    /// <param name="request">The request whose body is the persona to create.</param>
    /// <param name="user">The server-resolved session principal (the creating staff user).</param>
    /// <param name="service">The create service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>201, 400, 401, 409 or 415.</returns>
    internal static async Task<IResult> CreatePersonaAsync(
        HttpRequest request,
        ClaimsPrincipal user,
        [FromServices] PersonaCreateService service,
        CancellationToken cancellationToken)
    {
        // The creator comes from the principal SessionAuthenticationMiddleware resolved server-side, never the body.
        // Fail closed: a session that passed the gates but carries no staff user id writes nothing (401), so every
        // staff-created persona records its creator. Checked before the body is read.
        if (SessionPrincipal.Read(user)?.StaffUserId is not { } staffUserId || staffUserId == Guid.Empty)
        {
            return Results.Unauthorized();
        }

        if (!HasAcceptedContentType(request))
        {
            return Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType);
        }

        var body = await ReadBodyAsync(request, cancellationToken);
        if (body.TooLarge)
        {
            return Results.BadRequest(PersonaAdminMessages.BodyTooLarge);
        }

        PersonaCreateRequest? create;
        string? error;
        try
        {
            using var document = JsonDocument.Parse(body.Bytes);
            if (!PersonaCreateRequestParser.TryParse(document.RootElement, out create, out error))
            {
                return Results.BadRequest(error);
            }
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            // Same reasoning as the PATCH: malformed JSON or invalid UTF-8 / UTF-16; the exception text is never echoed.
            return Results.BadRequest(PersonaAdminMessages.CreateBodyNotObject);
        }

        var result = await service.CreateAsync(create, staffUserId, cancellationToken);

        return result.Outcome switch
        {
            // No Location header: there is no GET at /api/staff/personas/{id} (the console reads GET /api/personas).
            PersonaCreateOutcome.Created => Results.Json(result.Persona, statusCode: StatusCodes.Status201Created),
            PersonaCreateOutcome.Invalid => Results.BadRequest(result.Error),
            PersonaCreateOutcome.Conflict => Results.Conflict(result.Error),
            PersonaCreateOutcome.ScopeUnresolved => Results.Unauthorized(),

            // Unreachable: every outcome is handled above. Fail closed rather than fall through to a 201.
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>
    /// <c>GET /api/staff/personas/{personaId}/used</c> (#1122): whether the persona has been used, so the edit dialog can
    /// show its type and audience size read-only. An unknown id and another exercise's id both answer 404 (COR-001).
    /// </summary>
    private static async Task<IResult> GetPersonaUsedAsync(
        Guid personaId,
        [FromServices] PersonaProfileEditService service,
        CancellationToken cancellationToken) =>
        await service.IsUsedAsync(personaId, cancellationToken) is { } used
            ? Results.Ok(new { used })
            : Results.NotFound();

    /// <summary>
    /// Archives a persona (#53; soft, idempotent). 200 with the staff read-back; 404 for an unknown or another exercise's
    /// id; 409 while an active participant enrollment names the persona.
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="user">The server-resolved session principal (the acting staff user, for the log line only).</param>
    /// <param name="service">The lifecycle service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 401, 404 or 409.</returns>
    private static async Task<IResult> ArchivePersonaAsync(
        Guid personaId,
        ClaimsPrincipal user,
        [FromServices] PersonaLifecycleService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.ArchiveAsync(personaId, SessionPrincipal.Read(user)?.StaffUserId, cancellationToken));

    /// <summary>Restores an archived persona (#53; idempotent). 200 with the staff read-back; 404 for an unknown id.</summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="user">The server-resolved session principal (the acting staff user, for the log line only).</param>
    /// <param name="service">The lifecycle service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 401 or 404.</returns>
    private static async Task<IResult> RestorePersonaAsync(
        Guid personaId,
        ClaimsPrincipal user,
        [FromServices] PersonaLifecycleService service,
        CancellationToken cancellationToken) =>
        ToResult(await service.RestoreAsync(personaId, SessionPrincipal.Read(user)?.StaffUserId, cancellationToken));

    /// <summary>
    /// Switches a persona into or out of the AI cast (persona-management 07, #971). The body is
    /// <c>{ "castable": true|false }</c>, read only after every gate. 200 with the staff read-back (the same value again
    /// is a 200 that writes nothing); 400 for any other body; 404 for an unknown or another exercise's id; 409 when
    /// switching on an archived or participant-bound persona; 415 for a non-JSON content type.
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="request">The request whose body carries the new value.</param>
    /// <param name="user">The server-resolved session principal (the acting staff user, the audit actor).</param>
    /// <param name="service">The lifecycle service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>200, 400, 401, 404, 409 or 415.</returns>
    private static async Task<IResult> SetCastableAsync(
        Guid personaId,
        HttpRequest request,
        ClaimsPrincipal user,
        [FromServices] PersonaLifecycleService service,
        CancellationToken cancellationToken)
    {
        if (!HasAcceptedContentType(request))
        {
            return Results.Json(PersonaAdminMessages.UnsupportedContentType, statusCode: StatusCodes.Status415UnsupportedMediaType);
        }

        var body = await ReadBodyAsync(request, cancellationToken);
        if (body.TooLarge)
        {
            return Results.BadRequest(PersonaAdminMessages.BodyTooLarge);
        }

        if (!TryReadCastable(body.Bytes, out var castable))
        {
            return Results.BadRequest(PersonaAdminMessages.CastBodyInvalid);
        }

        return ToResult(await service.SetCastableAsync(
            personaId, castable, SessionPrincipal.Read(user)?.StaffUserId, cancellationToken));
    }

    /// <summary>
    /// Reads a cast-toggle body: exactly one property, <c>castable</c>, holding <c>true</c> or <c>false</c>. Anything
    /// else (malformed JSON, invalid UTF-8, another property, a string or null value) answers <c>false</c>.
    /// </summary>
    /// <param name="bytes">The body.</param>
    /// <param name="castable">The value read.</param>
    /// <returns><c>true</c> when the body is valid.</returns>
    internal static bool TryReadCastable(byte[] bytes, out bool castable)
    {
        castable = false;
        try
        {
            using var document = JsonDocument.Parse(bytes);
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
            {
                return false;
            }

            var seen = false;
            foreach (var property in root.EnumerateObject())
            {
                if (seen
                    || !string.Equals(property.Name, "castable", StringComparison.Ordinal)
                    || property.Value.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                {
                    return false;
                }

                castable = property.Value.GetBoolean();
                seen = true;
            }

            return seen;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException)
        {
            // Same reasoning as the PATCH: malformed JSON or invalid UTF-8 / UTF-16; the exception text is never echoed.
            return false;
        }
    }

    /// <summary>
    /// Saves a persona to the organization's library as a new template (#53). The persona gates have authorized a planner
    /// or controller of this exercise; the TEMPLATE write gate is checked here, before the persona is looked up, so a
    /// caller without it learns nothing (403). 201 with the template; 400 when the persona has no voice notes; 404 for an
    /// unknown or another exercise's persona; 409 when the handle is taken in the library.
    /// </summary>
    /// <param name="personaId">The persona (route).</param>
    /// <param name="access">The persona-library access resolver (template write gate).</param>
    /// <param name="service">The lifecycle service.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>201, 400, 401, 403, 404 or 409.</returns>
    private static async Task<IResult> SaveToLibraryAsync(
        Guid personaId,
        [FromServices] PersonaLibraryAccess access,
        [FromServices] PersonaLifecycleService service,
        CancellationToken cancellationToken)
    {
        var decision = await access.ResolveAsync(PersonaLibraryGate.Write, cancellationToken);
        if (decision.Caller is not { } caller)
        {
            return decision.Refusal == PersonaLibraryRefusal.Unauthenticated
                ? Results.Unauthorized()
                : Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        var result = await service.SaveToLibraryAsync(personaId, caller, cancellationToken);
        return result.Outcome switch
        {
            PersonaLifecycleOutcome.Saved => Results.Json(result.Template, statusCode: StatusCodes.Status201Created),
            PersonaLifecycleOutcome.Invalid => Results.BadRequest(result.Error),
            PersonaLifecycleOutcome.NotFound => Results.NotFound(),
            PersonaLifecycleOutcome.Conflict => Results.Conflict(result.Error),
            PersonaLifecycleOutcome.ScopeUnresolved => Results.Unauthorized(),
            _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
        };
    }

    /// <summary>Maps an archive / restore / cast-toggle result to its status.</summary>
    /// <param name="result">The service result.</param>
    /// <returns>The HTTP result.</returns>
    private static IResult ToResult(PersonaLifecycleResult result) => result.Outcome switch
    {
        PersonaLifecycleOutcome.Updated => Results.Ok(result.Persona),
        PersonaLifecycleOutcome.NotFound => Results.NotFound(),
        PersonaLifecycleOutcome.Conflict => Results.Conflict(result.Error),
        PersonaLifecycleOutcome.ScopeUnresolved => Results.Unauthorized(),

        // Unreachable: archive / restore / cast toggle never answer another outcome. Fail closed rather than fall through
        // to a 200.
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>
    /// Whether the request declares <see cref="JsonContentType"/> or <see cref="MergePatchContentType"/>
    /// (parameters such as <c>charset</c> allowed; media type compared case-insensitively). A missing or
    /// unparseable <c>Content-Type</c> is not accepted.
    /// </summary>
    /// <param name="request">The request.</param>
    /// <returns><c>true</c> when the content type is one of the two accepted JSON types.</returns>
    internal static bool HasAcceptedContentType(HttpRequest request)
    {
        if (!MediaTypeHeaderValue.TryParse(request.ContentType, out var contentType))
        {
            return false;
        }

        var mediaType = contentType.MediaType.Value;
        return string.Equals(mediaType, JsonContentType, StringComparison.OrdinalIgnoreCase)
            || string.Equals(mediaType, MergePatchContentType, StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>
    /// Reads the request body up to <see cref="MaxBodyBytes"/>. Stops reading (and reports
    /// <see cref="BodyRead.TooLarge"/>) as soon as the cap is crossed, so an oversized body is never buffered.
    /// </summary>
    /// <param name="request">The request.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The body bytes, or a too-large marker.</returns>
    internal static Task<BodyRead> ReadBodyAsync(HttpRequest request, CancellationToken cancellationToken) =>
        ReadBodyAsync(request, MaxBodyBytes, cancellationToken);

    /// <summary>
    /// Reads the request body up to <paramref name="maxBytes"/> (persona-management 04: the history add body is larger).
    /// Stops reading as soon as the cap is crossed, so an oversized body is never buffered.
    /// </summary>
    /// <param name="request">The request.</param>
    /// <param name="maxBytes">The cap.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The body bytes, or a too-large marker.</returns>
    internal static async Task<BodyRead> ReadBodyAsync(HttpRequest request, int maxBytes, CancellationToken cancellationToken)
    {
        if (request.ContentLength > maxBytes)
        {
            return BodyRead.Oversized;
        }

        using var buffer = new MemoryStream();
        var chunk = new byte[4096];
        int read;
        while ((read = await request.Body.ReadAsync(chunk, cancellationToken)) > 0)
        {
            if (buffer.Length + read > maxBytes)
            {
                return BodyRead.Oversized;
            }

            buffer.Write(chunk, 0, read);
        }

        return new BodyRead(buffer.ToArray(), TooLarge: false);
    }

    /// <summary>The outcome of reading the body.</summary>
    /// <param name="Bytes">The body (empty when too large).</param>
    /// <param name="TooLarge"><c>true</c> when the body exceeded <see cref="MaxBodyBytes"/>.</param>
    internal sealed record BodyRead(byte[] Bytes, bool TooLarge)
    {
        public static BodyRead Oversized { get; } = new([], TooLarge: true);
    }
}
