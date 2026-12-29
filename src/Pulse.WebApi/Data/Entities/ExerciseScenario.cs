namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// The story live AI plays in one exercise (engine-content-seed story 04): what is happening, what the public fears and what
/// officials are expected to say, plus where that story has got to. One row per exercise. Staff write it, the ops seed writes
/// it for the starter story, and a restarted server rebuilds the reaction loop from it (engine-runtime story 07).
/// </summary>
/// <remarks>
/// <para>
/// <b>Keyed by its exercise</b>, like <see cref="ExerciseRuntimeState"/>: the id is the primary key and a <c>Restrict</c>
/// foreign key to <c>Exercises</c> (XC-010). <see cref="IExerciseScoped"/>, so it inherits the central read filter and write
/// guard. Staff-world only: no participant DTO reads it.
/// </para>
/// <para>
/// The text fields are sanitized before they are stored and enter the model's prompt as staff-authored context.
/// <see cref="StorylineStateJson"/> is machine state, written by the loop and read only by the loop starter.
/// </para>
/// </remarks>
public sealed class ExerciseScenario : IExerciseScoped
{
    /// <summary>The schema bound of <see cref="Situation"/>.</summary>
    public const int MaxSituationLength = 1500;

    /// <summary>The schema bound of <see cref="Concern"/>.</summary>
    public const int MaxConcernLength = 160;

    /// <summary>The schema bound of <see cref="Expectation"/>.</summary>
    public const int MaxExpectationLength = 400;

    /// <summary>The schema bound of <see cref="Hashtag"/>, including the leading <c>#</c>.</summary>
    public const int MaxHashtagLength = 41;

    /// <summary>The schema bound of <see cref="CurveName"/>.</summary>
    public const int MaxCurveNameLength = 32;

    /// <summary>The owning exercise (COR-001): also the primary key and a <c>Restrict</c> foreign key to <c>Exercises</c>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The current storyline's id. A new one is minted each time the story starts over.</summary>
    public Guid StorylineId { get; set; }

    /// <summary>What is happening in the story world (the model's setting).</summary>
    public string Situation { get; set; } = string.Empty;

    /// <summary>What the public is worried about (the storyline's title).</summary>
    public string Concern { get; set; } = string.Empty;

    /// <summary>What officials are expected to say; an official post that covers it answers the story.</summary>
    public string Expectation { get; set; } = string.Empty;

    /// <summary>The story's hashtag with its leading <c>#</c>; null when it has none.</summary>
    public string? Hashtag { get; set; }

    /// <summary>Scenario minutes officials have before the public reacts to silence.</summary>
    public int ResponseWindowMinutes { get; set; }

    /// <summary>How fast worry grows: the escalation curve's name.</summary>
    public string CurveName { get; set; } = string.Empty;

    /// <summary>Whether this is the built-in starter story rather than one staff typed.</summary>
    public bool IsStarter { get; set; }

    /// <summary>The storyline's runtime snapshot as JSON; null until the loop has run.</summary>
    public string? StorylineStateJson { get; set; }

    /// <summary>When the scenario text was last changed (server wall clock, UTC; staff-only).</summary>
    public DateTimeOffset UpdatedAt { get; set; }

    /// <summary>The staff user who last changed it (a logical reference); null for the ops seed.</summary>
    public Guid? UpdatedByStaffUserId { get; set; }
}
