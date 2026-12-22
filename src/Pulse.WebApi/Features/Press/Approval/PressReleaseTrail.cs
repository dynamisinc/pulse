namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.EntityFrameworkCore;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Reads a release's <see cref="PressReleaseEvent"/> trail (press-room story 06). Every query goes through the scoped
/// <see cref="PulseDbContext"/>'s central exercise + soft-delete filter; nothing here takes an exercise id. Scoped.
/// </summary>
/// <remarks>
/// <b>The latest row decides.</b> A release's approval phase is its highest-<c>Sequence</c> live row: a request is pending, a
/// return is returned, an approval is approved, and an embargo cancel or a staff bypass closes whatever was open.
/// </remarks>
public sealed class PressReleaseTrail : IReleaseApprovalStates
{
    private readonly PulseDbContext _db;

    /// <summary>Creates the reader.</summary>
    /// <param name="db">The exercise-scoped unit of work.</param>
    public PressReleaseTrail(PulseDbContext db)
    {
        ArgumentNullException.ThrowIfNull(db);
        _db = db;
    }

    /// <summary>The release's latest live row, or null when it has none.</summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The row (untracked).</returns>
    public Task<PressReleaseEvent?> LatestAsync(Guid releaseId, CancellationToken cancellationToken = default) =>
        _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.ContentItemId == releaseId)
            .OrderByDescending(e => e.Sequence)
            .FirstOrDefaultAsync(cancellationToken);

    /// <summary>The latest live row of each release that has one.</summary>
    /// <param name="releaseIds">The releases.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Release id to latest row (untracked).</returns>
    public async Task<IReadOnlyDictionary<Guid, PressReleaseEvent>> LatestManyAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default)
    {
        if (releaseIds.Count == 0)
        {
            return new Dictionary<Guid, PressReleaseEvent>();
        }

        var ids = releaseIds.Distinct().ToList();
        var rows = await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => ids.Contains(e.ContentItemId)
                && e.Sequence == _db.PressReleaseEvents.Where(x => x.ContentItemId == e.ContentItemId).Max(x => x.Sequence))
            .ToListAsync(cancellationToken);
        return rows.GroupBy(r => r.ContentItemId).ToDictionary(g => g.Key, g => g.OrderByDescending(r => r.Sequence).First());
    }

    /// <summary>The release's live rows, oldest first.</summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The rows (untracked).</returns>
    public async Task<IReadOnlyList<PressReleaseEvent>> TrailAsync(Guid releaseId, CancellationToken cancellationToken = default) =>
        await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => e.ContentItemId == releaseId)
            .OrderBy(e => e.Sequence)
            .ToListAsync(cancellationToken);

    /// <summary>The request row of <paramref name="approvalId"/>, or null.</summary>
    /// <param name="approvalId">The approval.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The row (untracked).</returns>
    public Task<PressReleaseEvent?> RequestAsync(Guid approvalId, CancellationToken cancellationToken = default) =>
        _db.PressReleaseEvents
            .AsNoTracking()
            .FirstOrDefaultAsync(
                e => e.Id == approvalId && e.Kind == PressApprovalVocabulary.KindApprovalRequested, cancellationToken);

    /// <summary>
    /// The next free <c>Sequence</c> of the release: one past the highest row, soft-deleted rows included (the unique index
    /// covers them), and past any row already staged on this context.
    /// </summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The sequence to write.</returns>
    public async Task<int> NextSequenceAsync(Guid releaseId, CancellationToken cancellationToken = default)
    {
        var stored = await _db.IncludingSoftDeleted<PressReleaseEvent>()
            .AsNoTracking()
            .Where(e => e.ContentItemId == releaseId)
            .Select(e => (int?)e.Sequence)
            .MaxAsync(cancellationToken) ?? 0;
        var staged = _db.ChangeTracker.Entries<PressReleaseEvent>()
            .Where(entry => entry.State == EntityState.Added && entry.Entity.ContentItemId == releaseId)
            .Select(entry => entry.Entity.Sequence)
            .DefaultIfEmpty(0)
            .Max();
        return Math.Max(stored, staged) + 1;
    }

    /// <inheritdoc />
    public async Task<IReadOnlyDictionary<Guid, ReleaseApprovalState>> ReadAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(releaseIds);

        var latest = await LatestManyAsync(releaseIds, cancellationToken);
        if (latest.Count == 0)
        {
            return new Dictionary<Guid, ReleaseApprovalState>();
        }

        var names = await PressHumanNames.ResolveAsync(
            _db,
            latest.Values.Where(r => r.Kind == PressApprovalVocabulary.KindReturned).Select(r => r.ActingHumanId),
            cancellationToken);
        return latest.ToDictionary(pair => pair.Key, pair => StateOf(pair.Value, names));
    }

    /// <summary>The approval state a latest row means (participant-safe: display name and scenario time only).</summary>
    /// <param name="latest">The release's latest row.</param>
    /// <param name="names">Display names by human id.</param>
    /// <returns>The state.</returns>
    internal static ReleaseApprovalState StateOf(PressReleaseEvent latest, IReadOnlyDictionary<string, string> names) =>
        latest.Kind switch
        {
            PressApprovalVocabulary.KindApprovalRequested =>
                new ReleaseApprovalState(ReleaseApprovalPhase.Pending, latest.ApprovalId, latest.ReleaseVersion, null),
            PressApprovalVocabulary.KindApproved =>
                new ReleaseApprovalState(ReleaseApprovalPhase.Approved, latest.ApprovalId, latest.ReleaseVersion, null),
            PressApprovalVocabulary.KindReturned => new ReleaseApprovalState(
                ReleaseApprovalPhase.Returned,
                latest.ApprovalId,
                latest.ReleaseVersion,
                new ReleaseReturnNoteDto
                {
                    Text = latest.Note ?? string.Empty,
                    ByDisplayName = names.GetValueOrDefault(latest.ActingHumanId) ?? PressApprovalService.UnknownApproverName,
                    ScenarioTime = PressApprovalJson.Iso(latest.ScenarioTime),
                }),
            _ => ReleaseApprovalState.None,
        };
}
