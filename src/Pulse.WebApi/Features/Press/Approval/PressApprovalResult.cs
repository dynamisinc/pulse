namespace Pulse.WebApi.Features.Press.Approval;

/// <summary>What an approval route came to (press-room story 06).</summary>
public enum PressApprovalOutcome
{
    /// <summary>200 with the value.</summary>
    Ok,

    /// <summary>401: no resolved scope or session.</summary>
    Unauthorized,

    /// <summary>403: self-approval refused.</summary>
    Forbidden,

    /// <summary>404, bare: unknown, cross-exercise, never requested, or the caller is not routed for it.</summary>
    NotFound,

    /// <summary>400 with the reasons.</summary>
    Invalid,

    /// <summary>409 with the reasons: not pending, a stale version, or a publish the funnel refused after the approval.</summary>
    Conflict,
}

/// <summary>The result of a <see cref="PressApprovalService"/> route.</summary>
/// <typeparam name="T">The success value.</typeparam>
/// <param name="Outcome">The outcome.</param>
/// <param name="Value">The value on 200.</param>
/// <param name="Errors">The reasons (400 / 409).</param>
public sealed record PressApprovalResult<T>(PressApprovalOutcome Outcome, T? Value, IReadOnlyList<string> Errors)
    where T : class;

/// <summary>Builds <see cref="PressApprovalResult{T}"/>s.</summary>
public static class PressApprovalResult
{
    /// <summary>A 200.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="value">The value.</param>
    /// <returns>The result.</returns>
    public static PressApprovalResult<T> Ok<T>(T value)
        where T : class => new(PressApprovalOutcome.Ok, value, []);

    /// <summary>A refusal.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="outcome">The outcome.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static PressApprovalResult<T> Refused<T>(PressApprovalOutcome outcome, params string[] errors)
        where T : class => new(outcome, null, errors);
}
