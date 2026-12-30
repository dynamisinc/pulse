namespace Pulse.WebApi.Data.Entities;

/// <summary>
/// One evaluator's note on the live timeline (evaluator-tools story 02, EVL-020 in part): a short plain-text judgment
/// about a social post (or reply, taken-down posts included) or about a moment, with a category. Written only by an
/// evaluator enrolled on the exercise and read only by evaluators, through the evaluation timeline. Staff world only:
/// nothing here ever reaches a participant surface, a SignalR message, a telemetry event or a participant export (XC-002).
/// </summary>
/// <remarks>
/// <para>
/// <b>Isolation.</b> <see cref="IExerciseScoped"/> (COR-001): the central filter confines every read to the resolved
/// exercise and the write guard refuses an empty <see cref="ExerciseId"/>. <see cref="ISoftDeletable"/> only so the demo
/// reset can archive notes by stamping <see cref="DeletedAt"/>; there is no API delete or edit.
/// </para>
/// <para>
/// <b>Server-stamped.</b> <see cref="AuthorStaffUserId"/>, <see cref="ExerciseId"/>, <see cref="CreatedScenarioTime"/>,
/// <see cref="CreatedWallClock"/> and <see cref="AnchorScenarioTime"/> are set by the server, never from a request body.
/// <see cref="AuthorStaffUserId"/> and <see cref="AnchorPostId"/> are logical references (no foreign key): the author is
/// resolved through the exercise's live staff enrollments bounded by its tenant, and the anchor post through the central
/// exercise filter.
/// </para>
/// <para>
/// <b>Plain text.</b> <see cref="Body"/> is stored as written (after the newline, tab and trim normalisation the writer
/// applies) and is never interpreted as markup; a client renders it as text.
/// </para>
/// </remarks>
public sealed class EvaluatorNote : IExerciseScoped, ISoftDeletable
{
    /// <summary>The longest body, in UTF-16 characters (the <c>nvarchar</c> width).</summary>
    public const int MaxBodyLength = 500;

    /// <summary>The <see cref="Category"/> column width.</summary>
    public const int MaxCategoryLength = 16;

    /// <summary>The <see cref="AnchorKind"/> column width.</summary>
    public const int MaxAnchorKindLength = 16;

    /// <summary>The database default of <see cref="Category"/> (the API also stores it when the request omits one).</summary>
    public const string DefaultCategory = "observation";

    /// <summary>Primary key.</summary>
    public Guid Id { get; set; }

    /// <summary>The owning exercise run (COR-001). Non-nullable; the write-guard rejects <see cref="Guid.Empty"/>.</summary>
    public Guid ExerciseId { get; set; }

    /// <summary>The signed-in staff user who wrote the note, from the server-issued session.</summary>
    public Guid AuthorStaffUserId { get; set; }

    /// <summary><c>strength</c>, <c>improvement</c> or <c>observation</c>.</summary>
    public required string Category { get; set; }

    /// <summary>The plain-text body, 1 to <see cref="MaxBodyLength"/> characters.</summary>
    public required string Body { get; set; }

    /// <summary><c>post</c> or <c>moment</c>.</summary>
    public required string AnchorKind { get; set; }

    /// <summary>The noted post (same exercise) for a <c>post</c> anchor; <c>null</c> for a moment.</summary>
    public Guid? AnchorPostId { get; set; }

    /// <summary>The post's scenario time (post anchor), or the server's scenario time when the note was written (moment).</summary>
    public DateTimeOffset AnchorScenarioTime { get; set; }

    /// <summary>The server's scenario time when the note was written (COR-053).</summary>
    public DateTimeOffset CreatedScenarioTime { get; set; }

    /// <summary>The server wall-clock instant the note was written.</summary>
    public DateTimeOffset CreatedWallClock { get; set; }

    /// <inheritdoc />
    public DateTimeOffset? DeletedAt { get; set; }
}
