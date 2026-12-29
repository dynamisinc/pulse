namespace Pulse.WebApi.Features.CadenceLink;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Features.Exports;

/// <summary>
/// Tells Cadence how players answered its injects. The rule is the exercise report's own
/// (<see cref="ExerciseReportBuilder.Responses"/>), so the two never disagree.
/// </summary>
/// <remarks>
/// Cadence asks often while an exercise runs, so this reads only what can count: the posts of Cadence's injects, and the
/// player posts that reply to an inject or mention someone. Scope comes only from <see cref="IExerciseContext"/> (COR-001).
/// </remarks>
public sealed class CadenceResponseService
{
    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;

    /// <summary>Creates the service.</summary>
    /// <param name="dbContext">The request's exercise-scoped context.</param>
    /// <param name="exerciseContext">The exercise the key opens.</param>
    public CadenceResponseService(PulseDbContext dbContext, IExerciseContext exerciseContext)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
    }

    /// <summary>Reads the answers to every published Cadence inject of the exercise.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The answers, or null when no exercise is resolved.</returns>
    public async Task<CadenceResponsesDto?> GetAsync(CancellationToken cancellationToken = default)
    {
        if (_exerciseContext.CurrentExerciseId is not { } exerciseId || exerciseId == Guid.Empty)
        {
            return null;
        }

        var items = (await _dbContext.InjectItems
                .AsNoTracking()
                .Where(item => item.ExerciseId == exerciseId
                    && item.DeletedAt == null
                    && item.ExternalRef != null
                    && item.ExternalRef.StartsWith(CadencePushService.ExternalRefPrefix))
                .Select(item => new { item.Id, item.ExternalRef })
                .ToListAsync(cancellationToken))
            .Where(item => Guid.TryParse(item.ExternalRef![CadencePushService.ExternalRefPrefix.Length..], out _))
            .ToDictionary(item => item.Id, item => Guid.Parse(item.ExternalRef![CadencePushService.ExternalRefPrefix.Length..]));

        // A post may name an inject without being its delivery, so the server-stamped origin decides.
        var injectPosts = _dbContext.Posts
            .AsNoTracking()
            .Where(post => post.ExerciseId == exerciseId
                && post.Origin == ExerciseReportBuilder.InjectOrigin
                && post.InjectId != null);
        var delivered = (await injectPosts
                .Join(
                    _dbContext.Personas,
                    post => post.AuthorPersonaId,
                    persona => persona.Id,
                    (post, persona) => new { post.Id, post.InjectId, post.CreatedScenarioTime, persona.Handle })
                .ToListAsync(cancellationToken))
            .Where(post => Guid.TryParse(post.InjectId, out var itemId) && items.ContainsKey(itemId))
            .GroupBy(post => items[Guid.Parse(post.InjectId!)])
            .ToList();
        if (delivered.Count == 0)
        {
            return Answer([]);
        }

        var candidates = await _dbContext.Posts
            .AsNoTracking()
            .Where(post => post.ExerciseId == exerciseId
                && post.Origin == ExerciseReportBuilder.ParticipantOrigin
                && (post.Body.Contains("@") || injectPosts.Any(parent => parent.Id == post.ParentPostId)))
            .Select(post => new
            {
                Fact = new ReportPostFact(
                    post.Id, post.AuthorPersonaId, post.Origin, post.CreatedScenarioTime, post.CreatedWallClock, post.ParentPostId, post.Body),
                TakenDown = post.DeletedAt != null,
            })
            .ToListAsync(cancellationToken);
        var facts = candidates.Select(candidate => candidate.Fact).ToList();
        var takenDown = candidates.Where(candidate => candidate.TakenDown).Select(candidate => candidate.Fact.Id).ToHashSet();

        var answers = delivered
            .Select(posts =>
            {
                var at = posts.Min(post => post.CreatedScenarioTime);
                var responses = ExerciseReportBuilder.Responses(
                    at,
                    posts.Select(post => post.Id).ToHashSet(),
                    posts.Select(post => post.Handle).ToArray(),
                    facts).ToList();
                return (InjectId: posts.Key, At: at, Responses: responses);
            })
            .ToList();

        var authorIds = answers.SelectMany(answer => answer.Responses.Take(1)).Select(post => post.AuthorPersonaId).Distinct().ToList();
        var authors = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => persona.ExerciseId == exerciseId && authorIds.Contains(persona.Id))
            .Select(persona => new { persona.Id, persona.DisplayName, persona.Handle })
            .ToDictionaryAsync(persona => persona.Id, cancellationToken);

        return Answer(answers
            .Select(answer => new CadenceInjectResponseDto
            {
                InjectId = answer.InjectId,
                Count = answer.Responses.Count,
                First = answer.Responses is [var first, ..] && authors.GetValueOrDefault(first.AuthorPersonaId) is { } author
                    ? new CadenceFirstResponseDto
                    {
                        Name = author.DisplayName,
                        Handle = author.Handle.TrimStart('@'),
                        Text = takenDown.Contains(first.Id) ? null : first.Body,
                        Minutes = ExerciseReportBuilder.ResponseMinutes(answer.At, first.ScenarioTime),
                        RespondedAt = first.WallClock,
                    }
                    : null,
            })
            .ToList());
    }

    private static CadenceResponsesDto Answer(IReadOnlyList<CadenceInjectResponseDto> injects) =>
        new() { WindowMinutes = ExerciseReportBuilder.ResponseWindowMinutes, Injects = injects };
}
