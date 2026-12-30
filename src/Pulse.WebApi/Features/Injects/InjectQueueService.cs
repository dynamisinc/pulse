namespace Pulse.WebApi.Features.Injects;

using System.Collections.Generic;
using System.Linq;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Data;
using Pulse.WebApi.Data.Entities;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Steering;
using Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;
using Pulse.WebApi.Features.Identity.Staff;
using Pulse.WebApi.Features.Social;
using Pulse.WebApi.Features.Social.PersonaAdmin;

/// <summary>
/// The server-side scripted-post queue (inject-queue story 06; CTL-010 lite, CTL-011, CTL-014 lite): authoring,
/// reading, the controller state machine, and publishing through the ONE ingest funnel. Scoped, matching the
/// <see cref="PulseDbContext"/> unit of work it writes through; the background <see cref="InjectBurstRunner"/>
/// resolves it inside a per-exercise scope it creates itself.
/// </summary>
/// <remarks>
/// <para>
/// <b>Scope and identity are server-authoritative (COR-001, COR-018).</b> The exercise comes only from
/// <see cref="IExerciseContext"/> and the acting human only from <see cref="ICurrentStaffSessionAccessor"/>; no
/// request carries either, and every read and write goes through the central exercise filter and write guard. An id
/// from another exercise therefore reads exactly like an unknown id.
/// </para>
/// <para>
/// <b>Exactly once (IQ-9).</b> Every state change bumps <see cref="InjectItem.Version"/> (an EF concurrency token) in
/// the same <c>SaveChanges</c>. Publishing is claim → ingest → record: the claim is SAVED before the funnel is called,
/// so a concurrent second fire loses at the claim (<c>409</c>) and never reaches the funnel; the outcome is recorded
/// afterwards, retrying on a concurrency conflict so a controller's hold mid-publish can never erase a post that went
/// out. A claim that outlives <see cref="InjectBurstPlanner.ClaimLease"/> (a crash between claim and record) is
/// reconciled against the posts table before anything is published again, so a restart never double-posts.
/// </para>
/// <para>
/// <b>Nothing is marked fired that the funnel did not create.</b> A refusal records <c>failed</c> with the funnel's
/// message; an exception records <c>failed</c> unless the post provably exists.
/// </para>
/// <para>
/// <b>Lock contention is a lost race, never a 500.</b> SQL Server can choose one of two concurrent writers as a deadlock
/// victim (or time out a lock request) — <see cref="InjectLockConflicts"/>. The victim's work rolled back, so it is
/// treated exactly like an optimistic-concurrency conflict: a fire, retry, edit or delete answers the <c>409</c> with the
/// item as it is now; hold, release, skip and unskip reload and re-apply once, as they already do on a lost race; a
/// runner step skips the tick; recording a claimed post's outcome retries. The source of the one deadlock observed
/// (a fire's read against another fire's claim) is removed in <see cref="LoadItemAsync"/>; this is the safety net.
/// </para>
/// <para>
/// <b>Telemetry (IQ-8).</b> Exactly one <c>inject_action</c> event per controller action, in the same
/// <c>SaveChanges</c> as the state change it describes (for a fire, the save that records the outcome). The posts the
/// queue publishes get their own <c>post</c> event from the funnel. Runner-paced posts emit no action event: they are
/// not a controller action, and their own <c>post</c> event (with <c>origin: inject</c> + <c>injectId</c>) records them.
/// </para>
/// </remarks>
public sealed partial class InjectQueueService
{
    /// <summary>The readable refusal for fire/retry under FREEZE (IQ-5).</summary>
    public const string FrozenMessage = "The world is frozen. Resume the exercise before firing.";

    /// <summary>The readable refusal for fire/retry after EndEx (#640).</summary>
    public const string EndedMessage = "The exercise has ended, so nothing more can be fired.";

    /// <summary>The readable refusal for a stale <c>version</c>.</summary>
    public const string StaleVersionMessage = "Changed by someone else. Refresh to see the latest version.";

    private const string FallbackTimeZone = "UTC";
    private const string DeletedMessage = "This item was deleted by someone else.";
    private const int MaxRecordAttempts = 5;
    private const int MaxQueueAttempts = 3;
    private const int MaxErrorLength = 1000;

    private readonly PulseDbContext _dbContext;
    private readonly IExerciseContext _exerciseContext;
    private readonly ICurrentStaffSessionAccessor _staffSession;
    private readonly IExerciseClock _exerciseClock;
    private readonly PauseTierRegistry _pauseTiers;
    private readonly IInjectPostPublisher _publisher;
    private readonly IBurstJitterSource _jitter;
    private readonly TimeProvider _timeProvider;
    private readonly InjectRunnerSignal _runnerSignal;
    private readonly ILogger<InjectQueueService> _logger;

    /// <summary>Creates the queue service over its persistence, scope, identity, clock, pause and funnel collaborators.</summary>
    /// <param name="dbContext">The exercise-scoped persistence context.</param>
    /// <param name="exerciseContext">The server-authoritative exercise scope (COR-001).</param>
    /// <param name="staffSession">The server-side staff session — the only source of the acting human (COR-018).</param>
    /// <param name="exerciseClock">The native per-exercise scenario clock (COR-050/053).</param>
    /// <param name="pauseTiers">The in-memory tiered-pause state (IQ-5).</param>
    /// <param name="publisher">The one post ingest funnel (IQ-2), behind its publish seam.</param>
    /// <param name="jitter">The burst jitter source (IQ-4).</param>
    /// <param name="timeProvider">The server wall clock.</param>
    /// <param name="runnerSignal">Wakes the burst runner the moment an item starts (or resumes) firing.</param>
    /// <param name="logger">Diagnostics logger.</param>
    public InjectQueueService(
        PulseDbContext dbContext,
        IExerciseContext exerciseContext,
        ICurrentStaffSessionAccessor staffSession,
        IExerciseClock exerciseClock,
        PauseTierRegistry pauseTiers,
        IInjectPostPublisher publisher,
        IBurstJitterSource jitter,
        TimeProvider timeProvider,
        InjectRunnerSignal runnerSignal,
        ILogger<InjectQueueService> logger)
    {
        ArgumentNullException.ThrowIfNull(dbContext);
        ArgumentNullException.ThrowIfNull(exerciseContext);
        ArgumentNullException.ThrowIfNull(staffSession);
        ArgumentNullException.ThrowIfNull(exerciseClock);
        ArgumentNullException.ThrowIfNull(pauseTiers);
        ArgumentNullException.ThrowIfNull(publisher);
        ArgumentNullException.ThrowIfNull(jitter);
        ArgumentNullException.ThrowIfNull(timeProvider);
        ArgumentNullException.ThrowIfNull(runnerSignal);
        ArgumentNullException.ThrowIfNull(logger);

        _dbContext = dbContext;
        _exerciseContext = exerciseContext;
        _staffSession = staffSession;
        _exerciseClock = exerciseClock;
        _pauseTiers = pauseTiers;
        _publisher = publisher;
        _jitter = jitter;
        _timeProvider = timeProvider;
        _runnerSignal = runnerSignal;
        _logger = logger;
    }

    // ---- reads ---------------------------------------------------------------------------------------

    /// <summary><c>GET /api/injects</c>: the live items in queue order, with every child's status, plus the pause tier.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The queue, or the fail-closed result.</returns>
    public async Task<InjectResult<InjectQueueDto>> GetQueueAsync(CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectQueueDto>();
        }

        return InjectResult.Ok(await BuildQueueAsync(caller.ExerciseId, cancellationToken));
    }

    /// <summary><c>GET /api/injects/assignees</c>: the staff assigned to the active exercise, plus the caller's id.</summary>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The roster, or the fail-closed result.</returns>
    public async Task<InjectResult<InjectAssigneesDto>> GetAssigneesAsync(CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectAssigneesDto>();
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        var roster = await ReadRosterAsync(caller.ExerciseId, facts.OrganizationId, cancellationToken);

        return InjectResult.Ok(new InjectAssigneesDto
        {
            Me = caller.StaffUserId.ToString(),
            Assignees = roster
                .Select(entry => new InjectAssigneeDto
                {
                    Id = entry.StaffUserId.ToString(),
                    DisplayName = entry.DisplayName,
                    Role = entry.Role,
                })
                .ToList(),
        });
    }

    // ---- authoring -----------------------------------------------------------------------------------

    /// <summary><c>POST /api/injects</c>: validates and creates a <c>pending</c> item at the end of the queue.</summary>
    /// <param name="request">The untrusted write body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The created item, a validation failure, or the fail-closed result.</returns>
    public async Task<InjectResult<InjectItemDto>> CreateAsync(
        InjectItemWriteRequest? request,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        var parse = InjectItemValidator.Parse(request);
        if (parse.Draft is not { } draft)
        {
            return InjectResult.Invalid<InjectItemDto>(parse.Error!);
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        var referenceError = await CheckReferencesAsync(draft, caller.ExerciseId, facts, editedItem: null, cancellationToken);
        if (referenceError is not null)
        {
            return InjectResult.Invalid<InjectItemDto>(referenceError);
        }

        var time = TimeFor(caller.ExerciseId, facts);
        var item = new InjectItem
        {
            Id = Guid.NewGuid(),
            ExerciseId = caller.ExerciseId,
            Kind = draft.Kind,
            Title = draft.Title,
            Status = InjectStatuses.Pending,
            Version = 1,
            CreatedByHumanId = caller.StaffUserId,
            CreatedAt = time.WallClock,
            UpdatedAt = time.WallClock,
        };
        ApplyItemFields(item, draft);
        ApplyChildren(item, draft, time.WallClock);

        // A create changes the queue's membership, so it bumps the queue token in the same save. Losing that race (to a
        // reorder, a delete or another create — or two first-ever creates inserting the token row) is not the
        // caller's problem: nothing they sent is stale, so take a fresh order slot and try again.
        for (var attempt = 1; ; attempt++)
        {
            item.Order = (await LiveItems(caller.ExerciseId).MaxAsync(row => (int?)row.Order, cancellationToken) ?? 0) + 1;
            await BumpQueueAsync(caller.ExerciseId, cancellationToken);
            _dbContext.InjectItems.Add(item);
            _dbContext.TelemetryEvents.Add(InjectTelemetry.ForItem(item, InjectActions.Create, caller.StaffUserId, time));

            try
            {
                await _dbContext.SaveChangesAsync(cancellationToken);
                break;
            }
            catch (DbUpdateException) when (attempt < MaxQueueAttempts)
            {
                _dbContext.ChangeTracker.Clear();
            }
        }

        return InjectResult.Created(await ProjectAsync(item, facts, cancellationToken));
    }

    /// <summary>
    /// <c>PUT /api/injects/{id}</c>: replaces an item's content while it is <c>pending</c>, <c>held</c> or <c>failed</c>
    /// and no post is in flight. The body's <c>version</c> must match (IQ-9). A child that echoes the <c>id</c> of an
    /// existing child keeps its identity (id, status, published post, and the replies pointing at it); a child without
    /// an <c>id</c> is new; an existing child not echoed is removed (soft-deleted). Posts that already went out must be
    /// echoed unchanged — a published post is corrected with a takedown, never by rewriting the record (<c>409</c>).
    /// </summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="request">The untrusted write body, including <c>version</c>.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The edited item, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> UpdateAsync(
        Guid itemId,
        InjectItemWriteRequest? request,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        try
        {
            return await UpdateCoreAsync(itemId, request, caller, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            LogLockConflict(ex, InjectActions.Edit, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.Edit, cancellationToken);
        }
    }

    /// <summary>The body of an edit once the caller is resolved; a lock conflict anywhere in it is the caller's 409.</summary>
    private async Task<InjectResult<InjectItemDto>> UpdateCoreAsync(
        Guid itemId,
        InjectItemWriteRequest? request,
        Caller caller,
        CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (item is null)
        {
            return InjectResult.NotFound<InjectItemDto>();
        }

        var parse = InjectItemValidator.Parse(request);
        if (parse.Draft is not { } draft)
        {
            return InjectResult.Invalid<InjectItemDto>(parse.Error!);
        }

        if (request!.Version is not { } version)
        {
            return InjectResult.Invalid<InjectItemDto>("version is required.");
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        if (version != item.Version)
        {
            return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, await ProjectAsync(item, facts, cancellationToken));
        }

        if (InjectTransitions.WhyNotEditable(item) is { } notEditable)
        {
            return InjectResult.Conflict<InjectItemDto>(notEditable, await ProjectAsync(item, facts, cancellationToken));
        }

        var referenceError = await CheckReferencesAsync(draft, caller.ExerciseId, facts, item, cancellationToken);
        if (referenceError is not null)
        {
            return InjectResult.Invalid<InjectItemDto>(referenceError);
        }

        if (InjectTransitions.WhyEditWouldRewriteHistory(item, draft) is { } rewritesHistory)
        {
            return InjectResult.Conflict<InjectItemDto>(rewritesHistory, await ProjectAsync(item, facts, cancellationToken));
        }

        var wasReserve = item.IsReserve;
        if (draft.IsReserve is { } isReserve && InjectTransitions.SetReserve(item, isReserve) is { } notMovable)
        {
            return InjectResult.Conflict<InjectItemDto>(notMovable, await ProjectAsync(item, facts, cancellationToken));
        }

        var time = TimeFor(caller.ExerciseId, facts);
        ApplyItemFields(item, draft);
        ApplyChildren(item, draft, time.WallClock);
        if (item.IsReserve != wasReserve)
        {
            _dbContext.TelemetryEvents.Add(InjectTelemetry.ForReserveChanged(item, caller.StaffUserId, time));
        }

        return await SaveActionAsync(item, InjectActions.Edit, caller, facts, time, cancellationToken);
    }

    /// <summary>
    /// <c>DELETE /api/injects/{id}?version=n</c>: soft-deletes (XC-010) an item that is <c>pending</c>, <c>held</c>,
    /// <c>skipped</c> or <c>failed</c>. A <c>firing</c> or <c>fired</c> item cannot be deleted.
    /// </summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="version">The version the caller last read.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The deleted result, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> DeleteAsync(
        Guid itemId,
        int? version,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        if (version is null)
        {
            return InjectResult.Invalid<InjectItemDto>("version is required.");
        }

        try
        {
            return await DeleteCoreAsync(itemId, version.Value, caller, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            LogLockConflict(ex, InjectActions.Delete, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.Delete, cancellationToken);
        }
    }

    /// <summary>The body of a delete once the caller is resolved; a lock conflict anywhere in it is the caller's 409.</summary>
    private async Task<InjectResult<InjectItemDto>> DeleteCoreAsync(
        Guid itemId,
        int version,
        Caller caller,
        CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (item is null)
        {
            return InjectResult.NotFound<InjectItemDto>();
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        if (version != item.Version)
        {
            return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, await ProjectAsync(item, facts, cancellationToken));
        }

        if (InjectTransitions.WhyNotDeletable(item) is { } notDeletable)
        {
            return InjectResult.Conflict<InjectItemDto>(notDeletable, await ProjectAsync(item, facts, cancellationToken));
        }

        var time = TimeFor(caller.ExerciseId, facts);
        item.DeletedAt = time.WallClock;
        await BumpQueueAsync(caller.ExerciseId, cancellationToken);
        if (await TrySaveAsync(item, InjectActions.Delete, caller.StaffUserId, time, cancellationToken))
        {
            return InjectResult.Deleted<InjectItemDto>();
        }

        // Lost a race — often only on the QUEUE token (a create or reorder elsewhere), which says nothing about this
        // item. Re-check ONCE against fresh state: the caller's version must still be current and the item deletable.
        var fresh = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (fresh is null)
        {
            return InjectResult.Conflict<InjectItemDto>(DeletedMessage, null);
        }

        if (version != fresh.Version)
        {
            return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, await ProjectAsync(fresh, facts, cancellationToken));
        }

        if (InjectTransitions.WhyNotDeletable(fresh) is { } freshRefusal)
        {
            return InjectResult.Conflict<InjectItemDto>(freshRefusal, await ProjectAsync(fresh, facts, cancellationToken));
        }

        time = TimeFor(caller.ExerciseId, facts);
        fresh.DeletedAt = time.WallClock;
        await BumpQueueAsync(caller.ExerciseId, cancellationToken);
        return await TrySaveAsync(fresh, InjectActions.Delete, caller.StaffUserId, time, cancellationToken)
            ? InjectResult.Deleted<InjectItemDto>()
            : await ConflictWithCurrentAsync(itemId, caller.ExerciseId, facts, InjectActions.Delete, cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/injects/reorder</c>: sets the queue order. <c>ids</c> must name every live item exactly once.
    /// Order is presentation, not item state, so it does not bump any item's version (an editor's version stays valid);
    /// it is serialized against creates and deletes by the per-exercise <see cref="InjectQueueState"/> token instead, so
    /// a set that changed after the read is a <c>409</c>, never a silent success.
    /// </summary>
    /// <param name="request">The untrusted reorder body.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The reordered queue, or the refusal.</returns>
    public async Task<InjectResult<InjectQueueDto>> ReorderAsync(
        InjectReorderRequest? request,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectQueueDto>();
        }

        const string FullListMessage = "ids must list every item in the queue exactly once.";
        if (request?.Ids is not { } rawIds)
        {
            return InjectResult.Invalid<InjectQueueDto>(FullListMessage);
        }

        var ids = new List<Guid>(rawIds.Count);
        foreach (var raw in rawIds)
        {
            if (!Guid.TryParse(raw, out var id))
            {
                return InjectResult.Invalid<InjectQueueDto>(FullListMessage);
            }

            ids.Add(id);
        }

        // Read the queue token BEFORE the membership: any create or delete that lands after this read bumps the token,
        // so the save below fails rather than writing an order computed for a set that no longer exists.
        await BumpQueueAsync(caller.ExerciseId, cancellationToken);
        var items = await LiveItems(caller.ExerciseId).ToListAsync(cancellationToken);
        var byId = items.ToDictionary(item => item.Id);
        if (ids.Count != items.Count || ids.Distinct().Count() != ids.Count || ids.Any(id => !byId.ContainsKey(id)))
        {
            return InjectResult.Invalid<InjectQueueDto>(FullListMessage);
        }

        WriteQueueOrder(ids.Select(id => byId[id]).ToList());

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        var time = TimeFor(caller.ExerciseId, facts);
        _dbContext.TelemetryEvents.Add(InjectTelemetry.ForReorder(caller.ExerciseId, caller.StaffUserId, time));

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException)
        {
            // The queue token (an item was created or deleted meanwhile) or an item token (one was edited) moved.
            _dbContext.ChangeTracker.Clear();
            return InjectResult.Conflict<InjectQueueDto>(
                "The queue changed while you were reordering. Refresh and try again.", null);
        }

        return InjectResult.Ok(await BuildQueueAsync(caller.ExerciseId, cancellationToken));
    }

    // ---- the controller state machine ----------------------------------------------------------------

    /// <summary><c>POST /api/injects/{id}/hold</c>: <c>pending → held</c>, or <c>firing → held</c> for a burst.</summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item, or the refusal.</returns>
    public Task<InjectResult<InjectItemDto>> HoldAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, InjectActions.Hold, (item, _) => InjectTransitions.Hold(item), cancellationToken);

    /// <summary><c>POST /api/injects/{id}/release</c>: <c>held → pending</c>, or <c>held → firing</c> for a started burst.</summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> ReleaseAsync(Guid itemId, CancellationToken cancellationToken = default)
    {
        try
        {
            return await TransitionAsync(
                itemId,
                InjectActions.Release,
                (item, caller) => InjectTransitions.Release(item, caller.StaffUserId),
                cancellationToken);
        }
        finally
        {
            // Unconditional, as for Fire and Retry: the idle runner sleeps until woken, and a release that committed
            // `firing` but then failed must not strand the burst. A spurious wake costs one sweep.
            _runnerSignal.Wake();
        }
    }

    /// <summary><c>POST /api/injects/{id}/skip</c>: <c>pending|held → skipped</c>; remaining posts are skipped.</summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item, or the refusal.</returns>
    public Task<InjectResult<InjectItemDto>> SkipAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, InjectActions.Skip, (item, _) => InjectTransitions.Skip(item), cancellationToken);

    /// <summary><c>POST /api/injects/{id}/unskip</c>: <c>skipped → pending</c>, or <c>→ held</c> when anything went out.</summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item, or the refusal.</returns>
    public Task<InjectResult<InjectItemDto>> UnskipAsync(Guid itemId, CancellationToken cancellationToken = default) =>
        TransitionAsync(itemId, InjectActions.Unskip, (item, _) => InjectTransitions.Unskip(item), cancellationToken);

    /// <summary>
    /// <c>POST /api/injects/{id}/fire</c>: publishes through the funnel. A <c>post</c> publishes now and moves to
    /// <c>fired</c> (or <c>failed</c>, with the funnel's message). A fresh <c>burst</c> computes its jittered pacing,
    /// publishes its first post now and moves to <c>firing</c>; the runner publishes the rest. A held burst that had
    /// already started is released with its next post due now. Refused under FREEZE (IQ-5) — but not under PAUSE
    /// INJECTS, which only suspends the runner.
    /// </summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item after the fire, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> FireAsync(Guid itemId, CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        try
        {
            return await FireCoreAsync(itemId, caller, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            // Another writer had the item's rows (in practice: a concurrent fire's claim). Whatever this request did not
            // finish rolled back, so it is the same lost race as a stale version — the 409 with the item as it is now.
            LogLockConflict(ex, InjectActions.Fire, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.Fire, cancellationToken);
        }
        finally
        {
            // Unconditional: a burst's fire commits `firing` and its claim BEFORE publishing, so a failure after that
            // commit (a lock conflict on the record step, any other database error) leaves an item firing that only the
            // sleeping runner can finish. A spurious wake costs one sweep; a missed one strands the pile-on.
            _runnerSignal.Wake();
        }
    }

    /// <summary>The body of a fire once the caller is resolved; a lock conflict anywhere in it is the caller's 409.</summary>
    private async Task<InjectResult<InjectItemDto>> FireCoreAsync(Guid itemId, Caller caller, CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (item is null)
        {
            return InjectResult.NotFound<InjectItemDto>();
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        var refusal = facts.HasEnded ? EndedMessage
            : IsFrozen(caller.ExerciseId) ? FrozenMessage : InjectTransitions.WhyNotFireable(item);
        if (refusal is not null)
        {
            return InjectResult.Conflict<InjectItemDto>(refusal, await ProjectAsync(item, facts, cancellationToken));
        }

        var parents = await ReadExternalParentsAsync(item, cancellationToken);
        if (item.Kind == InjectKinds.Post && ParentRefusal(item, parents) is { } parentRefusal)
        {
            return InjectResult.Conflict<InjectItemDto>(parentRefusal, await ProjectAsync(item, facts, cancellationToken));
        }

        var time = TimeFor(caller.ExerciseId, facts);
        var children = InjectTransitions.LiveChildren(item);

        if (!InjectTransitions.HasStarted(item))
        {
            // First release: anchor the pacing, record who pressed Fire, and lay out the jittered offsets (IQ-4).
            item.ReleasedAt = time.WallClock;
            item.ShiftSeconds = 0;
            item.FiredByHumanId = caller.StaffUserId;
            item.FiredScenarioTime = time.ScenarioTime;

            var offsets = item.Kind == InjectKinds.Burst
                ? InjectBurstPacing.ComputeOffsets(
                    children.Count,
                    item.BurstWindowSeconds ?? InjectItemValidator.DefaultBurstWindowSeconds,
                    _jitter)
                : Enumerable.Repeat(0, children.Count).ToList();
            for (var index = 0; index < children.Count; index++)
            {
                children[index].DueOffsetSeconds = offsets[index];
            }
        }
        else if (children.FirstOrDefault(post => post.Status == InjectPostStatuses.Pending) is { } next)
        {
            // A held burst that had started: Fire is "release, and go now" — the next post is due immediately and
            // the rest keep their spacing behind it.
            item.ShiftSeconds = InjectBurstPlanner.ShiftToMakeDueNow(item, next, time.WallClock);
        }

        item.Status = InjectStatuses.Firing;
        item.DriverHumanId = caller.StaffUserId;

        return await StepForCallerAsync(item, caller, facts, time, parents, InjectActions.Fire, cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/injects/{id}/retry</c>: re-fires a <c>failed</c> item's failed posts. A <c>post</c> publishes now;
    /// a <c>burst</c> returns its failed posts to pending and goes back to <c>firing</c> for the runner. Refused under
    /// FREEZE (IQ-5).
    /// </summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item after the retry, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> RetryAsync(Guid itemId, CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        try
        {
            return await RetryCoreAsync(itemId, caller, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            LogLockConflict(ex, InjectActions.Retry, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.Retry, cancellationToken);
        }
        finally
        {
            // Unconditional, as for Fire: a retry that committed `firing` and then failed must not strand the burst.
            _runnerSignal.Wake();
        }
    }

    /// <summary>The body of a retry once the caller is resolved; a lock conflict anywhere in it is the caller's 409.</summary>
    private async Task<InjectResult<InjectItemDto>> RetryCoreAsync(Guid itemId, Caller caller, CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (item is null)
        {
            return InjectResult.NotFound<InjectItemDto>();
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        var refusal = facts.HasEnded ? EndedMessage
            : IsFrozen(caller.ExerciseId) ? FrozenMessage : InjectTransitions.WhyNotRetryable(item);
        if (refusal is not null)
        {
            return InjectResult.Conflict<InjectItemDto>(refusal, await ProjectAsync(item, facts, cancellationToken));
        }

        var parents = await ReadExternalParentsAsync(item, cancellationToken);
        if (item.Kind == InjectKinds.Post && ParentRefusal(item, parents) is { } parentRefusal)
        {
            return InjectResult.Conflict<InjectItemDto>(parentRefusal, await ProjectAsync(item, facts, cancellationToken));
        }

        var time = TimeFor(caller.ExerciseId, facts);
        var failed = InjectTransitions.LiveChildren(item)
            .Where(post => post.Status == InjectPostStatuses.Failed)
            .ToList();
        foreach (var post in failed)
        {
            post.Status = InjectPostStatuses.Pending;
            post.Error = null;
            post.ClaimedAt = null;
        }

        item.Error = null;
        item.Status = InjectStatuses.Firing;
        item.DriverHumanId = caller.StaffUserId;
        item.ReleasedAt ??= time.WallClock;

        if (item.Kind == InjectKinds.Burst)
        {
            // The runner re-publishes the failed posts in order, one per tick, via the lateness rule.
            return await SaveActionAsync(item, InjectActions.Retry, caller, facts, time, cancellationToken);
        }

        if (failed.FirstOrDefault() is { } retried)
        {
            item.ShiftSeconds = InjectBurstPlanner.ShiftToMakeDueNow(item, retried, time.WallClock);
        }

        return await StepForCallerAsync(item, caller, facts, time, parents, InjectActions.Retry, cancellationToken);
    }

    /// <summary>
    /// <c>POST /api/injects/{itemId}/mark-fired</c> (demo-feedback DF-36): records a <c>pending</c>, <c>held</c> or
    /// <c>failed</c> item as <c>fired</c> WITHOUT publishing — the inject was delivered outside Pulse, or posted by hand.
    /// The rule is <see cref="InjectTransitions.MarkFired"/> (children that never published → <c>skipped</c>; the fired
    /// stamps, exercise clock, only when the item never started). Bumps the item version and emits one
    /// <see cref="InjectTelemetry.MarkedFiredEventType"/> event (the acting controller) in the same save.
    /// </summary>
    /// <remarks>
    /// Nothing reaches participants: the funnel is never called and the item never becomes <c>firing</c>, so the burst
    /// runner never sees it. That is why it is allowed under FREEZE and PAUSE INJECTS (unlike fire and retry). A stale
    /// <paramref name="expectedVersion"/>, any other status, or a post of the item in flight right now is a <c>409</c>
    /// with the item as it is; no undo.
    /// </remarks>
    /// <param name="itemId">The item id.</param>
    /// <param name="expectedVersion">The item version the caller last read (required).</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item as marked, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> MarkFiredAsync(
        Guid itemId,
        int? expectedVersion,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        if (expectedVersion is null)
        {
            return InjectResult.Invalid<InjectItemDto>("expectedVersion is required.");
        }

        try
        {
            return await MarkFiredCoreAsync(itemId, expectedVersion.Value, caller, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            LogLockConflict(ex, InjectActions.MarkFired, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.MarkFired, cancellationToken);
        }
    }

    /// <summary>The body of a mark-fired once the caller is resolved; a lock conflict anywhere in it is the caller's 409.</summary>
    private async Task<InjectResult<InjectItemDto>> MarkFiredCoreAsync(
        Guid itemId,
        int expectedVersion,
        Caller caller,
        CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
        if (item is null)
        {
            return InjectResult.NotFound<InjectItemDto>();
        }

        var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
        if (expectedVersion != item.Version)
        {
            return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, await ProjectAsync(item, facts, cancellationToken));
        }

        var time = TimeFor(caller.ExerciseId, facts);
        if (InjectTransitions.MarkFired(item, caller.StaffUserId, time.ScenarioTime) is { } refusal)
        {
            return InjectResult.Conflict<InjectItemDto>(refusal, await ProjectAsync(item, facts, cancellationToken));
        }

        // Its own event type, not an inject_action (so no action is passed to the save): one event, same unit of work.
        _dbContext.TelemetryEvents.Add(InjectTelemetry.ForMarkedFired(item, caller.StaffUserId, time));
        if (!await TrySaveAsync(item, action: null, caller.StaffUserId, time, cancellationToken))
        {
            return await ConflictWithCurrentAsync(itemId, caller.ExerciseId, facts, InjectActions.MarkFired, cancellationToken);
        }

        return InjectResult.Ok(await ProjectAsync(item, facts, cancellationToken));
    }

    /// <summary>
    /// <c>POST /api/injects/{itemId}/reserve</c> (PDF-13): moves an item between the timeline and Reserve before its first
    /// release, with one <see cref="InjectTelemetry.ReserveChangedEventType"/> event in the same save. The status, order and
    /// posts are untouched. An item already there is returned as it is, with no event.
    /// </summary>
    /// <param name="itemId">The item id.</param>
    /// <param name="request">Where it goes, and the version the caller last read.</param>
    /// <param name="cancellationToken">Cancellation token.</param>
    /// <returns>The item, or the refusal.</returns>
    public async Task<InjectResult<InjectItemDto>> SetReserveAsync(
        Guid itemId,
        InjectReserveRequest? request,
        CancellationToken cancellationToken = default)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        if (request?.IsReserve is not { } isReserve)
        {
            return InjectResult.Invalid<InjectItemDto>("isReserve is required.");
        }

        if (request.ExpectedVersion is not { } expectedVersion)
        {
            return InjectResult.Invalid<InjectItemDto>("expectedVersion is required.");
        }

        try
        {
            var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
            if (item is null)
            {
                return InjectResult.NotFound<InjectItemDto>();
            }

            var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
            if (expectedVersion != item.Version)
            {
                return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, await ProjectAsync(item, facts, cancellationToken));
            }

            if (item.IsReserve == isReserve)
            {
                return InjectResult.Ok(await ProjectAsync(item, facts, cancellationToken));
            }

            if (InjectTransitions.SetReserve(item, isReserve) is { } refusal)
            {
                return InjectResult.Conflict<InjectItemDto>(refusal, await ProjectAsync(item, facts, cancellationToken));
            }

            var time = TimeFor(caller.ExerciseId, facts);
            _dbContext.TelemetryEvents.Add(InjectTelemetry.ForReserveChanged(item, caller.StaffUserId, time));
            return await TrySaveAsync(item, action: null, caller.StaffUserId, time, cancellationToken)
                ? InjectResult.Ok(await ProjectAsync(item, facts, cancellationToken))
                : await ConflictWithCurrentAsync(itemId, caller.ExerciseId, facts, InjectActions.Reserve, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            LogLockConflict(ex, InjectActions.Reserve, itemId);
            return await CurrentItemConflictAsync(itemId, caller.ExerciseId, InjectActions.Reserve, cancellationToken);
        }
    }

    // ---- the runner's entry point --------------------------------------------------------------------

    /// <summary>
    /// The <see cref="InjectBurstRunner"/>'s per-item step: publishes at most ONE due post of a <c>firing</c> item in
    /// the resolved scope. Does nothing under PAUSE INJECTS or FREEZE, for a held/settled item, or when the next post
    /// is not due — the lateness rule (IQ-4) then keeps the remainder's spacing when it resumes. A concurrent writer
    /// winning the claim — or SQL Server choosing this step as a deadlock victim (<see cref="InjectLockConflicts"/>) —
    /// simply means this tick does nothing; the next tick tries again.
    /// </summary>
    /// <param name="itemId">The firing item to advance.</param>
    /// <param name="cancellationToken">Cancellation token (honoured only before a claim is saved).</param>
    /// <returns>A task that completes when the step is done.</returns>
    public async Task AdvanceAsync(Guid itemId, CancellationToken cancellationToken = default)
    {
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return;
        }

        var exerciseId = scope.Value;
        if (_pauseTiers.GetTier(exerciseId) is PauseTier.Injects or PauseTier.Freeze)
        {
            return;
        }

        try
        {
            await AdvanceCoreAsync(itemId, exerciseId, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            _dbContext.ChangeTracker.Clear();
            LogRunnerStepSkipped(ex, itemId);
        }
    }

    /// <summary>The body of one runner step in the resolved exercise.</summary>
    private async Task AdvanceCoreAsync(Guid itemId, Guid exerciseId, CancellationToken cancellationToken)
    {
        var item = await LoadItemAsync(itemId, exerciseId, cancellationToken);
        if (item is null || item.Status != InjectStatuses.Firing)
        {
            return;
        }

        var facts = await ReadExerciseFactsAsync(exerciseId, cancellationToken);
        if (facts.HasEnded)
        {
            return; // The rest of a burst never lands after EndEx (#640); it continues only if the exercise is reopened.
        }

        var time = TimeFor(exerciseId, facts);
        var parents = await ReadExternalParentsAsync(item, cancellationToken);
        var driver = item.DriverHumanId ?? item.FiredByHumanId ?? item.CreatedByHumanId;

        await StepAsync(item, driver, time, parents, action: null, hasPendingChanges: false, cancellationToken);
    }

    // ---- publishing internals ------------------------------------------------------------------------

    /// <summary>Runs one step for a controller action and maps the outcome to the response.</summary>
    private async Task<InjectResult<InjectItemDto>> StepForCallerAsync(
        InjectItem item,
        Caller caller,
        ExerciseFacts facts,
        InjectEventTime time,
        InjectReplyParents parents,
        string action,
        CancellationToken cancellationToken)
    {
        var settled = await StepAsync(
            item, caller.StaffUserId, time, parents, action, hasPendingChanges: true, cancellationToken);

        if (settled is null)
        {
            return await ConflictWithCurrentAsync(item.Id, caller.ExerciseId, facts, action, cancellationToken);
        }

        WakeRunnerIfFiring(settled);
        return InjectResult.Ok(await ProjectAsync(settled, facts, cancellationToken));
    }

    /// <summary>
    /// Runs ONE planner step on a tracked item and persists it. Returns the item as finally saved, or <c>null</c> when
    /// a concurrent writer won (the caller maps that to a <c>409</c>, or the runner skips the tick).
    /// </summary>
    /// <param name="item">The tracked item, possibly carrying unsaved mutations from the caller.</param>
    /// <param name="attributedHuman">The staff user a published post is attributed to (COR-018).</param>
    /// <param name="time">The one clock read for this step.</param>
    /// <param name="parents">The publish state of reply parents in other items.</param>
    /// <param name="action">The controller action to record (<c>null</c> for a runner step).</param>
    /// <param name="hasPendingChanges">Whether the caller mutated the item, so even a waiting step must be saved.</param>
    /// <param name="cancellationToken">Cancellation token — honoured only up to the claim.</param>
    private async Task<InjectItem?> StepAsync(
        InjectItem item,
        Guid attributedHuman,
        InjectEventTime time,
        InjectReplyParents parents,
        string? action,
        bool hasPendingChanges,
        CancellationToken cancellationToken)
    {
        var step = InjectBurstPlanner.Next(item, time.WallClock, parents);

        switch (step.Kind)
        {
            case InjectStepKind.Wait when !hasPendingChanges:
                return item;

            case InjectStepKind.Wait:
                return await TrySaveAsync(item, action, attributedHuman, time, cancellationToken) ? item : null;

            case InjectStepKind.Complete:
                InjectTransitions.Settle(item);
                return await TrySaveAsync(item, action, attributedHuman, time, cancellationToken) ? item : null;

            case InjectStepKind.Fail:
                var failed = step.Child!;
                failed.Status = InjectPostStatuses.Failed;
                failed.Error = Truncate(step.Error);
                item.ShiftSeconds += step.LatenessSeconds;
                InjectTransitions.Settle(item);
                return await TrySaveAsync(item, action, attributedHuman, time, cancellationToken) ? item : null;

            case InjectStepKind.Reconcile:
                return await ReconcileAsync(item, step.Child!, action, attributedHuman, time, cancellationToken);

            case InjectStepKind.Publish:
                // Claim BEFORE calling the funnel: the claim and the lateness shift are saved under the item's
                // version, so a concurrent fire (or a second runner instance) loses here and never publishes.
                // A controller's action event is NOT emitted here: it is pinned to the claim (a pre-assigned EventId) and
                // emitted by whichever save resolves the claim — the record, a give-up, or a later reconcile — so it is
                // exactly once even across a crash (XC-004, the event's primary key enforces it).
                var claimed = step.Child!;
                claimed.ClaimedAt = time.WallClock;
                if (action is not null)
                {
                    claimed.ClaimEventId = Guid.NewGuid().ToString();
                    claimed.ClaimAction = action;
                    claimed.ClaimActorId = attributedHuman;
                }

                item.ShiftSeconds += step.LatenessSeconds;
                if (!await TrySaveAsync(item, action: null, attributedHuman, time, cancellationToken))
                {
                    return null;
                }

                return await PublishClaimedAsync(item, claimed, step.ParentPostId, attributedHuman, time);

            default:
                return item;
        }
    }

    /// <summary>
    /// Calls the funnel for a claimed child and records the outcome. Runs to completion regardless of request
    /// cancellation: once claimed, abandoning the record step would strand a published post outside the queue.
    /// </summary>
    private async Task<InjectItem?> PublishClaimedAsync(
        InjectItem item,
        InjectItemPost child,
        Guid? parentPostId,
        Guid attributedHuman,
        InjectEventTime time)
    {
        var (request, attribution) = InjectPostRequestFactory.Build(item, child, parentPostId, attributedHuman, time);
        var itemId = item.Id;
        var exerciseId = item.ExerciseId;
        var childId = child.Id;

        ChildOutcome outcome;
        try
        {
            var result = await _publisher.PublishAsync(request, attribution, CancellationToken.None);
            outcome = result is { Outcome: PostIngestOutcome.Created, Post: { } post }
                ? ChildOutcome.Published(post, attributedHuman)
                : ChildOutcome.Refused(result.ValidationError ?? "The post could not be published in this exercise.");
        }
#pragma warning disable CA1031 // A funnel fault must be RECORDED (never a silent claim, never a false "fired").
        catch (Exception ex)
        {
            LogPublishFailed(ex, itemId, childId);

            // The failed unit of work may still hold the funnel's unsaved post/telemetry rows: drop them, then ask
            // the database whether the post committed before the fault (e.g. the broadcast threw after the save).
            _dbContext.ChangeTracker.Clear();
            var orphan = await FindUnrecordedPostAsync(itemId, exerciseId, CancellationToken.None);
            outcome = orphan is not null
                ? ChildOutcome.Published(orphan, attributedHuman)
                : ChildOutcome.Refused("Publishing failed unexpectedly. Retry to try again.");
        }
#pragma warning restore CA1031

        return await RecordAsync(itemId, exerciseId, childId, outcome, time);
    }

    /// <summary>
    /// Records a claimed child's outcome and settles the item, retrying on a concurrency conflict (a controller may
    /// hold or skip the item while the post is in flight; the post went out regardless and must be recorded). The
    /// claim's pending action event (if a controller made it) rides in the same save.
    /// </summary>
    /// <returns>The item as recorded — or, if recording gave up, as it is now (its claim left for reconcile).</returns>
    private async Task<InjectItem?> RecordAsync(
        Guid itemId,
        Guid exerciseId,
        Guid childId,
        ChildOutcome outcome,
        InjectEventTime time)
    {
        for (var attempt = 1; ; attempt++)
        {
            InjectItem? item;
            try
            {
                item = await LoadItemAsync(itemId, exerciseId, CancellationToken.None);
            }
            catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex) && attempt < MaxRecordAttempts)
            {
                // A deadlock victim on the reload is one more lost race: the post went out regardless, so try again.
                _dbContext.ChangeTracker.Clear();
                LogLockConflict(ex, "record", itemId);
                continue;
            }

            var child = item?.Posts.FirstOrDefault(post => post.Id == childId);
            if (item is null || child is null)
            {
                return item;
            }

            var pendingEvent = PendingClaimEvent(child);
            outcome.ApplyTo(child);
            ClearClaim(child);
            if (outcome.IsPublished)
            {
                item.LastPublishedAt = time.WallClock;
            }

            InjectTransitions.Settle(item);
            AddClaimEvent(item, pendingEvent, time);

            if (await TrySaveAsync(item, action: null, Guid.Empty, time, CancellationToken.None))
            {
                return item;
            }

            if (attempt >= MaxRecordAttempts)
            {
                // Leave the claim in place: once the lease expires the runner reconciles it against the posts table.
                // The controller's action event must not wait for that, so emit it now, on its own (L2).
                LogRecordAbandoned(itemId, childId);
                return await EmitAbandonedClaimEventAsync(itemId, exerciseId, childId, time);
            }
        }
    }

    /// <summary>
    /// After recording gave up: emits the claim's pending action event on its own — an insert that touches no item row,
    /// so it cannot lose the race that defeated the record — and returns the item as it is now. Under the claim's
    /// pre-assigned EventId, so the later reconcile (which re-checks) never emits it twice.
    /// </summary>
    private async Task<InjectItem?> EmitAbandonedClaimEventAsync(
        Guid itemId,
        Guid exerciseId,
        Guid childId,
        InjectEventTime time)
    {
        _dbContext.ChangeTracker.Clear();
        var item = await LoadItemAsync(itemId, exerciseId, CancellationToken.None);
        var child = item?.Posts.FirstOrDefault(post => post.Id == childId);
        if (item is null || child is null || PendingClaimEvent(child) is not { } pending)
        {
            return item;
        }

        AddClaimEvent(item, pending, time);
        try
        {
            await _dbContext.SaveChangesAsync(CancellationToken.None);
        }
        catch (DbUpdateException)
        {
            // Already emitted (the primary key says so) — exactly once holds either way.
            _dbContext.ChangeTracker.Clear();
        }

        return item;
    }

    /// <summary>
    /// Resolves a claim that outlived its lease: if the funnel did create the post, record it as fired; otherwise
    /// drop the claim so the child is published normally on a later step. Never publishes in the same step.
    /// </summary>
    private async Task<InjectItem?> ReconcileAsync(
        InjectItem item,
        InjectItemPost child,
        string? action,
        Guid attributedHuman,
        InjectEventTime time,
        CancellationToken cancellationToken)
    {
        var orphan = await FindUnrecordedPostAsync(item.Id, item.ExerciseId, cancellationToken);
        if (orphan is not null)
        {
            var actor = Guid.TryParse(orphan.ActingHumanId, out var human) ? human : attributedHuman;
            ChildOutcome.Published(orphan, actor).ApplyTo(child);
            item.LastPublishedAt = time.WallClock;
            LogClaimReconciled(item.Id, child.Id, orphan.Id);
        }

        // A controller's claim still owes its one action event unless a give-up already emitted it (L2).
        var pendingEvent = PendingClaimEvent(child);
        if (pendingEvent is not null
            && await _dbContext.TelemetryEvents.AnyAsync(evt => evt.EventId == pendingEvent.EventId, cancellationToken))
        {
            pendingEvent = null;
        }

        ClearClaim(child);
        InjectTransitions.Settle(item);
        AddClaimEvent(item, pendingEvent, time);
        return await TrySaveAsync(item, action, attributedHuman, time, cancellationToken) ? item : null;
    }

    /// <summary>
    /// A post the funnel created for this item that no child has recorded yet — the trace a crash between ingest and
    /// record leaves behind. At most one can exist, because the item's version serializes claims.
    /// </summary>
    private async Task<Post?> FindUnrecordedPostAsync(Guid itemId, Guid exerciseId, CancellationToken cancellationToken)
    {
        var injectId = itemId.ToString();
        var recorded = await _dbContext.InjectItemPosts
            .AsNoTracking()
            .Where(post => post.InjectItemId == itemId && post.ExerciseId == exerciseId && post.FiredPostId != null)
            .Select(post => post.FiredPostId!.Value)
            .ToListAsync(cancellationToken);

        return await _dbContext.Posts
            .AsNoTracking()
            .Where(post => post.ExerciseId == exerciseId && post.InjectId == injectId && !recorded.Contains(post.Id))
            .OrderBy(post => post.CreatedWallClock)
            .FirstOrDefaultAsync(cancellationToken);
    }

    /// <summary>
    /// Bumps the exercise's queue-membership token (creating it on first use) in the current unit of work — see
    /// <see cref="InjectQueueState"/> for why it is a token row and not a serializable transaction.
    /// </summary>
    private async Task BumpQueueAsync(Guid exerciseId, CancellationToken cancellationToken) =>
        BumpQueue(exerciseId, await ReadQueueTokenAsync(exerciseId, cancellationToken));

    /// <summary>
    /// Reads (and tracks) the exercise's queue-membership token, or <c>null</c> before the first create. A caller that
    /// must read the token BEFORE the membership but only bumps it later (the MSEL import, DF-22) reads it here and
    /// passes it to <see cref="BumpQueue"/>.
    /// </summary>
    private Task<InjectQueueState?> ReadQueueTokenAsync(Guid exerciseId, CancellationToken cancellationToken) =>
        _dbContext.InjectQueueStates.FirstOrDefaultAsync(row => row.ExerciseId == exerciseId, cancellationToken);

    /// <summary>Bumps a token read by <see cref="ReadQueueTokenAsync"/>, creating it when there was none.</summary>
    private void BumpQueue(Guid exerciseId, InjectQueueState? state)
    {
        if (state is null)
        {
            _dbContext.InjectQueueStates.Add(new InjectQueueState { ExerciseId = exerciseId, Version = 1 });
            return;
        }

        state.Version++;
    }

    /// <summary>
    /// Writes a new queue order: the live items get <see cref="InjectItem.Order"/> 1..n in list order. Shared by
    /// <see cref="ReorderAsync"/> and the MSEL import's planned-minute placement (DF-22). Order is presentation, not item
    /// state, so no item's <see cref="InjectItem.Version"/> changes (an open editor's version stays valid); the caller
    /// bumps the queue token in the same save. Only rows whose number actually changes are written.
    /// </summary>
    private static void WriteQueueOrder(IReadOnlyList<InjectItem> itemsInNewOrder)
    {
        for (var index = 0; index < itemsInNewOrder.Count; index++)
        {
            itemsInNewOrder[index].Order = index + 1;
        }
    }

    /// <summary>The action event a controller's claim still owes, or <c>null</c> for a runner claim.</summary>
    private static ClaimEvent? PendingClaimEvent(InjectItemPost child) =>
        child is { ClaimEventId: { } eventId, ClaimAction: { } action, ClaimActorId: { } actor }
            ? new ClaimEvent(eventId, action, actor)
            : null;

    /// <summary>Adds the claim's action event (if any) to the unit of work, reflecting the item's settled state.</summary>
    private void AddClaimEvent(InjectItem item, ClaimEvent? pending, InjectEventTime time)
    {
        if (pending is not null)
        {
            _dbContext.TelemetryEvents.Add(InjectTelemetry.ForItem(item, pending.Action, pending.ActorId, time, pending.EventId));
        }
    }

    private static void ClearClaim(InjectItemPost child)
    {
        child.ClaimedAt = null;
        child.ClaimEventId = null;
        child.ClaimAction = null;
        child.ClaimActorId = null;
    }

    /// <summary>
    /// Bumps the version, stamps the change, attaches the action's event (when there is one) and saves. Returns
    /// <c>false</c> — with the change tracker cleared — when a concurrent writer won: a stale version, or SQL Server
    /// choosing this save as a deadlock victim (<see cref="InjectLockConflicts"/>), which rolled it back just the same.
    /// </summary>
    private async Task<bool> TrySaveAsync(
        InjectItem item,
        string? action,
        Guid actingHumanId,
        InjectEventTime time,
        CancellationToken cancellationToken)
    {
        item.Version++;
        item.UpdatedAt = time.WallClock;
        if (action is not null)
        {
            _dbContext.TelemetryEvents.Add(InjectTelemetry.ForItem(item, action, actingHumanId, time));
        }

        try
        {
            await _dbContext.SaveChangesAsync(cancellationToken);
            return true;
        }
        catch (DbUpdateConcurrencyException)
        {
            _dbContext.ChangeTracker.Clear();
            return false;
        }
        catch (DbUpdateException ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            _dbContext.ChangeTracker.Clear();
            LogLockConflict(ex, action ?? "save", item.Id);
            return false;
        }
    }

    // ---- action plumbing -----------------------------------------------------------------------------

    /// <summary>
    /// Loads, applies one pure transition, and saves with its event — or returns the 409/404. A lost race (a stale
    /// version at the save, or a deadlock victim anywhere before the save committed) reloads and re-applies ONCE; a
    /// second loss is the 409 with the item as it is now.
    /// </summary>
    private async Task<InjectResult<InjectItemDto>> TransitionAsync(
        Guid itemId,
        string action,
        Func<InjectItem, Caller, string?> apply,
        CancellationToken cancellationToken)
    {
        var caller = await ResolveCallerAsync(cancellationToken);
        if (caller is null)
        {
            return InjectResult.ScopeUnresolved<InjectItemDto>();
        }

        // Lost a race — usually to a runner tick publishing the burst's next post. The second pass re-applies against
        // fresh state, so Hold can stop a pile-on even while it is publishing (a lost save already cleared the tracker).
        for (var attempt = 1; attempt <= 2; attempt++)
        {
            InjectItem? saved = null;
            ExerciseFacts? savedFacts = null;
            try
            {
                var item = await LoadItemAsync(itemId, caller.ExerciseId, cancellationToken);
                if (item is null)
                {
                    return attempt == 1
                        ? InjectResult.NotFound<InjectItemDto>()
                        : InjectResult.Conflict<InjectItemDto>(DeletedMessage, null);
                }

                var facts = await ReadExerciseFactsAsync(caller.ExerciseId, cancellationToken);
                if (apply(item, caller) is { } refusal)
                {
                    return InjectResult.Conflict<InjectItemDto>(refusal, await ProjectAsync(item, facts, cancellationToken));
                }

                if (await TrySaveAsync(item, action, caller.StaffUserId, TimeFor(caller.ExerciseId, facts), cancellationToken))
                {
                    saved = item;
                    savedFacts = facts;
                }
            }
            catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
            {
                // Chosen as a deadlock victim before anything committed: the same lost race as a stale version.
                _dbContext.ChangeTracker.Clear();
                LogLockConflict(ex, action, itemId);
            }

            if (saved is not null)
            {
                // Outside the retry: a committed transition is never re-applied.
                WakeRunnerIfFiring(saved);
                return InjectResult.Ok(await ProjectAsync(saved, savedFacts!, cancellationToken));
            }
        }

        return await CurrentItemConflictAsync(itemId, caller.ExerciseId, action, cancellationToken);
    }

    /// <summary>
    /// The lost-race <c>409</c> when the caller holds no exercise facts — after a lock conflict, or a transition that
    /// lost twice. Reads the item as it is now; if even that read is a deadlock victim, the <c>409</c> carries the
    /// stale-version message without an item (the console refreshes) — still never a <c>500</c>.
    /// </summary>
    private async Task<InjectResult<InjectItemDto>> CurrentItemConflictAsync(
        Guid itemId,
        Guid exerciseId,
        string action,
        CancellationToken cancellationToken)
    {
        _dbContext.ChangeTracker.Clear();
        try
        {
            var facts = await ReadExerciseFactsAsync(exerciseId, cancellationToken);
            return await ConflictWithCurrentAsync(itemId, exerciseId, facts, action, cancellationToken);
        }
        catch (Exception ex) when (InjectLockConflicts.IsLockConflict(ex))
        {
            _dbContext.ChangeTracker.Clear();
            LogLockConflict(ex, action, itemId);
            return InjectResult.Conflict<InjectItemDto>(StaleVersionMessage, null);
        }
    }

    /// <summary>Wakes the runner when a controller action leaves the item firing (L6: no 1 s polling while idle).</summary>
    private void WakeRunnerIfFiring(InjectItem item)
    {
        if (item.Status == InjectStatuses.Firing)
        {
            _runnerSignal.Wake();
        }
    }

    /// <summary>Saves a mutated item with its one action event; a lost race is a 409 carrying the current item.</summary>
    private async Task<InjectResult<InjectItemDto>> SaveActionAsync(
        InjectItem item,
        string action,
        Caller caller,
        ExerciseFacts facts,
        InjectEventTime time,
        CancellationToken cancellationToken)
    {
        if (!await TrySaveAsync(item, action, caller.StaffUserId, time, cancellationToken))
        {
            return await ConflictWithCurrentAsync(item.Id, caller.ExerciseId, facts, action, cancellationToken);
        }

        WakeRunnerIfFiring(item);
        return InjectResult.Ok(await ProjectAsync(item, facts, cancellationToken));
    }

    /// <summary>
    /// The 409 for a lost race: the item as it is now, with the most specific readable reason. "Already firing/fired"
    /// is only ever the answer to a FIRE or RETRY; every other action that lost a race gets the stale-version message.
    /// </summary>
    private async Task<InjectResult<InjectItemDto>> ConflictWithCurrentAsync(
        Guid itemId,
        Guid exerciseId,
        ExerciseFacts facts,
        string action,
        CancellationToken cancellationToken)
    {
        _dbContext.ChangeTracker.Clear();
        var current = await LoadItemAsync(itemId, exerciseId, cancellationToken);
        if (current is null)
        {
            return InjectResult.Conflict<InjectItemDto>(DeletedMessage, null);
        }

        var message = action is InjectActions.Fire or InjectActions.Retry
            && current.Status is InjectStatuses.Firing or InjectStatuses.Fired
            ? InjectTransitions.WhyNotFireable(current)!
            : StaleVersionMessage;
        return InjectResult.Conflict<InjectItemDto>(message, await ProjectAsync(current, facts, cancellationToken));
    }

    /// <summary>
    /// For a single post whose reply parent is another scripted post: the refusal when that parent has not been
    /// published yet ("Fire the parent first", or, when the parent was marked fired (DF-36), "edit this item to reply
    /// to the real post"), else <c>null</c>.
    /// </summary>
    private static string? ParentRefusal(InjectItem item, InjectReplyParents parents)
    {
        var children = InjectTransitions.LiveChildren(item);
        if (children.Count == 0 || children[0].ReplyToInjectPostId is not { } target)
        {
            return null;
        }

        return parents.PostIds.TryGetValue(target, out var published) && published is not null
            ? null
            : InjectBurstPlanner.UnpublishedParentMessage(target, parents.MarkedFired);
    }

    // ---- reads and projections -----------------------------------------------------------------------

    /// <summary>The live items of the exercise, in queue order (the explicit scope predicate is defense in depth).</summary>
    private IQueryable<InjectItem> LiveItems(Guid exerciseId) =>
        _dbContext.InjectItems
            .Where(item => item.ExerciseId == exerciseId && item.DeletedAt == null)
            .OrderBy(item => item.Order)
            .ThenBy(item => item.CreatedAt)
            .ThenBy(item => item.Id);

    /// <summary>Loads one live item, tracked, with all its children. Another exercise's id reads as missing.</summary>
    /// <remarks>
    /// <b>Two single-table reads, deliberately — never one join (the deadlock source).</b> Every save of an item writes
    /// its <c>InjectItemPosts</c> rows BEFORE its <c>InjectItems</c> row (EF Core's batch order, as the captured
    /// deadlock graph shows), all in one transaction. A joined <c>Include</c> read ran the other way: under READ COMMITTED it held its
    /// shared lock on the <c>InjectItems</c> row while it waited for the child rows. Two concurrent fires therefore
    /// deadlocked — the reader holding the item and waiting for a child; the claiming writer holding that child (X) and
    /// waiting to update the item — and SQL Server killed the reader (error 1205, CI run 37922671324). Reading the item,
    /// then its children in a separate statement, never holds a lock on one table while waiting for the other, so that
    /// cycle cannot form. <see cref="InjectLockConflicts"/> remains the safety net for any other contention.
    /// </remarks>
    private async Task<InjectItem?> LoadItemAsync(Guid itemId, Guid exerciseId, CancellationToken cancellationToken)
    {
        var item = await _dbContext.InjectItems
            .Where(row => row.Id == itemId && row.ExerciseId == exerciseId && row.DeletedAt == null)
            .FirstOrDefaultAsync(cancellationToken);
        if (item is null)
        {
            return null;
        }

        // Tracked, so EF's relationship fix-up attaches every child (deleted ones too, as the Include did) to item.Posts.
        await _dbContext.InjectItemPosts
            .Where(post => post.InjectItemId == itemId && post.ExerciseId == exerciseId)
            .OrderBy(post => post.Id)
            .LoadAsync(cancellationToken);

        return item;
    }

    private async Task<InjectQueueDto> BuildQueueAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        var items = await LiveItems(exerciseId)
            .AsNoTracking()
            .ToListAsync(cancellationToken);

        // The children in their own single-table statement, never a joined Include — the lock-order reason is on
        // LoadItemAsync (a console polling this read while a burst fires is exactly the reader that deadlocked).
        var itemIds = items.Select(item => item.Id).ToList();
        var children = (await _dbContext.InjectItemPosts
                .AsNoTracking()
                .Where(post => post.ExerciseId == exerciseId && itemIds.Contains(post.InjectItemId))
                .OrderBy(post => post.Id)
                .ToListAsync(cancellationToken))
            .ToLookup(post => post.InjectItemId);
        foreach (var item in items)
        {
            item.Posts = children[item.Id].ToList();
        }

        var facts = await ReadExerciseFactsAsync(exerciseId, cancellationToken);
        var names = await ReadAssigneeNamesAsync(exerciseId, facts, cancellationToken);

        var dtos = items.Select((item, index) => InjectItemDto.From(item, index + 1, names)).ToList();
        return InjectQueueDto.From(dtos, _pauseTiers.GetTier(exerciseId));
    }

    private async Task<InjectItemDto> ProjectAsync(InjectItem item, ExerciseFacts facts, CancellationToken cancellationToken)
    {
        var orderedIds = await LiveItems(item.ExerciseId)
            .AsNoTracking()
            .Select(candidate => candidate.Id)
            .ToListAsync(cancellationToken);
        var position = orderedIds.IndexOf(item.Id);

        var names = await ReadAssigneeNamesAsync(item.ExerciseId, facts, cancellationToken);
        return InjectItemDto.From(item, position >= 0 ? position + 1 : orderedIds.Count + 1, names);
    }

    private async Task<IReadOnlyDictionary<Guid, string>> ReadAssigneeNamesAsync(
        Guid exerciseId,
        ExerciseFacts facts,
        CancellationToken cancellationToken)
    {
        var roster = await ReadRosterAsync(exerciseId, facts.OrganizationId, cancellationToken);
        return roster.ToDictionary(entry => entry.StaffUserId, entry => entry.DisplayName);
    }

    /// <summary>
    /// The staff enrolled in the exercise. <see cref="Enrollment"/> is <c>IExerciseScoped</c> (identity-auth-roles/16),
    /// so the central exercise filter already confines this read to the resolved exercise; the explicit exercise
    /// predicate is belt-and-braces. The staff rows (unscoped: a staff human spans exercises) are bounded by the
    /// exercise's own customer tenant — the same <c>InOrganization</c> bound <c>OrgStaffDirectoryService</c> uses (COR-010).
    /// </summary>
    private async Task<List<RosterEntry>> ReadRosterAsync(
        Guid exerciseId,
        Guid? organizationId,
        CancellationToken cancellationToken)
    {
        var rows = await (
            from assignment in _dbContext.Enrollments.Active().AsNoTracking().Where(EnrollmentRoles.IsStaffEnrollment)
            where assignment.ExerciseId == exerciseId
            join staffUser in _dbContext.StaffUsers.AsNoTracking().InOrganization(organizationId)
                on assignment.PersonId equals (Guid?)staffUser.Id
            orderby staffUser.DisplayName
            select new RosterEntry(staffUser.Id, staffUser.DisplayName, assignment.Role)).ToListAsync(cancellationToken);

        return rows;
    }

    /// <summary>Resolves every id a draft names, inside the scope, then runs the pure reference checks.</summary>
    private async Task<string?> CheckReferencesAsync(
        InjectItemDraft draft,
        Guid exerciseId,
        ExerciseFacts facts,
        InjectItem? editedItem,
        CancellationToken cancellationToken)
    {
        var personaIds = draft.Posts.Select(post => post.PersonaId).Distinct().ToList();

        // The central filter already confines this read to the resolved scope; the explicit predicate keeps the
        // isolation visible at the call site (the PostAttributionResolver idiom). Another exercise's persona is
        // therefore indistinguishable from one that does not exist.
        var personasInScope = await _dbContext.Personas
            .AsNoTracking()
            .Where(persona => personaIds.Contains(persona.Id) && persona.ExerciseId == exerciseId)
            .Select(persona => persona.Id)
            .ToListAsync(cancellationToken);

        List<RosterEntry> roster = draft.AssigneeId is null
            ? []
            : await ReadRosterAsync(exerciseId, facts.OrganizationId, cancellationToken);

        var targets = draft.Posts
            .Select(post => post.ReplyToInjectPostId)
            .OfType<Guid>()
            .Distinct()
            .ToList();
        var replyTargets = targets.Count == 0
            ? new Dictionary<Guid, Guid>()
            : await (
                from post in _dbContext.InjectItemPosts.AsNoTracking()
                join item in _dbContext.InjectItems.AsNoTracking() on post.InjectItemId equals item.Id
                where targets.Contains(post.Id)
                    && post.ExerciseId == exerciseId
                    && post.DeletedAt == null
                    && item.DeletedAt == null
                select new { post.Id, post.InjectItemId }).ToDictionaryAsync(
                    row => row.Id, row => row.InjectItemId, cancellationToken);

        // Library media, resolved in scope (the explicit predicate restates the central filter, as the funnel does):
        // another exercise's asset is invisible here, exactly like an unknown id. Kinds feed the 4-images-or-1-video rule.
        var assetIds = draft.Posts.SelectMany(post => post.Media).Select(media => media.AssetId).Distinct().ToList();
        var mediaKinds = assetIds.Count == 0
            ? new Dictionary<Guid, string>()
            : await _dbContext.MediaAssets
                .AsNoTracking()
                .Where(asset => assetIds.Contains(asset.Id) && asset.ExerciseId == exerciseId)
                .ToDictionaryAsync(asset => asset.Id, asset => asset.Kind, cancellationToken);

        // Existing-post reply targets, resolved the way B2's ReplyParentResolver resolves them at fire: live (not taken
        // down) posts of THIS exercise. Unknown, cross-exercise and taken-down ids are all simply absent (COR-001).
        var parentPostIds = draft.Posts.Select(post => post.ReplyToPostId).OfType<Guid>().Distinct().ToList();
        var postsInScope = parentPostIds.Count == 0
            ? []
            : await _dbContext.Posts
                .AsNoTracking()
                .Where(post => parentPostIds.Contains(post.Id) && post.ExerciseId == exerciseId && post.DeletedAt == null)
                .Select(post => post.Id)
                .ToListAsync(cancellationToken);

        var editedChildren = editedItem is null ? [] : InjectTransitions.LiveChildren(editedItem);
        var referenceFacts = new InjectReferenceFacts(
            personasInScope.ToHashSet(),
            roster.Select(entry => entry.StaffUserId).ToHashSet(),
            replyTargets,
            editedItem?.Id,
            editedChildren.Select(post => post.Id).ToHashSet(),
            mediaKinds,
            postsInScope.ToHashSet(),
            editedChildren.Where(post => post.Status == InjectPostStatuses.Fired).Select(post => post.Id).ToHashSet());

        return InjectItemValidator.CheckReferences(draft, referenceFacts)
            ?? await CheckParticipantAccountsAsync(draft, exerciseId, editedChildren, cancellationToken);
    }

    /// <summary>
    /// #1102: scripting a post as a participant's own account needs the author's confirmation, once: a child that already
    /// had this persona keeps it, so an unrelated edit does not ask again. The spreadsheet import does not come through here.
    /// </summary>
    private async Task<string?> CheckParticipantAccountsAsync(
        InjectItemDraft draft,
        Guid exerciseId,
        IEnumerable<InjectItemPost> editedChildren,
        CancellationToken cancellationToken)
    {
        var already = editedChildren.ToDictionary(post => post.Id, post => post.PersonaId);
        for (var index = 0; index < draft.Posts.Count; index++)
        {
            var post = draft.Posts[index];
            var kept = post.Id is { } id && already.TryGetValue(id, out var persona) && persona == post.PersonaId;
            if (!kept
                && !post.ConfirmedParticipantAccount
                && await PersonaAdminQueries.IsParticipantBoundAsync(_dbContext, exerciseId, post.PersonaId, cancellationToken))
            {
                return $"Post {index + 1}: {PostAttributionResolver.ConfirmParticipantAccountMessage}";
            }
        }

        return null;
    }

    /// <summary>
    /// For each pending child's scripted reply target in ANOTHER item: its published post id, or <c>null</c> when it
    /// has not fired, plus which unpublished targets belong to an item that was marked fired (DF-36). Read in scope, so
    /// a target in another exercise is simply absent (unpublished).
    /// </summary>
    private async Task<InjectReplyParents> ReadExternalParentsAsync(
        InjectItem item,
        CancellationToken cancellationToken)
    {
        var siblings = item.Posts.Select(post => post.Id).ToHashSet();
        var targets = InjectTransitions.LiveChildren(item)
            .Where(post => post.Status is InjectPostStatuses.Pending or InjectPostStatuses.Failed)
            .Select(post => post.ReplyToInjectPostId)
            .OfType<Guid>()
            .Where(target => !siblings.Contains(target))
            .Distinct()
            .ToList();

        if (targets.Count == 0)
        {
            return new InjectReplyParents(new Dictionary<Guid, Guid?>(), new HashSet<Guid>());
        }

        var rows = await _dbContext.InjectItemPosts
            .AsNoTracking()
            .Where(post => targets.Contains(post.Id) && post.ExerciseId == item.ExerciseId)
            .Select(post => new { post.Id, post.FiredPostId, post.InjectItemId })
            .ToListAsync(cancellationToken);

        // DF-36: an unpublished parent whose ITEM is fired was marked fired, so it will never be published. Its own
        // single-table read, never a join (the lock-order reason is on LoadItemAsync).
        var unpublishedItemIds = rows
            .Where(row => row.FiredPostId is null)
            .Select(row => row.InjectItemId)
            .Distinct()
            .ToList();
        var firedItemIds = unpublishedItemIds.Count == 0
            ? new HashSet<Guid>()
            : (await _dbContext.InjectItems
                .AsNoTracking()
                .Where(parent => unpublishedItemIds.Contains(parent.Id)
                    && parent.ExerciseId == item.ExerciseId
                    && parent.Status == InjectStatuses.Fired)
                .Select(parent => parent.Id)
                .ToListAsync(cancellationToken))
                .ToHashSet();

        return new InjectReplyParents(
            rows.ToDictionary(row => row.Id, row => row.FiredPostId),
            rows.Where(row => row.FiredPostId is null && firedItemIds.Contains(row.InjectItemId))
                .Select(row => row.Id)
                .ToHashSet());
    }

    /// <summary>
    /// The exercise row facts this slice needs: the tenant (to bound the staff roster), the time zone (XC-008) and
    /// the persisted scenario fallback (COR-053). ONE read site for the whole slice.
    /// </summary>
    private async Task<ExerciseFacts> ReadExerciseFactsAsync(Guid exerciseId, CancellationToken cancellationToken)
    {
        // org-scope-exempt(ResolvedScope): exerciseId is the server-resolved scope (IExerciseContext, set by the
        // request pipeline or by the runner from its own scoped sweep) and never a request field, so this read of
        // the exercise's own row cannot cross an exercise or a customer tenant.
        var row = await _dbContext.Exercises
            .AsNoTracking()
            .Where(exercise => exercise.Id == exerciseId)
            .Select(exercise => new { exercise.OrganizationId, exercise.TimeZone, exercise.CurrentScenarioTime, exercise.Status })
            .FirstOrDefaultAsync(cancellationToken);

        var timeZone = string.IsNullOrWhiteSpace(row?.TimeZone) ? FallbackTimeZone : row.TimeZone;
        return new ExerciseFacts(
            row?.OrganizationId, timeZone, row?.CurrentScenarioTime, ExerciseLifecycleStates.HasEnded(row?.Status));
    }

    /// <summary>
    /// The one clock read for an operation: server wall clock, plus scenario time from the native exercise clock,
    /// falling back to the persisted scenario instant and finally the wall clock (the FollowService pattern, COR-053).
    /// </summary>
    private InjectEventTime TimeFor(Guid exerciseId, ExerciseFacts facts)
    {
        var now = _timeProvider.GetUtcNow();
        var scenario = _exerciseClock.CurrentScenarioTime(exerciseId) ?? facts.StoredScenarioTime ?? now;
        return new InjectEventTime(now, scenario, facts.TimeZone);
    }

    private bool IsFrozen(Guid exerciseId) => _pauseTiers.GetTier(exerciseId) == PauseTier.Freeze;

    /// <summary>The resolved scope + the server-side staff user, or <c>null</c> (fail closed → 401).</summary>
    private async Task<Caller?> ResolveCallerAsync(CancellationToken cancellationToken)
    {
        var scope = _exerciseContext.CurrentExerciseId;
        if (scope is null || scope.Value == Guid.Empty)
        {
            return null;
        }

        var staff = await _staffSession.GetCurrentStaffSessionAsync(cancellationToken);
        return staff is null ? null : new Caller(scope.Value, staff.StaffUserId);
    }

    private static void ApplyItemFields(InjectItem item, InjectItemDraft draft)
    {
        item.Kind = draft.Kind;
        item.Title = draft.Title;
        item.Notes = draft.Notes;
        item.PlannedMinute = draft.PlannedMinute;
        item.AssigneeId = draft.AssigneeId;
        item.BurstWindowSeconds = draft.Kind == InjectKinds.Burst ? draft.BurstWindowSeconds : null;
        item.IsReserve = draft.IsReserve ?? item.IsReserve;
    }

    /// <summary>
    /// Writes the draft's posts onto the item. A post echoing an existing child's <c>id</c> keeps that child (its
    /// identity, status and published post); a post without one becomes a new child; an existing child not echoed is
    /// soft-deleted (XC-010). Sequence is array position. <c>replyTo.sequence</c> is normalised to the sibling's id
    /// here, so the stored (and returned) form is always <c>injectPostId</c>. Published children are left untouched —
    /// <see cref="InjectTransitions.WhyEditWouldRewriteHistory"/> has already proven the draft does not change them.
    /// </summary>
    /// <remarks>
    /// <para>
    /// A new child on an ALREADY-TRACKED item is added to the context explicitly: discovered only through the
    /// navigation, a child whose Guid key is preset would be taken for an existing row and UPDATEd (0 rows → a
    /// spurious concurrency conflict). On create the item is not tracked yet, and adding it adds the whole graph.
    /// </para>
    /// <para>
    /// Before the first fire, offsets are laid out by Fire itself. On a burst that has ALREADY fired, every accepted
    /// edit re-paces the unpublished posts across what is left of the window — see <see cref="RepaceUnpublished"/>.
    /// </para>
    /// </remarks>
    private void ApplyChildren(InjectItem item, InjectItemDraft draft, DateTimeOffset now)
    {
        var tracked = _dbContext.Entry(item).State != EntityState.Detached;
        var live = InjectTransitions.LiveChildren(item).ToDictionary(post => post.Id);
        var started = InjectTransitions.HasStarted(item);

        // Pass 1: resolve every position to its child (kept or new), so a {sequence} reply can name a new sibling.
        var children = new InjectItemPost[draft.Posts.Count];
        for (var index = 0; index < draft.Posts.Count; index++)
        {
            if (draft.Posts[index].Id is { } keptId)
            {
                children[index] = live[keptId];
                continue;
            }

            var child = new InjectItemPost
            {
                Id = Guid.NewGuid(),
                ExerciseId = item.ExerciseId,
                InjectItemId = item.Id,
                Text = draft.Posts[index].Text,
                Status = InjectPostStatuses.Pending,
            };

            item.Posts.Add(child);
            if (tracked)
            {
                _dbContext.InjectItemPosts.Add(child);
            }

            children[index] = child;
        }

        // Pass 2: content and order.
        for (var index = 0; index < draft.Posts.Count; index++)
        {
            var source = draft.Posts[index];
            var child = children[index];
            child.Sequence = index + 1;
            if (child.Status == InjectPostStatuses.Fired)
            {
                continue;
            }

            child.PersonaId = source.PersonaId;
            child.Text = source.Text;
            child.Media = source.Media.Select(media => new InjectMediaRef { MediaId = media.AssetId.ToString(), Alt = media.Alt }).ToList();
            child.ReplyToInjectPostId = source.ReplyToInjectPostId
                ?? (source.ReplyToSequence is { } sequence ? children[sequence - 1].Id : null);
            child.ReplyToPostId = source.ReplyToPostId;
            child.BaselineLike = source.BaselineLike;
            child.BaselineRepost = source.BaselineRepost;
            child.BaselineReply = source.BaselineReply;
        }

        foreach (var removed in live.Values.Where(post => !children.Contains(post)))
        {
            removed.DeletedAt = now;
        }

        if (started && item.Kind == InjectKinds.Burst)
        {
            RepaceUnpublished(item, children, now);
        }
    }

    /// <summary>
    /// Re-paces a started burst's UNPUBLISHED posts (pending or failed, in their new order) after an accepted edit, so
    /// the schedule stays truthful to the edited window: the first is due from the later of now and 3 s after the last
    /// published post, and the rest are spread (jittered, increasing, at least 3 s apart) across what remains of the
    /// window — or at the minimum 3 s spacing when too little remains. Published posts never move.
    /// </summary>
    /// <remarks>
    /// The accumulated lateness shift is folded in here (reset to zero, offsets absolute from release): only unpublished
    /// posts are ever scheduled again, and they are all re-laid now.
    /// </remarks>
    private void RepaceUnpublished(InjectItem item, IReadOnlyList<InjectItemPost> children, DateTimeOffset now)
    {
        var unpublished = children
            .Where(post => post.Status is InjectPostStatuses.Pending or InjectPostStatuses.Failed)
            .ToList();
        if (unpublished.Count == 0 || item.ReleasedAt is not { } released)
        {
            return;
        }

        var anchor = now;
        if (item.LastPublishedAt is { } last && last.AddSeconds(InjectBurstPacing.MinGapSeconds) > anchor)
        {
            anchor = last.AddSeconds(InjectBurstPacing.MinGapSeconds);
        }

        var start = Math.Max(0, (int)Math.Floor((anchor - released).TotalSeconds));
        var window = item.BurstWindowSeconds ?? InjectItemValidator.DefaultBurstWindowSeconds;
        var span = Math.Max(window - start, InjectBurstPacing.MinimumWindowSeconds(unpublished.Count));
        var offsets = InjectBurstPacing.ComputeOffsets(unpublished.Count, span, _jitter);

        for (var index = 0; index < unpublished.Count; index++)
        {
            unpublished[index].DueOffsetSeconds = start + offsets[index];
        }

        item.ShiftSeconds = 0;
    }

    private static string? Truncate(string? message) =>
        message is { Length: > MaxErrorLength } ? message[..MaxErrorLength] : message;

    [LoggerMessage(
        EventId = 1,
        Level = LogLevel.Error,
        Message = "Publishing scripted post {ChildId} of inject item {ItemId} threw; the outcome was recorded from the posts table.")]
    private partial void LogPublishFailed(Exception exception, Guid itemId, Guid childId);

    [LoggerMessage(
        EventId = 2,
        Level = LogLevel.Warning,
        Message = "Could not record the outcome of scripted post {ChildId} of inject item {ItemId} after repeated conflicts; its claim will be reconciled when the lease expires.")]
    private partial void LogRecordAbandoned(Guid itemId, Guid childId);

    [LoggerMessage(
        EventId = 3,
        Level = LogLevel.Warning,
        Message = "Reconciled an abandoned claim on scripted post {ChildId} of inject item {ItemId}: post {PostId} had already been published.")]
    private partial void LogClaimReconciled(Guid itemId, Guid childId, Guid postId);

    [LoggerMessage(
        EventId = 4,
        Level = LogLevel.Information,
        Message = "SQL Server chose the {Action} of inject item {ItemId} as a lock-conflict victim; it rolled back and is handled as a lost race.")]
    private partial void LogLockConflict(Exception exception, string action, Guid itemId);

    [LoggerMessage(
        EventId = 5,
        Level = LogLevel.Information,
        Message = "The runner step for inject item {ItemId} was a lock-conflict victim; it rolled back and the item is retried on the next tick.")]
    private partial void LogRunnerStepSkipped(Exception exception, Guid itemId);

    /// <summary>The resolved scope and the server-side staff user behind a request.</summary>
    private sealed record Caller(Guid ExerciseId, Guid StaffUserId);

    /// <summary>The exercise-row facts the slice reads once per operation.</summary>
    private sealed record ExerciseFacts(Guid? OrganizationId, string TimeZone, DateTimeOffset? StoredScenarioTime, bool HasEnded);

    /// <summary>One staff user on the exercise roster.</summary>
    private sealed record RosterEntry(Guid StaffUserId, string DisplayName, string Role);

    /// <summary>The action event a controller's claim owes: its pre-assigned id, the action, and who took it.</summary>
    private sealed record ClaimEvent(string EventId, string Action, Guid ActorId);

    /// <summary>A claimed child's recorded outcome: the post the funnel created, or the funnel's refusal.</summary>
    private sealed class ChildOutcome
    {
        private readonly Post? _post;
        private readonly Guid _attributedHuman;
        private readonly string? _error;

        private ChildOutcome(Post? post, Guid attributedHuman, string? error)
        {
            _post = post;
            _attributedHuman = attributedHuman;
            _error = error;
        }

        public static ChildOutcome Published(Post post, Guid attributedHuman) => new(post, attributedHuman, null);

        public static ChildOutcome Refused(string error) => new(null, Guid.Empty, error);

        public bool IsPublished => _post is not null;

        public void ApplyTo(InjectItemPost child)
        {
            if (_post is { } post)
            {
                child.Status = InjectPostStatuses.Fired;
                child.FiredPostId = post.Id;
                child.FiredScenarioTime = post.CreatedScenarioTime;
                child.FiredWallClock = post.CreatedWallClock;
                child.FiredByHumanId = _attributedHuman;
                child.Error = null;
            }
            else
            {
                child.Status = InjectPostStatuses.Failed;
                child.Error = Truncate(_error);
            }
        }
    }
}
