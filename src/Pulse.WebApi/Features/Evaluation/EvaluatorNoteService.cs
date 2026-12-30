namespace Pulse.WebApi.Features.Evaluation;

using System.Globalization;
using System.Text;
using System.Text.Json.Serialization;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.Identity.EasyLogin;

/// <summary>
/// The body of <c>POST /api/evaluation/notes</c> (evaluator-tools story 02). Every member is a nullable string, so a
/// missing or blank field is a validation 400, never a binding failure. It names no author, exercise or time: any such
/// field a client sends is not read (the server stamps them).
/// </summary>
public sealed class EvaluatorNoteRequest
{
    /// <summary><c>strength</c>, <c>improvement</c> or <c>observation</c>; omitted or <c>null</c> stores <c>observation</c>.</summary>
    [JsonPropertyName("category")]
    public string? Category { get; init; }

    /// <summary>The plain-text note, 1 to 500 characters after normalisation and trimming.</summary>
    [JsonPropertyName("body")]
    public string? Body { get; init; }

    /// <summary><c>post</c> or <c>moment</c>.</summary>
    [JsonPropertyName("anchorKind")]
    public string? AnchorKind { get; init; }

    /// <summary>The noted post's id (a GUID): required for a <c>post</c> anchor, absent (or <c>null</c>) for a moment.</summary>
    [JsonPropertyName("anchorPostId")]
    public string? AnchorPostId { get; init; }
}

/// <summary>The outcome kind of <see cref="EvaluatorNoteService.CreateAsync"/>.</summary>
public enum EvaluatorNoteOutcome
{
    /// <summary>The note was written; 201 with its timeline row.</summary>
    Created,

    /// <summary>The request is invalid; 400 ProblemDetails with the reason.</summary>
    Invalid,

    /// <summary>The anchor post does not exist in this exercise (missing, or another exercise's); the bare 404.</summary>
    PostNotFound,

    /// <summary>No exercise scope or no author was resolved; 401 (fail closed).</summary>
    ScopeUnresolved,

    /// <summary>The resolved scope has no exercise row; the bare 404.</summary>
    ExerciseNotFound,
}

/// <summary>The result of <see cref="EvaluatorNoteService.CreateAsync"/>.</summary>
/// <param name="Outcome">Which outcome occurred.</param>
/// <param name="Row">The note as its timeline row; non-null only for <see cref="EvaluatorNoteOutcome.Created"/>.</param>
/// <param name="Error">The readable reason; non-null only for <see cref="EvaluatorNoteOutcome.Invalid"/>.</param>
public sealed record EvaluatorNoteResult(EvaluatorNoteOutcome Outcome, TimelineItemDto? Row = null, string? Error = null)
{
    /// <summary>An invalid request.</summary>
    /// <param name="error">The reason.</param>
    /// <returns>The result.</returns>
    public static EvaluatorNoteResult Invalid(string error) => new(EvaluatorNoteOutcome.Invalid, Error: error);
}

/// <summary>
/// Writes evaluator notes (evaluator-tools story 02). The endpoint's role gate has already admitted an evaluator enrolled
/// on the resolved exercise; this service validates the body and stamps everything else on the server. Scoped, matching
/// the request's <see cref="PulseDbContext"/>.
/// </summary>
/// <remarks>
/// <para>
/// <b>Server-stamped (B2).</b> The exercise comes only from <see cref="IExerciseContext"/>, the author only from the
/// server-issued staff session (passed in by the endpoint), and both created times from the server: one wall-clock read,
/// and the scenario time of the app's scenario clock (<see cref="IExerciseClock"/>, which holds the frozen instant while
/// the clock is frozen and continues from it after a resume), else the exercise's stored scenario time, else the server
/// clock (the fallback every other writer uses). A moment's anchor time is that same instant; a post's is the post's
/// stored scenario time.
/// </para>
/// <para>
/// <b>Isolation (B3, B6).</b> The anchor post is looked up through the central exercise filter, so a post of another
/// exercise and a post that does not exist give the same 404, and nothing is written. Taken-down posts resolve (Post keeps
/// its own <c>DeletedAt</c>), so they can be noted.
/// </para>
/// <para>
/// <b>Plain text, not sanitized.</b> The body is plain text by contract and is stored as written: CRLF becomes LF and a tab
/// becomes one space; any other control character is refused; the result is trimmed. Markup is never stripped or encoded
/// here, because nothing ever renders it as markup (the client renders text).
/// </para>
/// <para>
/// <b>Not emitted.</b> No telemetry event and no SignalR message: the product owner's explicit exception to XC-004 for this
/// slice (30 Dec 2026). The note row is the record of who wrote what, and when.
/// </para>
/// </remarks>
public sealed class EvaluatorNoteService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ExerciseFactsReader _exerciseFacts;
    private readonly TimelineService _timeline;
    private readonly IExerciseClock? _exerciseClock;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's persistence context.</param>
    /// <param name="exerciseContext">The server-resolved exercise scope, the only source of "which exercise".</param>
    /// <param name="exerciseFacts">The exercise's stored scenario time (the clock fallback).</param>
    /// <param name="timeline">The timeline read model, which shapes the created note as its row.</param>
    /// <param name="exerciseClock">The app's scenario clock, when the host runs one.</param>
    public EvaluatorNoteService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ExerciseFactsReader exerciseFacts,
        TimelineService timeline,
        IExerciseClock? exerciseClock = null)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(exerciseFacts);
        ArgumentNullException.ThrowIfNull(timeline);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _exerciseFacts = exerciseFacts;
        _timeline = timeline;
        _exerciseClock = exerciseClock;
    }

    /// <summary>Validates and writes one note.</summary>
    /// <param name="request">The parsed body, or <c>null</c> when it was missing or not JSON.</param>
    /// <param name="authorStaffUserId">The signed-in staff user, from the server-issued session.</param>
    /// <param name="cancellationToken">The request-aborted token.</param>
    /// <returns>The result the endpoint maps to a status.</returns>
    public async Task<EvaluatorNoteResult> CreateAsync(
        EvaluatorNoteRequest? request, Guid authorStaffUserId, CancellationToken cancellationToken = default)
    {
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty || authorStaffUserId == Guid.Empty)
        {
            return new EvaluatorNoteResult(EvaluatorNoteOutcome.ScopeUnresolved);
        }

        if (request is null)
        {
            return EvaluatorNoteResult.Invalid("The body must be a JSON object: { category, body, anchorKind, anchorPostId }.");
        }

        if (!TryNormalizeBody(request.Body, out var body, out var bodyError))
        {
            return EvaluatorNoteResult.Invalid(bodyError);
        }

        var category = request.Category ?? EvaluatorNotePolicy.CategoryObservation;
        if (!EvaluatorNotePolicy.Categories.Contains(category))
        {
            return EvaluatorNoteResult.Invalid(
                $"category must be one of: {string.Join(", ", EvaluatorNotePolicy.Categories.Order(StringComparer.Ordinal))}.");
        }

        var anchorKind = request.AnchorKind;
        if (anchorKind is null || !EvaluatorNotePolicy.AnchorKinds.Contains(anchorKind))
        {
            return EvaluatorNoteResult.Invalid(
                $"anchorKind must be one of: {string.Join(", ", EvaluatorNotePolicy.AnchorKinds.Order(StringComparer.Ordinal))}.");
        }

        Guid? anchorPostId = null;
        if (string.Equals(anchorKind, EvaluatorNotePolicy.AnchorPost, StringComparison.Ordinal))
        {
            if (string.IsNullOrWhiteSpace(request.AnchorPostId))
            {
                return EvaluatorNoteResult.Invalid("anchorPostId is required for a post note.");
            }

            if (!Guid.TryParse(request.AnchorPostId, out var parsed) || parsed == Guid.Empty)
            {
                return EvaluatorNoteResult.Invalid("anchorPostId must be a post id (a GUID).");
            }

            anchorPostId = parsed;
        }
        else if (request.AnchorPostId is not null)
        {
            return EvaluatorNoteResult.Invalid("anchorPostId must be absent for a moment note.");
        }

        var exerciseId = scope.Value;
        DateTimeOffset? postScenarioTime = null;
        if (anchorPostId is { } postId)
        {
            // Through the central exercise filter: another exercise's post and a missing post are the same 404.
            postScenarioTime = await _dbContext.Posts
                .AsNoTracking()
                .Where(post => post.Id == postId)
                .Select(post => (DateTimeOffset?)post.CreatedScenarioTime)
                .FirstOrDefaultAsync(cancellationToken);
            if (postScenarioTime is null)
            {
                return new EvaluatorNoteResult(EvaluatorNoteOutcome.PostNotFound);
            }
        }

        var facts = await _exerciseFacts.GetAsync(exerciseId, cancellationToken);
        if (facts is null)
        {
            return new EvaluatorNoteResult(EvaluatorNoteOutcome.ExerciseNotFound);
        }

        // One wall-clock read; scenario "now" from the app's clock (frozen instant while frozen), else stored, else server.
        var now = DateTimeOffset.UtcNow;
        var scenarioNow = _exerciseClock?.CurrentScenarioTime(exerciseId) ?? facts.StoredScenarioTime ?? now;

        var note = new EvaluatorNote
        {
            Id = Guid.NewGuid(),
            ExerciseId = exerciseId,
            AuthorStaffUserId = authorStaffUserId,
            Category = category,
            Body = body,
            AnchorKind = anchorKind,
            AnchorPostId = anchorPostId,
            AnchorScenarioTime = postScenarioTime ?? scenarioNow,
            CreatedScenarioTime = scenarioNow,
            CreatedWallClock = now,
        };
        _dbContext.EvaluatorNotes.Add(note);
        await _dbContext.SaveChangesAsync(cancellationToken);

        var row = await _timeline.ReadNoteRowAsync(note.Id, cancellationToken);
        return row is null
            ? new EvaluatorNoteResult(EvaluatorNoteOutcome.ExerciseNotFound)
            : new EvaluatorNoteResult(EvaluatorNoteOutcome.Created, row);
    }

    /// <summary>
    /// Normalises and validates a body: CRLF to LF, each tab to one space, then any other control character (a lone CR
    /// included) is refused; the result is trimmed, must hold at least one visible character (one that is neither
    /// whitespace nor a Unicode format character, category Cf), and at most <see cref="EvaluatorNotePolicy.MaxBodyLength"/>
    /// characters.
    /// </summary>
    /// <param name="raw">The client's body.</param>
    /// <param name="body">The stored body, when valid.</param>
    /// <param name="error">The reason, when invalid.</param>
    /// <returns>Whether the body is valid.</returns>
    internal static bool TryNormalizeBody(string? raw, out string body, out string error)
    {
        body = string.Empty;
        error = string.Empty;
        if (raw is null)
        {
            error = "body is required.";
            return false;
        }

        var normalized = raw.Replace("\r\n", "\n", StringComparison.Ordinal).Replace('\t', ' ');
        foreach (var c in normalized)
        {
            if (char.IsControl(c) && c != '\n')
            {
                error = "body must not contain control characters other than line breaks.";
                return false;
            }
        }

        normalized = normalized.Trim();
        if (!HasVisibleCharacter(normalized))
        {
            error = "body must not be empty.";
            return false;
        }

        if (normalized.Length > EvaluatorNotePolicy.MaxBodyLength)
        {
            error = $"body must be at most {EvaluatorNotePolicy.MaxBodyLength} characters.";
            return false;
        }

        body = normalized;
        return true;
    }

    /// <summary>
    /// Whether <paramref name="text"/> holds a character a reader can see: anything that is neither whitespace nor a
    /// Unicode format character (category Cf, e.g. U+200B zero-width space, U+FEFF byte-order mark).
    /// </summary>
    private static bool HasVisibleCharacter(string text)
    {
        // By code point (rune), not UTF-16 unit, so an astral format character (U+E0001, the tags U+E0020-E007F) counts as
        // invisible, as the client's whitespace-plus-\p{Cf} rule does.
        foreach (var r in text.EnumerateRunes())
        {
            if (!Rune.IsWhiteSpace(r) && Rune.GetUnicodeCategory(r) != UnicodeCategory.Format)
            {
                return true;
            }
        }

        return false;
    }
}
