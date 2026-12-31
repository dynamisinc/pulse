namespace Pulse.WebApi.Features.Identity.PersonalLinks;

using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pulse.WebApi.Features.EngineRuntime;
using Pulse.WebApi.Features.Identity.Credentials;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The four staff routes over one participant's access (easy-login/03, frozen contract):
/// <c>POST /api/staff/roster/{id}/link/reissue</c>, <c>…/link/revoke</c>, <c>…/disable</c> and <c>…/enable</c>, plus the
/// two credential routes of identity-auth-roles/21 (#576, decisions 7 and 8), <c>…/password-reset</c> and
/// <c>…/temporary-password</c> (<see cref="ParticipantCredentialAdminService"/>). Mapped by
/// <see cref="PersonalLinkExtensions.MapPersonalLinkEndpoints"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Gate (EL-13).</b> Every route sits behind <see cref="EngineCockpitStaffAuthorizationFilter"/> then
/// <see cref="RosterStaffRoleFilter"/>: <c>401</c> with no staff session or no resolved scope, <c>403</c> when not
/// assigned to the resolved exercise or not a controller/planner there. Participants and anonymous callers never reach
/// a handler.
/// </para>
/// <para>
/// <b>No exercise id anywhere.</b> <c>{id}</c> is the participant's account id, declared <c>{id:guid}</c> so a malformed
/// id is a 404 like an unknown one; the exercise is always the server-resolved scope, and an account from another
/// exercise is the same <c>404</c> ProblemDetails as an unknown id.
/// </para>
/// <para>
/// <b>Responses.</b> <c>200</c> <see cref="RosterActionResultDto"/> (its <c>link.joinUrl</c> is a secret, returned to
/// staff only); <c>404</c> ProblemDetails with a readable <c>detail</c>; <c>409</c> ProblemDetails for a reissue while the
/// exercise does not accept personal links. Every response carries
/// <c>Cache-Control: no-store</c>.
/// </para>
/// <para>
/// <b>Credential routes (#576).</b> <c>POST …/password-reset</c>: <c>200 {"resetUrl":"…"}</c> once (an account-keyed reset
/// link, <c>{FrontendBaseUrl}/reset#token=…</c>, also emailed when a mailer is configured and the account has an email);
/// <c>409 {"error":"account-disabled"}</c>; <c>503 {"error":"reset-link-unavailable"}</c> without a frontend base URL.
/// <c>POST …/temporary-password</c>: <c>200 {"temporaryPassword":"…","expiresAt":"ISO-8601"}</c> once;
/// <c>409 {"error":"account-has-email"}</c> or <c>409 {"error":"account-disabled"}</c>. Both answer
/// <c>409 {"error":"passwords-off"}</c> while the exercise does not accept passwords, and the BARE <c>404</c> (no
/// body) for an unknown id or another exercise's — the design doc's bare-404 pattern, unlike the four easy-login routes'
/// ProblemDetails.
/// </para>
/// </remarks>
public static class ParticipantAccessEndpoints
{
    /// <summary>The route group prefix: one participant on the roster, by account id.</summary>
    public const string ParticipantRoute = "/api/staff/roster/{id:guid}";

    /// <summary>The participant admin reset route suffix (identity-auth-roles/21, decision 7).</summary>
    public const string PasswordResetSuffix = "/password-reset";

    /// <summary>The temporary-password route suffix (identity-auth-roles/21, decision 8).</summary>
    public const string TemporaryPasswordSuffix = "/temporary-password";

    /// <summary>The readable 404 detail, identical for an unknown id and another exercise's id.</summary>
    public const string NotFoundDetail = "No participant with that id is on this exercise's roster.";

    /// <summary>Maps the four staff routes behind the staff and roster-role gates.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The route group (for tests that inspect its endpoints).</returns>
    internal static RouteGroupBuilder MapParticipantAccessEndpoints(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        // Order matters: no-store first so even a 401/403 is not cached, then assigned staff, then controller/planner.
        var participant = endpoints
            .MapGroup(ParticipantRoute)
            .AddEndpointFilter<NoStoreEndpointFilter>()
            .AddEndpointFilter<EngineCockpitStaffAuthorizationFilter>()
            .AddEndpointFilter<RosterStaffRoleFilter>();

        participant.MapPost("/link/reissue", ReissueAsync);
        participant.MapPost("/link/revoke", RevokeAsync);
        participant.MapPost("/disable", DisableAsync);
        participant.MapPost("/enable", EnableAsync);
        participant.MapPost(PasswordResetSuffix, PasswordResetAsync);
        participant.MapPost(TemporaryPasswordSuffix, TemporaryPasswordAsync);

        return participant;
    }

    private static async Task<IResult> ReissueAsync(
        Guid id, [FromServices] ParticipantAccessService service, CancellationToken cancellationToken) =>
        ToResult(await service.ReissueAsync(id, cancellationToken));

    private static async Task<IResult> RevokeAsync(
        Guid id, [FromServices] ParticipantAccessService service, CancellationToken cancellationToken) =>
        ToResult(await service.RevokeAsync(id, cancellationToken));

    private static async Task<IResult> DisableAsync(
        Guid id, [FromServices] ParticipantAccessService service, CancellationToken cancellationToken) =>
        ToResult(await service.DisableAsync(id, cancellationToken));

    private static async Task<IResult> EnableAsync(
        Guid id, [FromServices] ParticipantAccessService service, CancellationToken cancellationToken) =>
        ToResult(await service.EnableAsync(id, cancellationToken));

    private static async Task<IResult> PasswordResetAsync(
        Guid id, [FromServices] ParticipantCredentialAdminService service, CancellationToken cancellationToken) =>
        ToCredentialResult(await service.IssueResetLinkAsync(id, cancellationToken));

    private static async Task<IResult> TemporaryPasswordAsync(
        Guid id, [FromServices] ParticipantCredentialAdminService service, CancellationToken cancellationToken) =>
        ToCredentialResult(await service.SetTemporaryPasswordAsync(id, cancellationToken));

    /// <summary>Maps a credential action's result to its status: fail closed, never a default 200.</summary>
    private static IResult ToCredentialResult(ParticipantCredentialAdminResult result) => result.Outcome switch
    {
        ParticipantCredentialAdminOutcome.ResetLink when result.ResetUrl is { } resetUrl =>
            Results.Ok(new PasswordResetLinkDto { ResetUrl = resetUrl }),
        ParticipantCredentialAdminOutcome.TemporaryPassword when result.Password is { } password && result.ExpiresAt is { } expiresAt =>
            Results.Ok(new ParticipantTemporaryPasswordDto { TemporaryPassword = password, ExpiresAt = expiresAt.ToUniversalTime().ToString("O", System.Globalization.CultureInfo.InvariantCulture) }),
        ParticipantCredentialAdminOutcome.Unauthenticated => Results.Unauthorized(),
        ParticipantCredentialAdminOutcome.NotFound => Results.NotFound(),
        ParticipantCredentialAdminOutcome.Conflict => Results.Conflict(new CredentialErrorDto { Error = result.Error ?? string.Empty }),
        ParticipantCredentialAdminOutcome.Unavailable => Results.Json(
            new CredentialErrorDto { Error = result.Error ?? AdminPasswordResetService.LinkUnavailableError },
            statusCode: StatusCodes.Status503ServiceUnavailable),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };

    /// <summary>Maps a service result to its status: fail closed, never a default 200.</summary>
    private static IResult ToResult(ParticipantAccessResult result) => result.Outcome switch
    {
        ParticipantAccessOutcome.Ok when result.Body is { } body => Results.Ok(body),
        ParticipantAccessOutcome.NotFound => Results.Problem(detail: NotFoundDetail, statusCode: StatusCodes.Status404NotFound),
        ParticipantAccessOutcome.Unauthenticated => Results.Unauthorized(),
        ParticipantAccessOutcome.PersonalLinksOff => Results.Problem(
            detail: "Personal links are off for this exercise. Turn them on under Exercise Settings, Sign-in methods.",
            statusCode: StatusCodes.Status409Conflict),
        _ => Results.StatusCode(StatusCodes.Status500InternalServerError),
    };
}
