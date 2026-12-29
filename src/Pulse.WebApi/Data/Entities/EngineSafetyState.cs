namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The engine safety controls that LOWER what the engine may do in one exercise and must therefore survive a restart
/// (engine-runtime story 07): the kill switch, the degraded-mode clamp and the cut to the offline provider. One row per
/// exercise, written when a control changes and restored before anything can generate.
/// </summary>
/// <remarks>
/// Only lowering state is stored. Delayed-auto, swamped mode, autonomous ambient and auto-confirm RAISE the engine's reach, so
/// a restart always leaves them off for a person to turn on again (story 07, Q1). Keyed by its exercise with a <c>Restrict</c>
/// foreign key, like <see cref="ExerciseRuntimeState"/>.
/// </remarks>
public sealed class EngineSafetyState : IExerciseScoped
{
    /// <summary>The schema bound of <see cref="DegradedReason"/>.</summary>
    public const int MaxDegradedReasonLength = 400;

    /// <summary>The owning exercise (COR-001): also the primary key and a <c>Restrict</c> foreign key to <c>Exercises</c>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>Whether autonomy is clamped to human review (either kill-switch mode, or a degraded provider).</summary>
    public bool Clamped { get; set; }

    /// <summary>Whether the kill switch stopped generation altogether.</summary>
    public bool GenerationStopped { get; set; }

    /// <summary>Why the provider was degraded; null when it was not.</summary>
    public string? DegradedReason { get; set; }

    /// <summary>Whether generation is cut to the offline provider.</summary>
    public bool CutToFake { get; set; }

    /// <summary>When the row was last written (server wall clock, UTC).</summary>
    public DateTimeOffset UpdatedAt { get; set; }
}
