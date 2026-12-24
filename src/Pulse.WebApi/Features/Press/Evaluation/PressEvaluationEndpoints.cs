namespace Pulse.WebApi.Features.Press.Evaluation;

using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Pulse.WebApi.Features.Channels.Contracts;
using Pulse.WebApi.Features.Channels.Enablement;
using Pulse.WebApi.Features.Identity.EasyLogin;
using Pulse.WebApi.Features.Press.Authoring;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Press-room story 12 (#748): the evaluator read model routes (staff) and the composer's capture disclosure (participant),
/// plus their registrations. Called from <c>AddPress()</c> / <c>MapPress()</c>, so the orchestrator-owned <c>Program.cs</c>
/// needs no new line.
/// </summary>
/// <remarks>
/// <para>
/// <b>Evaluation (staff only).</b> <see cref="PressEvaluatorRoleFilter"/> admits an evaluator or controller enrolled on the
/// resolved exercise; a participant gets 403. The releases are the resolved exercise's only, and another exercise's release id
/// is the same bare 404 as an unknown one (XC-001). The responses are staff DTOs (wall + scenario time, acting humans).
/// </para>
/// <para>
/// <b>Disclosure (participant).</b> Behind the press participant-session filter and the channel gate, like every
/// <c>/api/press/*</c> participant route; text only.
/// </para>
/// </remarks>
public static class PressEvaluationEndpoints
{
    /// <summary>The evaluator releases list.</summary>
    public const string ReleasesRoute = "/api/press/evaluation/releases";

    /// <summary>One release with its edit timeline.</summary>
    public const string ReleaseRoute = "/api/press/evaluation/releases/{id:guid}";

    /// <summary>
    /// One revision's full before/after snapshots. <c>{number}</c> carries no route constraint, so a non-number still reaches
    /// the role gate first (and is then the bare 404) rather than falling out of routing.
    /// </summary>
    public const string RevisionRoute = "/api/press/evaluation/releases/{id:guid}/revisions/{number}";

    /// <summary>The composer's capture disclosure (NFR-007).</summary>
    public const string DisclosureRoute = "/api/press/disclosure";

    /// <summary>
    /// Registers story 12's services: the reaction observer (an F04 <see cref="IContentPublishedObserver"/>), the audit-trail
    /// reader (<see cref="TelemetryReleaseAuditReader"/>: the embargo and approval events from the telemetry store), the
    /// disclosure source and the read model. TryAdd throughout, so another <see cref="IReleaseAuditReader"/> registered first
    /// (or with <c>Replace</c>) wins.
    /// </summary>
    /// <param name="services">The service collection.</param>
    /// <returns>The same collection, for chaining.</returns>
    public static IServiceCollection AddPressEvaluation(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);

        services.TryAddEnumerable(ServiceDescriptor.Scoped<IContentPublishedObserver, PressReleaseObserver>());
        services.TryAddScoped<IReleaseAuditReader, TelemetryReleaseAuditReader>();
        services.TryAddScoped<IPressDisclosureSource, WireRoomPressDisclosureSource>();
        services.TryAddScoped<ReleaseEvaluationService>();
        services.TryAddScoped<ReleaseCrossPostRequests>();

        // The hooks' registrations (cold review S-a: counted without a scope; a throwing constructor skips only its own hook),
        // and the shared read of the release's exercise row for each hook scope's tenant (W-B).
        services.TryAddSingleton(new ReleaseReactionHookRegistrations(services));
        services.TryAddScoped<ExerciseFactsReader>();
        return services;
    }

    /// <summary>Maps the evaluation routes and the disclosure route.</summary>
    /// <param name="endpoints">The route builder.</param>
    /// <returns>The same route builder, for chaining.</returns>
    public static IEndpointRouteBuilder MapPressEvaluation(this IEndpointRouteBuilder endpoints)
    {
        ArgumentNullException.ThrowIfNull(endpoints);

        var staff = endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<PressEvaluatorRoleFilter>();
        staff.MapGet(ReleasesRoute, ListAsync);
        staff.MapGet(ReleaseRoute, GetAsync);
        staff.MapGet(RevisionRoute, GetRevisionAsync);

        endpoints
            .MapGroup(string.Empty)
            .AddEndpointFilter<PressParticipantSessionFilter>()
            .RequireChannelEnabled(ChannelVocabulary.Press)
            .MapGet(DisclosureRoute, GetDisclosureAsync);

        return endpoints;
    }

    private static async Task<IResult> ListAsync(
        [FromServices] ReleaseEvaluationService service, CancellationToken cancellationToken) =>
        ToResult(await service.ListAsync(cancellationToken));

    private static async Task<IResult> GetAsync(
        Guid id, [FromServices] ReleaseEvaluationService service, CancellationToken cancellationToken) =>
        ToResult(await service.GetAsync(id, cancellationToken));

    private static async Task<IResult> GetRevisionAsync(
        Guid id, string number, [FromServices] ReleaseEvaluationService service, CancellationToken cancellationToken) =>
        int.TryParse(number, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var revision)
            ? ToResult(await service.GetRevisionAsync(id, revision, cancellationToken))
            : Results.NotFound();

    private static async Task<IResult> GetDisclosureAsync(
        [FromServices] IPressDisclosureSource source, CancellationToken cancellationToken) =>
        Results.Json(new PressDisclosureDto { Text = await source.GetTextAsync(cancellationToken) });

    /// <summary>Maps a read result to its status: 200 with the DTO, 401 without a scope, the bare 404 otherwise.</summary>
    /// <typeparam name="T">The DTO.</typeparam>
    /// <param name="result">The result.</param>
    /// <returns>The HTTP result.</returns>
    internal static IResult ToResult<T>(ReleaseEvaluationResult<T> result)
        where T : class
    {
        ArgumentNullException.ThrowIfNull(result);
        return result.Outcome switch
        {
            ReleaseEvaluationOutcome.Ok => Results.Json(result.Value),
            ReleaseEvaluationOutcome.Unauthorized => Results.Unauthorized(),
            _ => Results.NotFound(),
        };
    }
}
