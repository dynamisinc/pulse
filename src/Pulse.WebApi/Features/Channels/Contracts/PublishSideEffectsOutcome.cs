namespace Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// What a publish's side effects did (weather story 04, cold-review CR-1), passed to
/// <see cref="IContentPublishedObserver.OnPublishSideEffectsCompletedAsync"/> once they have run.
/// </summary>
public sealed class PublishSideEffectsOutcome
{
    /// <summary>Whether the resolved options asked for an alert.</summary>
    public required bool AlertRequested { get; init; }

    /// <summary>The alert the funnel raised and recorded, or null (none asked for, no alert source, or the raise failed).</summary>
    public Guid? AlertId { get; init; }
}
