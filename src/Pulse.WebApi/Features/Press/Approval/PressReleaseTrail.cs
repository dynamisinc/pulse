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
/// return is returned, an approval is approved, and an embargo cancel, a staff bypass or a lapse (<c>closed</c>) closes
/// whatever was open. One exception (Gate-1 W-1): an open request of an org that no longer requires approval reads as no
/// approval at all (it lapsed), so a release is never stuck behind a hold nobody needs; the settings save that caused it
/// normally writes the <c>closed</c> row too.
/// </remarks>
public sealed class PressReleaseTrail : IReleaseApprovalStates
{
    private readonly PulseDbContext _db;
    private readonly PressApprovalSettingsService _settings;

    /// <summary>Creates the reader.</summary>
    /// <param name="db">The exercise-scoped unit of work.</param>
    /// <param name="settings">The approval routing (whether an open request has lapsed).</param>
    public PressReleaseTrail(PulseDbContext db, PressApprovalSettingsService settings)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(settings);
        _db = db;
        _settings = settings;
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

    /// <summary>The live rows of each release, oldest first, in one query (re-review S-5: the inbox's batch read).</summary>
    /// <param name="releaseIds">The releases.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>Release id to its rows (untracked); a release with none reads as empty.</returns>
    public async Task<ILookup<Guid, PressReleaseEvent>> TrailsAsync(
        IReadOnlyCollection<Guid> releaseIds, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(releaseIds);
        if (releaseIds.Count == 0)
        {
            return Array.Empty<PressReleaseEvent>().ToLookup(e => e.ContentItemId);
        }

        var ids = releaseIds.Distinct().ToList();
        var rows = await _db.PressReleaseEvents
            .AsNoTracking()
            .Where(e => ids.Contains(e.ContentItemId))
            .OrderBy(e => e.ContentItemId)
            .ThenBy(e => e.Sequence)
            .ToListAsync(cancellationToken);
        return rows.ToLookup(e => e.ContentItemId);
    }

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
    /// ONE read of a release's trail that a write decides on (cold review CR-1): the live rows (oldest first) AND the slot the
    /// write must take, derived from that same read: one past the highest row, soft-deleted rows included (the unique index
    /// covers them), and past any row already staged on this context. Two writers that decided on the same state therefore
    /// compute the same slot, and the unique <c>(ExerciseId, ContentItemId, Sequence)</c> index rejects the loser.
    /// </summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The read.</returns>
    public async Task<PressTrailRead> ReadTrailAsync(Guid releaseId, CancellationToken cancellationToken = default)
    {
        var rows = await _db.IncludingSoftDeleted<PressReleaseEvent>()
            .AsNoTracking()
            .Where(e => e.ContentItemId == releaseId)
            .OrderBy(e => e.Sequence)
            .ToListAsync(cancellationToken);
        var staged = _db.ChangeTracker.Entries<PressReleaseEvent>()
            .Where(entry => entry.State == EntityState.Added && entry.Entity.ContentItemId == releaseId)
            .Select(entry => entry.Entity.Sequence)
            .DefaultIfEmpty(0)
            .Max();
        var highest = rows.Count == 0 ? 0 : rows[^1].Sequence;
        return new PressTrailRead(rows.Where(r => r.DeletedAt is null).ToList(), Math.Max(highest, staged) + 1);
    }

    /// <summary>
    /// Whether any row (soft-deleted included) already sits at or past <paramref name="sequence"/>: another write took the slot
    /// since the read. Checked just before a save; the unique index is what decides a true race (the EF in-memory provider does
    /// not enforce it, so this check is also what the in-memory tests exercise).
    /// </summary>
    /// <param name="releaseId">The release.</param>
    /// <param name="sequence">The slot the write read.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>True when the slot is gone.</returns>
    public Task<bool> SlotTakenAsync(Guid releaseId, int sequence, CancellationToken cancellationToken = default) =>
        _db.IncludingSoftDeleted<PressReleaseEvent>()
            .AsNoTracking()
            .AnyAsync(e => e.ContentItemId == releaseId && e.Sequence >= sequence, cancellationToken);

    /// <summary>
    /// The next free <c>Sequence</c> of the release, read on its own. Only for a row no decision depends on (the embargo-cancel
    /// audit row story 05 stages); a decision uses <see cref="ReadTrailAsync"/>.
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
        var open = latest.Values.Where(r => r.Kind == PressApprovalVocabulary.KindApprovalRequested).Select(r => r.OrgPersonaId).ToList();
        var required = open.Count == 0 ? (IReadOnlySet<Guid>)new HashSet<Guid>() : await _settings.RequiredOrgsAsync(open, cancellationToken);
        return latest.ToDictionary(
            pair => pair.Key,
            pair => pair.Value.Kind == PressApprovalVocabulary.KindApprovalRequested && !required.Contains(pair.Value.OrgPersonaId)
                ? ReleaseApprovalState.None
                : StateOf(pair.Value, names));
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

/// <summary>One read of a release's trail and the slot a write decided on it must take (cold review CR-1).</summary>
/// <param name="Live">The live rows, oldest first.</param>
/// <param name="NextSequence">The slot: one past every row of the read, soft-deleted and staged included.</param>
public sealed record PressTrailRead(IReadOnlyList<PressReleaseEvent> Live, int NextSequence)
{
    /// <summary>The latest live row, or null.</summary>
    public PressReleaseEvent? Latest => Live.Count == 0 ? null : Live[^1];
}
