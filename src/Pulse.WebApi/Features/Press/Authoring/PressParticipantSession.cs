namespace Pulse.WebApi.Features.Press.Authoring;

using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Identity.Sessions;

/// <summary>
/// Who is calling a <c>/api/press/*</c> route, from the SESSION alone (COR-001, COR-018; press-room story 04): a live
/// <c>participant</c> session bound to the resolved exercise, with its acting human. Staff, shared read-only and org-scope
/// sessions are not authors (staff publish as an org through F07, story 13), so they are refused here.
/// </summary>
public static class PressParticipantSession
{
    /// <summary>The session kind an author must hold.</summary>
    public const string ParticipantKind = "participant";

    private const string ItemKey = "pulse:press-author-human";

    /// <summary>Resolves the author of <paramref name="httpContext"/>.</summary>
    /// <param name="httpContext">The request (its principal was populated by the session middleware).</param>
    /// <param name="exerciseContext">The server-resolved exercise scope.</param>
    /// <returns>The resolution: unauthenticated, forbidden, or the acting human.</returns>
    public static PressSessionResolution Resolve(HttpContext httpContext, IExerciseContext exerciseContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);

        var identity = SessionPrincipal.Read(httpContext.User);
        var scope = exerciseContext.CurrentExerciseId;
        if (identity is null || scope is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return PressSessionResolution.Unauthenticated;
        }

        if (!string.Equals(identity.Kind, ParticipantKind, StringComparison.Ordinal)
            || identity.StaffUserId is not null
            || identity.ExerciseId != exerciseId
            || string.IsNullOrWhiteSpace(identity.ActingHumanId))
        {
            return PressSessionResolution.Forbidden;
        }

        return PressSessionResolution.Author(identity.ActingHumanId);
    }

    /// <summary>Records the resolved author on the request (the filter does this once).</summary>
    /// <param name="httpContext">The request.</param>
    /// <param name="humanId">The acting human.</param>
    public static void Remember(HttpContext httpContext, string humanId)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        httpContext.Items[ItemKey] = humanId;
    }

    /// <summary>The author recorded by <see cref="PressParticipantSessionFilter"/>, or null when the filter did not run.</summary>
    /// <param name="httpContext">The request.</param>
    /// <returns>The acting human, or null.</returns>
    public static string? HumanOf(HttpContext httpContext)
    {
        ArgumentNullException.ThrowIfNull(httpContext);
        return httpContext.Items.TryGetValue(ItemKey, out var value) && value is string { Length: > 0 } humanId ? humanId : null;
    }
}

/// <summary>The outcome of <see cref="PressParticipantSession.Resolve"/>.</summary>
public sealed record PressSessionResolution
{
    private PressSessionResolution(int status, string? humanId)
    {
        Status = status;
        HumanId = humanId;
    }

    /// <summary>No authenticated session or no resolved scope (401).</summary>
    public static PressSessionResolution Unauthenticated { get; } = new(StatusCodes.Status401Unauthorized, null);

    /// <summary>An authenticated session that is not a participant author in this exercise (403).</summary>
    public static PressSessionResolution Forbidden { get; } = new(StatusCodes.Status403Forbidden, null);

    /// <summary>The refusal status, or 200 for an author.</summary>
    public int Status { get; }

    /// <summary>The acting human when the caller is an author, else null.</summary>
    public string? HumanId { get; }

    /// <summary>An author.</summary>
    /// <param name="humanId">The acting human.</param>
    /// <returns>The resolution.</returns>
    public static PressSessionResolution Author(string humanId) => new(StatusCodes.Status200OK, humanId);
}

/// <summary>
/// The outermost filter on every <c>/api/press/*</c> route (press-room story 04): no session or no scope → 401; any session
/// that is not a participant bound to the resolved exercise → 403. It runs BEFORE <c>RequireChannelEnabled("press")</c>,
/// so a staff session (which that gate would wave through) never reaches a press handler.
/// </summary>
public sealed class PressParticipantSessionFilter : IEndpointFilter
{
    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var httpContext = context.HttpContext;
        var resolution = PressParticipantSession.Resolve(
            httpContext, httpContext.RequestServices.GetRequiredService<IExerciseContext>());
        if (resolution.HumanId is not { } humanId)
        {
            return resolution.Status == StatusCodes.Status401Unauthorized
                ? Results.Unauthorized()
                : Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        PressParticipantSession.Remember(httpContext, humanId);
        return await next(context);
    }
}
