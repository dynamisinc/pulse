namespace Pulse.WebApi.Features.Press.Authoring;

using Pulse.WebApi.Features.Press.Contracts;

/// <summary>What a <see cref="ReleaseAuthorService"/> call came to; the endpoint maps it onto exactly one status.</summary>
public enum ReleaseAuthorOutcome
{
    /// <summary>200 with the value.</summary>
    Ok,

    /// <summary>201 with the new release.</summary>
    Created,

    /// <summary>204: the draft was soft-deleted.</summary>
    Deleted,

    /// <summary>401: no resolved scope or no acting human (fail closed).</summary>
    Unauthorized,

    /// <summary>403: the human may release as no org (orgs, list, create, documents).</summary>
    Forbidden,

    /// <summary>404, bare and identical for an unknown, cross-exercise, deleted or other-org release, persona or media id.</summary>
    NotFound,

    /// <summary>400 with the reasons.</summary>
    Invalid,

    /// <summary>409: a stale version or a state that forbids the action; carries the release as it is now.</summary>
    Conflict,

    /// <summary>
    /// 500: the write's result could not be shown (the release no longer projects, or the funnel returned no item). Logged;
    /// the response carries no detail. Never a 404, which would hide a draft the caller just created. When a CREATE had
    /// already committed, <see cref="ReleaseAuthorResult{T}.CommittedId"/> names the new release so the client can adopt it
    /// (and switch to PUT) instead of retrying the create and filing another draft.
    /// </summary>
    ServerError,
}

/// <summary>The result of a <see cref="ReleaseAuthorService"/> call.</summary>
/// <typeparam name="T">The success value.</typeparam>
public sealed record ReleaseAuthorResult<T>
{
    /// <summary>The outcome.</summary>
    public required ReleaseAuthorOutcome Outcome { get; init; }

    /// <summary>The value on <see cref="ReleaseAuthorOutcome.Ok"/> / <see cref="ReleaseAuthorOutcome.Created"/>.</summary>
    public T? Value { get; init; }

    /// <summary>The release as it is now, on a <see cref="ReleaseAuthorOutcome.Conflict"/> (the author view only).</summary>
    public ReleaseAuthorDto? Current { get; init; }

    /// <summary>
    /// On a <see cref="ReleaseAuthorOutcome.ServerError"/> from a create that COMMITTED, the new release's id (the endpoint
    /// returns it as the ProblemDetails <c>id</c> extension and a <c>Location</c> header). Null on every rolled-back path and
    /// on every other outcome, so a client never adopts an id that does not exist.
    /// </summary>
    public string? CommittedId { get; init; }

    /// <summary>The readable reasons (400 / 409).</summary>
    public IReadOnlyList<string> Errors { get; init; } = [];
}

/// <summary>The factories of <see cref="ReleaseAuthorResult{T}"/>.</summary>
public static class ReleaseAuthorResult
{
    /// <summary>A 200.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="value">The value.</param>
    /// <returns>The result.</returns>
    public static ReleaseAuthorResult<T> Ok<T>(T value) => new ReleaseAuthorResult<T> { Outcome = ReleaseAuthorOutcome.Ok, Value = value };

    /// <summary>A 201.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="value">The new release.</param>
    /// <returns>The result.</returns>
    public static ReleaseAuthorResult<T> Created<T>(T value) => new ReleaseAuthorResult<T> { Outcome = ReleaseAuthorOutcome.Created, Value = value };

    /// <summary>A refusal with no body beyond the reasons.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="outcome">The outcome.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static ReleaseAuthorResult<T> Refused<T>(ReleaseAuthorOutcome outcome, params string[] errors) =>
        new ReleaseAuthorResult<T> { Outcome = outcome, Errors = errors };

    /// <summary>A 409 with the current release.</summary>
    /// <typeparam name="T">The success value.</typeparam>
    /// <param name="current">The release as it is now, or null when it could not be projected.</param>
    /// <param name="errors">The reasons.</param>
    /// <returns>The result.</returns>
    public static ReleaseAuthorResult<T> Conflict<T>(ReleaseAuthorDto? current, IReadOnlyList<string> errors) =>
        new ReleaseAuthorResult<T> { Outcome = ReleaseAuthorOutcome.Conflict, Current = current, Errors = errors };
}
