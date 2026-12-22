namespace Pulse.WebApi.Features.Press.Approval;

using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Press.Contracts;

/// <summary>
/// Story 05's <see cref="IPressAuditTrail"/> over the <see cref="PressReleaseEvent"/> trail (press-room story 06; D4-002
/// sign-off #2: "embargo cancelled by {human} at {scenario time}"). The row is STAGED on the request's scoped context; story
/// 05 saves it with the cancel's telemetry. It also closes an approval the embargo carried: a re-publish needs a new one when
/// approval is on. Scoped.
/// </summary>
public sealed class PressAuditTrail : IPressAuditTrail
{
    private readonly PulseDbContext _db;
    private readonly PressReleaseTrail _trail;
    private readonly PressApproverDirectory _directory;

    /// <summary>Creates the trail writer.</summary>
    /// <param name="db">The exercise-scoped unit of work (the caller saves).</param>
    /// <param name="trail">The release audit trail.</param>
    /// <param name="directory">Who the human is (participant or controller, C-1).</param>
    public PressAuditTrail(PulseDbContext db, PressReleaseTrail trail, PressApproverDirectory directory)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(trail);
        ArgumentNullException.ThrowIfNull(directory);
        _db = db;
        _trail = trail;
        _directory = directory;
    }

    /// <inheritdoc />
    public async Task RecordEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(cancelled);

        // The release as the funnel just left it (tracked on this context), for the version the row records.
        var item = await _db.ContentItems.FindAsync([cancelled.ContentItemId], cancellationToken);
        var actor = await _directory.DescribeAsync(cancelled.ActingHumanId, cancellationToken);
        _db.PressReleaseEvents.Add(new PressReleaseEvent
        {
            Id = Guid.NewGuid(),
            ExerciseId = cancelled.ExerciseId,
            ContentItemId = cancelled.ContentItemId,
            ApprovalId = null,
            Sequence = await _trail.NextSequenceAsync(cancelled.ContentItemId, cancellationToken),
            Kind = PressApprovalVocabulary.KindEmbargoCancelled,
            OrgPersonaId = cancelled.OrgPersonaId,
            ActingHumanId = cancelled.ActingHumanId,
            ActorKind = actor.ActorKind,
            ScenarioTime = cancelled.ScenarioTime,
            WallClock = cancelled.WallClock,
            ReleaseVersion = item?.Version ?? 0,
        });
    }
}

/// <summary>
/// Story 05's <see cref="IApprovalNotifier"/>, wire-internal only (D4-007 #3, Q-E5-7): the notice IS the audit row, which every
/// approver routed for the org sees in their inbox's <c>notices</c> (<c>GET /api/press/approvals</c>). Nothing is pushed beyond
/// the wire. Returns how many approvers that reaches (the cancelling human excluded). Scoped.
/// </summary>
public sealed class WireApprovalNotifier : IApprovalNotifier
{
    private readonly PressApprovalSettingsService _settings;
    private readonly PressApproverDirectory _directory;

    /// <summary>Creates the notifier.</summary>
    /// <param name="settings">The approval routing.</param>
    /// <param name="directory">Who holds the routed role or persona.</param>
    public WireApprovalNotifier(PressApprovalSettingsService settings, PressApproverDirectory directory)
    {
        ArgumentNullException.ThrowIfNull(settings);
        ArgumentNullException.ThrowIfNull(directory);
        _settings = settings;
        _directory = directory;
    }

    /// <inheritdoc />
    public async Task<int> NotifyEmbargoCancelledAsync(EmbargoCancelled cancelled, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(cancelled);

        var (_, routing) = await _settings.EffectiveAsync(cancelled.OrgPersonaId, cancellationToken);
        var approvers = await _directory.ApproversAsync(routing, cancellationToken);
        return approvers.Count(human => !string.Equals(human, cancelled.ActingHumanId, StringComparison.Ordinal));
    }
}
