namespace Pulse.WebApi.Features.Press.Publishing;

using Pulse.WebApi.Features.Press.Contracts;

/// <summary>What a <see cref="ReleasePublishService"/> call came to; the endpoint maps it onto exactly one status.</summary>
public enum ReleasePublishOutcome
{
    /// <summary>200 with the value.</summary>
    Ok,

    /// <summary>202: the approval gate held the publish or schedule (story 06); nothing went out.</summary>
    Held,

    /// <summary>401: no resolved scope or no acting human (fail closed).</summary>
    Unauthorized,

    /// <summary>404, bare and identical for an unknown, cross-exercise, deleted or other-org release.</summary>
    NotFound,

    /// <summary>400 with the reasons (a missing confirmation, a bad embargo time, a staff-only revision kind, ...).</summary>
    Invalid,

    /// <summary>409: an illegal transition or a stale version; carries the release as it is now.</summary>
    Conflict,

    /// <summary>500, detail-free: a seam answered something unusable (an approval gate with no decision); nothing changed.</summary>
    Failed,

    /// <summary>
    /// 500, detail-free: the change may have committed but cannot be shown (no projection, or a funnel outcome this service
    /// does not know). Logged with the release id; never a 404, which would tell the client the release is gone.
    /// </summary>
    ServerError,
}

/// <summary>The result of a <see cref="ReleasePublishService"/> call.</summary>
/// <typeparam name="T">The success value.</typeparam>
public sealed record ReleasePublishResult<T>
{
    /// <summary>The outcome.</summary>
    public required ReleasePublishOutcome Outcome { get; init; }

    /// <summary>The value on <see cref="ReleasePublishOutcome.Ok"/> / <see cref="ReleasePublishOutcome.Held"/>.</summary>
    public T? Value { get; init; }

    /// <summary>The release as it is now, on a <see cref="ReleasePublishOutcome.Conflict"/> (the author view only).</summary>
    public ReleaseAuthorDto? Current { get; init; }

    /// <summary>The readable reasons (400 / 409).</summary>
    public IReadOnlyList<string> Errors { get; init; } = [];
}

/// <summary>The factories of <see cref="ReleasePublishResult{T}"/>.</summary>
public static class ReleasePublishResult
{
    /// <summary>A 200.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="value">The value.</param>
    /// <returns>The result.</returns>
    public static ReleasePublishResult<T> Ok<T>(T value) => new() { Outcome = ReleasePublishOutcome.Ok, Value = value };

    /// <summary>A 202 (held by the approval gate).</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="value">The value.</param>
    /// <returns>The result.</returns>
    public static ReleasePublishResult<T> Held<T>(T value) => new() { Outcome = ReleasePublishOutcome.Held, Value = value };

    /// <summary>A refusal with no body beyond the reasons.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="outcome">The outcome.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static ReleasePublishResult<T> Refused<T>(ReleasePublishOutcome outcome, params string[] errors) =>
        new() { Outcome = outcome, Errors = errors };

    /// <summary>A 409 with the current release.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="current">The release as it is now, or null when it could not be projected.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static ReleasePublishResult<T> Conflict<T>(ReleaseAuthorDto? current, IReadOnlyList<string> errors) =>
        new() { Outcome = ReleasePublishOutcome.Conflict, Current = current, Errors = errors };
}
