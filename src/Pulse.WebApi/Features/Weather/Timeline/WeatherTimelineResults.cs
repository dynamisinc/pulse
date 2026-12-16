namespace Pulse.WebApi.Features.Weather.Timeline;

/// <summary>The outcome of a staff timeline call; the endpoint maps each to exactly one status.</summary>
public enum WeatherTimelineOutcome
{
    /// <summary><c>200</c> with the body.</summary>
    Ok,

    /// <summary><c>400</c>: a malformed query value or request body (readable messages).</summary>
    Invalid,

    /// <summary><c>404</c>: no such weather product; identical for an unknown, soft-deleted or other-exercise id (XC-001).</summary>
    NotFound,

    /// <summary><c>409</c>: the follow-up does not apply to the product (an invalid transition).</summary>
    Conflict,

    /// <summary><c>401</c>: no resolved exercise scope or no staff session (fail closed).</summary>
    Unauthorized,
}

/// <summary>The result of a staff timeline call.</summary>
/// <typeparam name="TValue">The success body type.</typeparam>
/// <param name="Outcome">The outcome.</param>
/// <param name="Value">The body on <see cref="WeatherTimelineOutcome.Ok"/>.</param>
/// <param name="Errors">Readable messages on a refusal.</param>
public sealed record WeatherTimelineResult<TValue>(WeatherTimelineOutcome Outcome, TValue? Value, IReadOnlyList<string> Errors)
    where TValue : class;

/// <summary>Factories for <see cref="WeatherTimelineResult{TValue}"/>.</summary>
public static class WeatherTimelineResult
{
    /// <summary>The ONE 404 message, so an unknown, deleted or other-exercise product cannot be told apart (XC-001).</summary>
    public const string NotFoundMessage = "Weather product not found.";

    /// <summary>A 200.</summary>
    /// <typeparam name="TValue">The body type.</typeparam>
    /// <param name="value">The body.</param>
    /// <returns>The result.</returns>
    public static WeatherTimelineResult<TValue> Ok<TValue>(TValue value)
        where TValue : class => new(WeatherTimelineOutcome.Ok, value, []);

    /// <summary>A 400.</summary>
    /// <typeparam name="TValue">The body type.</typeparam>
    /// <param name="errors">The readable reasons.</param>
    /// <returns>The result.</returns>
    public static WeatherTimelineResult<TValue> Invalid<TValue>(params string[] errors)
        where TValue : class => new(WeatherTimelineOutcome.Invalid, null, errors);

    /// <summary>The one 404.</summary>
    /// <typeparam name="TValue">The body type.</typeparam>
    /// <returns>The result.</returns>
    public static WeatherTimelineResult<TValue> NotFound<TValue>()
        where TValue : class => new(WeatherTimelineOutcome.NotFound, null, [NotFoundMessage]);

    /// <summary>A 409.</summary>
    /// <typeparam name="TValue">The body type.</typeparam>
    /// <param name="reason">The readable reason.</param>
    /// <returns>The result.</returns>
    public static WeatherTimelineResult<TValue> Conflict<TValue>(string reason)
        where TValue : class => new(WeatherTimelineOutcome.Conflict, null, [reason]);

    /// <summary>The fail-closed 401.</summary>
    /// <typeparam name="TValue">The body type.</typeparam>
    /// <returns>The result.</returns>
    public static WeatherTimelineResult<TValue> Unauthorized<TValue>()
        where TValue : class => new(WeatherTimelineOutcome.Unauthorized, null, []);
}
