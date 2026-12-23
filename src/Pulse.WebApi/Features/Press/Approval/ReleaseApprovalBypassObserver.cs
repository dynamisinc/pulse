namespace Pulse.WebApi.Features.Press.Approval;

using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.Channels.Contracts;

/// <summary>
/// Writes the Q-E5-6 audit row after a staff publish of a PENDING release commits (press-room story 06): a
/// <c>bypassed</c> <see cref="PressReleaseEvent"/> that closes the pending approval. The gate cannot write it (gates must be
/// side-effect free, F05), so it leaves the bypass in the request-scoped <see cref="PressApprovalPublishLedger"/> and this
/// observer, which the funnel calls only for a committed publish, writes it in its own unit of work. Scoped.
/// </summary>
/// <remarks>
/// Fail closed on scope (COR-001): it acts only inside the item's own, server-resolved exercise, in a fresh DI scope whose
/// <see cref="ExerciseContext"/> is set before the <see cref="PulseDbContext"/> is built. An observer fault is logged and never
/// fails the committed publish (FC-7).
/// </remarks>
public sealed partial class ReleaseApprovalBypassObserver : IContentPublishedObserver
{
    private readonly IServiceScopeFactory _scopes;
    private readonly IExerciseContext _exerciseContext;
    private readonly PressApprovalPublishLedger _ledger;
    private readonly ILogger<ReleaseApprovalBypassObserver> _logger;

    /// <summary>Creates the observer.</summary>
    /// <param name="scopes">Creates the observer's own unit of work.</param>
    /// <param name="exerciseContext">The request's server-resolved scope.</param>
    /// <param name="ledger">What the publish gate recorded in this scope.</param>
    /// <param name="logger">Diagnostics.</param>
    public ReleaseApprovalBypassObserver(
        IServiceScopeFactory scopes,
        IExerciseContext exerciseContext,
        PressApprovalPublishLedger ledger,
        ILogger<ReleaseApprovalBypassObserver> logger)
    {
        ArgumentNullException.ThrowIfNull(scopes);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(ledger);
        ArgumentNullException.ThrowIfNull(logger);
        _scopes = scopes;
        _exerciseContext = exerciseContext;
        _ledger = ledger;
        _logger = logger;
    }

    /// <inheritdoc />
    public async Task OnPublishedAsync(ContentItem item, CancellationToken cancellationToken = default)
    {
        ArgumentNullException.ThrowIfNull(item);

        if (_ledger.TakeBypass(item.Id) is not { } bypass)
        {
            return;
        }

        if (_exerciseContext.CurrentExerciseId is not { } ambient || ambient == Guid.Empty || ambient != item.ExerciseId)
        {
            LogOutOfScope(item.Id);
            return;
        }

        try
        {
            await RecordAsync(item, bypass);
        }
#pragma warning disable CA1031 // The publish has committed; its audit row must never fail it (logged for staff follow-up).
        catch (Exception ex)
        {
            LogRecordFailed(ex, item.Id, bypass.ApprovalId);
        }
#pragma warning restore CA1031
    }

    private async Task RecordAsync(ContentItem item, PressPendingBypass bypass)
    {
        await using var scope = _scopes.CreateAsyncScope();
        if (scope.ServiceProvider.GetRequiredService<IExerciseContext>() is not ExerciseContext context)
        {
            throw new InvalidOperationException(
                "The registered IExerciseContext is not settable; the bypass audit row cannot be written in scope (COR-001).");
        }

        // BEFORE anything that captures it (PulseDbContext reads it when built).
        context.CurrentExerciseId = item.ExerciseId;

        var services = scope.ServiceProvider;
        var db = services.GetRequiredService<PulseDbContext>();
        var trail = services.GetRequiredService<PressReleaseTrail>();
        // ONE read decides, and the slot comes from it (cold review CR-1): a decision that lands in between takes the slot.
        var read = await trail.ReadTrailAsync(item.Id, CancellationToken.None);
        var latest = read.Latest;
        if (latest is not { Kind: PressApprovalVocabulary.KindApprovalRequested } || latest.ApprovalId != bypass.ApprovalId)
        {
            // Decided or closed since the gate looked (an approver acted first): nothing is pending to close.
            return;
        }

        if (await trail.SlotTakenAsync(item.Id, read.NextSequence, CancellationToken.None))
        {
            return;
        }

        var time = await services.GetRequiredService<PressApprovalClock>().NowAsync(item.ExerciseId, CancellationToken.None);
        db.PressReleaseEvents.Add(new PressReleaseEvent
        {
            Id = Guid.NewGuid(),
            ExerciseId = item.ExerciseId,
            ContentItemId = item.Id,
            ApprovalId = bypass.ApprovalId,
            Sequence = read.NextSequence,
            Kind = PressApprovalVocabulary.KindBypassed,
            OrgPersonaId = latest.OrgPersonaId,
            ActingHumanId = bypass.ActingHumanId,
            ActorKind = PressApprovalVocabulary.ActorStaff,
            ScenarioTime = item.PublishedScenarioTime ?? time.ScenarioTime,
            WallClock = item.PublishedWallClock ?? time.WallClock,
            RequestedScenarioTime = latest.RequestedScenarioTime,
            RequestedWallClock = latest.RequestedWallClock,
            RequestedByHumanId = latest.RequestedByHumanId,
            ReleaseVersion = item.Version,
        });
        try
        {
            await db.SaveChangesAsync(CancellationToken.None);
        }
        catch (DbUpdateException ex) when (PressApprovalJson.IsUniqueViolation(ex))
        {
            // A concurrent decision took the slot: it closed (or decided) the approval; nothing to add.
            LogLostRace(item.Id, bypass.ApprovalId);
        }
    }

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Information,
        Message = "The bypass audit row of release {ReleaseId} (approval {ApprovalId}) lost its slot to a concurrent decision.")]
    private partial void LogLostRace(Guid releaseId, Guid approvalId);

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "Release {ReleaseId} was published outside its own exercise scope; the bypass audit row was not written.")]
    private partial void LogOutOfScope(Guid releaseId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Error,
        Message = "Writing the staff-bypass audit row of release {ReleaseId} (approval {ApprovalId}) failed; the publish committed.")]
    private partial void LogRecordFailed(Exception exception, Guid releaseId, Guid approvalId);
}
