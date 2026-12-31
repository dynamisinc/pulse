namespace Pulse.WebApi.Features.Evaluation;

using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Identity.RoleMatrix;
using Pulse.WebApi.Features.Press.Evaluation;

/// <summary>
/// The product rules of evaluator notes (evaluator-tools story 02), in one place: who writes them, who sees them, the
/// categories, the anchor kinds and the body limit. The product owner approved these defaults on 30 Dec 2026 (open
/// questions 1 to 5 of the story); a different answer is a change here, plus the tests that pin it.
/// </summary>
/// <remarks>
/// <para>
/// <b>Roles.</b> Evaluators only, to write and to see (open question 1). <see cref="Readers"/> must stay inside the
/// timeline gate's admitted roles (<see cref="PressEvaluatorRoleFilter.Admitted"/>), or a reader could never reach the
/// route; the gate itself is unchanged. A controller reads the timeline with the note source left out server-side.
/// </para>
/// <para>
/// <b>A moment is "now"</b> (open question 3): the server's current scenario time when the note is written, read from the
/// app's scenario clock (frozen while the clock is frozen), else the exercise's stored scenario time, else the server
/// clock. A client never supplies a time. <b>No telemetry event</b> (open question 4): an explicit exception to XC-004 for
/// this slice; the note row is the record. <b>No edit or delete</b> route.
/// </para>
/// </remarks>
public static class EvaluatorNotePolicy
{
    /// <summary>The <c>strength</c> category.</summary>
    public const string CategoryStrength = "strength";

    /// <summary>The <c>improvement</c> category.</summary>
    public const string CategoryImprovement = "improvement";

    /// <summary>The <c>observation</c> category, stored when a request omits one (open question 2).</summary>
    public const string CategoryObservation = EvaluatorNote.DefaultCategory;

    /// <summary>A note about a social post or reply (taken-down posts included).</summary>
    public const string AnchorPost = "post";

    /// <summary>A note about the current scenario moment.</summary>
    public const string AnchorMoment = "moment";

    /// <summary>The longest body after normalisation and trimming, in UTF-16 characters (open question 5).</summary>
    public const int MaxBodyLength = EvaluatorNote.MaxBodyLength;

    /// <summary>The longest anchor-post excerpt on a note row, ellipsis included.</summary>
    public const int AnchorExcerptMaxLength = 140;

    /// <summary>The roles that may write a note.</summary>
    public static IReadOnlySet<string> Writers { get; } =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { EnrollmentRoles.Evaluator };

    /// <summary>The roles whose timeline includes note rows (every evaluator's notes, author shown).</summary>
    public static IReadOnlySet<string> Readers { get; } =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase) { EnrollmentRoles.Evaluator };

    /// <summary>Every accepted category (exact, lower case).</summary>
    public static IReadOnlySet<string> Categories { get; } =
        new HashSet<string>(StringComparer.Ordinal) { CategoryStrength, CategoryImprovement, CategoryObservation };

    /// <summary>Every accepted anchor kind (exact, lower case).</summary>
    public static IReadOnlySet<string> AnchorKinds { get; } =
        new HashSet<string>(StringComparer.Ordinal) { AnchorPost, AnchorMoment };

    /// <summary>Whether <paramref name="caller"/>'s timeline includes note rows.</summary>
    /// <param name="caller">The caller's live role on the resolved exercise.</param>
    /// <returns><c>true</c> only for an enrolled caller in one of <see cref="Readers"/>.</returns>
    public static bool MayRead(ExerciseCallerRole caller)
    {
        ArgumentNullException.ThrowIfNull(caller);
        return caller.Holds(Readers);
    }
}
