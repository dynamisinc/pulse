namespace Pulse.WebApi.Features.Evaluation;

using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Identity.Sessions;
using Pulse.WebApi.Features.Press.Evaluation;

/// <summary>
/// The role gate on <c>POST /api/evaluation/notes</c> (evaluator-tools story 02, B4): only a caller enrolled on the
/// server-resolved exercise in one of <see cref="EvaluatorNotePolicy.Writers"/> (evaluators) writes a note. It mirrors
/// <see cref="PressEvaluatorRoleFilter"/>, which admits controllers too and so cannot gate this write.
/// </summary>
/// <remarks>
/// Fail closed, in order, exactly as the timeline gate answers: a participant, PIO or shared read-only session → <c>403</c>;
/// no session, a staff principal whose staff session does not resolve, or a staff session with no resolved exercise (org
/// scope) → <c>401</c>; a staff session not enrolled on the exercise (an org admin included), or enrolled as a controller
/// or planner → <c>403</c>. The gate runs before the body is read and reads no request value, so a refusal writes nothing
/// and discloses nothing.
/// </remarks>
public sealed class EvaluatorNoteWriterRoleFilter : IEndpointFilter
{
    /// <inheritdoc />
    public async ValueTask<object?> InvokeAsync(EndpointFilterInvocationContext context, EndpointFilterDelegate next)
    {
        ArgumentNullException.ThrowIfNull(context);
        ArgumentNullException.ThrowIfNull(next);

        var caller = await ExerciseCallerRole.ResolveAsync(context.HttpContext);
        if (caller.Holds(EvaluatorNotePolicy.Writers))
        {
            return await next(context);
        }

        if (caller.Outcome == ExerciseCallerOutcome.NoStaffSession
            && PressEvaluatorRoleFilter.IsNonStaffIdentity(SessionPrincipal.Read(context.HttpContext.User)))
        {
            return Results.StatusCode(StatusCodes.Status403Forbidden);
        }

        return caller.Refusal();
    }
}
