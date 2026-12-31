namespace Pulse.WebApi.Features.Exports;

using System.Collections.Generic;
using System.Linq;
using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data.Entities;

/// <summary>
/// What one request reads (#845): the posts its time window covers, narrowed by SQL, and the few facts its sections need
/// from the rest of the exercise. So a report over a short window of a very large exercise reads only that window.
/// </summary>
public sealed partial class ExerciseReportService
{
    /// <summary>
    /// The posts in the window and in the response search's reach past its end (DF-42); every post without a window. Every
    /// read goes through the exercise-scoped set.
    /// </summary>
    private IQueryable<Post> CoveredPosts(ExerciseReportFilter filter, TimeZoneInfo zone)
    {
        var posts = _dbContext.Posts.AsNoTracking();
        var (from, before) = filter.InstantBounds(zone);
        if (from is { } start)
        {
            posts = posts.Where(post => post.CreatedScenarioTime >= start);
        }

        if (before is { } end)
        {
            var reach = end.AddClamped(TimeSpan.FromMinutes(ExerciseReportBuilder.ResponseWindowMinutes));
            posts = posts.Where(post => post.CreatedScenarioTime < reach);
        }

        return posts;
    }

    /// <summary>The posts of the run itself: <see cref="ConductWindow.IsSetup"/>'s rule, as a query.</summary>
    private IQueryable<Post> ConductPosts(ConductWindow conduct)
    {
        var posts = _dbContext.Posts.AsNoTracking().Where(post => !conduct.NotStarted && !post.IsSetupContent);
        return conduct.Started is { } started ? posts.Where(post => post.CreatedWallClock >= started) : posts;
    }

    private async Task<int> CountSetupPostsAsync(ConductWindow conduct, CancellationToken cancellationToken) =>
        await _dbContext.Posts.AsNoTracking().CountAsync(cancellationToken)
        - await ConductPosts(conduct).CountAsync(cancellationToken);

    /// <summary>The items an inject post named before the window: they were delivered then, whatever they posted later.</summary>
    private async Task<IReadOnlySet<Guid>> ReadInjectsDeliveredBeforeAsync(
        ExerciseReportFilter filter, TimeZoneInfo zone, ConductWindow conduct, CancellationToken cancellationToken)
    {
        if (filter.InstantBounds(zone).From is not { } start)
        {
            return new HashSet<Guid>();
        }

        var named = await ConductPosts(conduct)
            .Where(post => post.CreatedScenarioTime < start
                && post.Origin == ExerciseReportBuilder.InjectOrigin
                && post.InjectId != null)
            .Select(post => post.InjectId)
            .Distinct()
            .ToListAsync(cancellationToken);

        return named.Select(value => Guid.TryParse(value, out var id) ? id : Guid.Empty).ToHashSet();
    }

    /// <summary>
    /// Who wrote each post a listed post answers. One outside the window is looked up; one that is not in this exercise
    /// is not found, so the reply does not name it.
    /// </summary>
    private async Task<IReadOnlyDictionary<Guid, Guid>> ReadParentAuthorsAsync(
        List<PostRow> covered, List<PostRow> listed, CancellationToken cancellationToken)
    {
        var authorOf = covered.ToDictionary(post => post.Id, post => post.AuthorPersonaId);
        var missing = listed
            .Select(post => post.ParentPostId)
            .OfType<Guid>()
            .Where(id => !authorOf.ContainsKey(id))
            .Distinct()
            .ToArray();

        foreach (var chunk in missing.Chunk(_limits.IdChunk))
        {
            var parents = await _dbContext.Posts
                .AsNoTracking()
                .Where(post => chunk.Contains(post.Id))
                .Select(post => new { post.Id, post.AuthorPersonaId })
                .ToListAsync(cancellationToken);
            foreach (var parent in parents)
            {
                authorOf[parent.Id] = parent.AuthorPersonaId;
            }
        }

        return authorOf;
    }
}
