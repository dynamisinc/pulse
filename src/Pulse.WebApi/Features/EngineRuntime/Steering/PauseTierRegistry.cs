namespace Pulse.WebApi.Features.EngineRuntime.Steering;

using System.Collections.Concurrent;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Extensions.Logging;
using Pulse.WebApi.Features.EngineRuntime.Clock;
using Pulse.WebApi.Features.EngineRuntime.Persistence;

/// <summary>The tiered-pause state (CTL-023, D5-014/1.3) — exactly one tier is active per exercise.</summary>
public enum PauseTier
{
    /// <summary>RUNNING — the unpaused baseline; world, engine and injects all live.</summary>
    Running = 0,

    /// <summary>INJECTS PAUSED — queued inject firing halts; world + engine keep running.</summary>
    Injects = 1,

    /// <summary>ENGINE PAUSED — new engine content halts; injects + world continue.</summary>
    Engine = 2,

    /// <summary>WORLD FROZEN — everything halts AND the scenario clock stops (COR-050/052).</summary>
    Freeze = 3,
}

/// <summary>
/// A completed pause-tier transition for exercise <see cref="ExerciseId"/>. Handed to
/// <see cref="IPauseOverlayPublisher"/> on every ACTUAL transition (a no-change set produces none).
/// </summary>
/// <param name="ExerciseId">The server-resolved exercise the transition applies to (COR-001) — never client-supplied.</param>
/// <param name="From">The tier the exercise was in.</param>
/// <param name="To">The tier the exercise is now in.</param>
/// <param name="ActingHumanId">
/// The individual controller behind the shared console account (COR-018).
/// <para><b>STAFF-ONLY — MUST NEVER appear in a participant-visible payload (XC-002).</b> This record crosses a
/// seam whose implementation pushes to PARTICIPANTS (story 08's overlay broadcaster), so this field is here for
/// staff-side attribution ONLY. A participant overlay says "the exercise is paused" and nothing about who paused
/// it: projecting this into an overlay DTO would leak a controller's identity into the fiction and break the
/// two-worlds rule. Any participant-facing projection off this record must structurally omit it (see
/// <c>ParticipantPostDto.FromPost</c> for the established pattern).</para>
/// </param>
/// <param name="OverlayRegister">
/// Which register a Freeze's participant holding page renders in (story 08; D7-004) — one of
/// <see cref="OverlayStateWire.InFiction"/> / <see cref="OverlayStateWire.OutOfFiction"/>, ALWAYS already
/// coerced to one of those two by <see cref="PauseTierRegistry.SetTierAsync"/>.
/// <para>This is the ONE field on this record a participant-visible projection may read, and it is a pure
/// PRESENTATION choice — the controller's console selection, not a scoping or authorization input. It must never
/// influence anything but the overlay copy (contrast <see cref="PauseTierRequest.TimeZone"/>'s own MUST-NOT
/// annotation): it cannot select an exercise, cannot change which participants receive the push (that is
/// <see cref="ExerciseId"/> alone, COR-001), and cannot alter the tier or the scenario clock.</para>
/// </param>
public sealed record PauseTierTransition(
    Guid ExerciseId,
    PauseTier From,
    PauseTier To,
    string ActingHumanId,
    string OverlayRegister);

/// <summary>
/// What a clock that has never been STARTED should be started at, so a Freeze arriving before the reaction loop
/// has ever ticked can still genuinely halt the exercise (CR-001). Resolved by the endpoint from the
/// <see cref="Pulse.WebApi.Data.Entities.Exercise"/> row — server-authoritative, never client input.
/// </summary>
/// <param name="ScenarioStart">The scenario instant the clock reads as scenario minute 0.</param>
/// <param name="TimeZone">The exercise time zone the scenario instant is expressed in (XC-008).</param>
public sealed record PauseClockStart(DateTimeOffset ScenarioStart, TimeZoneInfo TimeZone);

/// <summary>The outcome of a pause-tier change — the endpoint maps it to a status, fail-closed.</summary>
public enum PauseTierOutcome
{
    /// <summary>The tier changed and every side effect (clock, overlay publish) was applied.</summary>
    Applied = 0,

    /// <summary>The requested tier was already active — nothing was touched and nothing published.</summary>
    Unchanged = 1,

    /// <summary>
    /// The tier was NOT recorded because its scenario-clock effect could not be applied. Fail closed: the
    /// console must never be told a Freeze took when the world kept moving (CR-001).
    /// </summary>
    ClockUnavailable = 2,

    /// <summary>
    /// The FREEZE was refused because the exercise is not in a running lifecycle state — pre-start
    /// (<c>build</c>/<c>staged</c>) or past EndEx (<c>completed</c>/<c>archived</c>). Nothing was recorded: no
    /// tier, no clock effect, no overlay publish (Tom's ruling, Gate-1 WR-003).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Why the whole transition is refused rather than just the overlay.</b> Suppressing only the
    /// participant overlay left a half-applied state — tier <c>freeze</c> plus a frozen clock plus no participant
    /// signal — which is worse than either clean outcome, and in <c>staged</c> it also STARTED a scenario clock
    /// COR-032 says must not run. Refusing outright means the world is untouched and the controller is TOLD, which
    /// is the whole point: a Freeze that silently does nothing is the "control asserts a state the server never
    /// applied" defect this feature exists to eliminate.
    /// </para>
    /// <para>
    /// <b>Produced by <c>PauseTierEndpoints</c>, not by this registry</b> — deliberately, because the check needs
    /// the exercise's lifecycle state, which the endpoint already reads from the <c>Exercise</c> row for the clock
    /// start (so the refusal costs no extra query), and because refusing BEFORE
    /// <see cref="PauseTierRegistry.SetTierAsync"/> is what guarantees the clock is never even started. The
    /// endpoint maps it — like every refusal — to a <c>409</c> carrying <c>PauseTierRefusalDto</c>, whose
    /// <c>outcome</c> token is derived from THIS enum member's name. A future caller may equally return it from
    /// the registry: the endpoint's switch has an explicit arm for it, so it cannot fall through to a <c>500</c>
    /// (which would send the console down the AMBIGUOUS re-GET path instead of the direct revert).
    /// </para>
    /// </remarks>
    NotApplicableInLifecycleState = 3,
}

/// <summary>The result of a pause-tier change — the outcome plus the transition when one actually happened.</summary>
/// <param name="Outcome">Whether the tier was applied, unchanged, or refused.</param>
/// <param name="Transition">The completed transition, or <c>null</c> for <see cref="PauseTierOutcome.Unchanged"/> and every refusal.</param>
/// <param name="Reason">
/// A plain, controller-readable explanation of a REFUSAL, or <c>null</c> when the transition was applied or
/// unchanged. Surfaced verbatim on the <c>409</c> body so the console can tell a controller WHY their Freeze did
/// not take — never staff-internal jargon and never a bare status code (NFR-001: the console renders it as text).
/// </param>
/// <param name="Persisted">
/// Whether an APPLIED change was written through to the exercise's runtime-state row (demo-feedback DF-24).
/// <c>false</c> only when that write failed (logged at Error; the tier still stands). Always <c>true</c> for
/// <see cref="PauseTierOutcome.Unchanged"/> and the refusals, which write nothing.
/// </param>
public sealed record PauseTierResult(
    PauseTierOutcome Outcome,
    PauseTierTransition? Transition,
    string? Reason = null,
    bool Persisted = true);

/// <summary>
/// The server-authoritative tiered-pause registry (feature: world-steering, story 07; CTL-023, COR-001,
/// COR-050/052). Holds ONE independently mutable tier per exercise — keyed by <c>exerciseId</c> in a
/// <see cref="ConcurrentDictionary{TKey,TValue}"/> exactly the way <see cref="ExerciseClockService"/> keys its
/// own scenario-time state — and is the single place a tier transition's SIDE EFFECTS happen:
/// <list type="bullet">
///   <item>entering <see cref="PauseTier.Freeze"/> calls the ALREADY-BUILT
///   <see cref="IExerciseClock.Freeze"/>, which is what <c>ReactionLoopHost.TickExerciseAsync</c> already reads
///   (<c>IsFrozen</c>) to skip a tick entirely — so freezing genuinely halts the engine with NO reaction-loop
///   code change;</item>
///   <item>leaving <see cref="PauseTier.Freeze"/> calls <see cref="IExerciseClock.Unfreeze"/>, which resumes at
///   exactly the scenario minute it held (COR-050 — no scenario time is lost);</item>
///   <item><see cref="PauseTier.Engine"/> has no side effect here: its consumers READ <see cref="GetTier"/> —
///   <c>ReactionLoopDriver.RunTickAsync</c> raises no new storyline work (no provider call, no review item) while it
///   holds, and the ambient publish gate (<c>InterimEngineLifecyclePublishGate</c>) holds ambient chatter. Neither
///   stops the clock;</item>
///   <item>every transition invokes <see cref="IPauseOverlayPublisher"/> — a no-op until story 08 replaces the
///   default registration.</item>
/// </list>
///
/// <para><b>A Freeze is never reported unless it actually took (CR-001).</b> A clock that has never been STARTED
/// cannot be frozen, and that is the DEFAULT state of a fresh host: apart from this registry, only
/// <c>ReactionLoopHost.EnsureClockStarted</c> (the first tick of a registered exercise) and going live
/// (<see cref="StartClockOnLiveObserver"/>) start one, UNFROZEN. So a Freeze arriving before the engine is seeded would
/// otherwise no-op forever, and a Freeze arriving before the loop's first tick would be clobbered by a running
/// clock. This registry therefore STARTS the clock itself (from the exercise row, via
/// <see cref="PauseClockStart"/>) and then freezes it — <c>EnsureClockStarted</c>'s own
/// <c>IsRunning || IsFrozen</c> guard means the loop then leaves the frozen clock alone. If the freeze cannot be
/// applied (or cannot be VERIFIED via <see cref="IExerciseClock.IsFrozen"/>), the tier is NOT recorded and
/// <see cref="PauseTierOutcome.ClockUnavailable"/> is returned so the caller fails closed and the console reverts
/// — never a success reported for a world that kept moving. The clock effect is applied BEFORE the tier is
/// recorded, so a throwing clock can never leave a recorded tier behind.</para>
///
/// <para><b>Isolation (COR-001).</b> Isolation is structural: there is no shared tier, so a Freeze on exercise A
/// records A's tier and freezes A's clock and can never touch exercise B's.</para>
///
/// <para><b>Survives a restart (demo-feedback story 18, DF-24/DF-26).</b> The tiers live in memory (a singleton)
/// for the hot reads, and every APPLIED change is written through — tier, clock anchor and overlay snapshot, one
/// row per exercise in <c>ExerciseRuntimeStates</c> — by <see cref="IExerciseRuntimeStatePersister"/>, AFTER the
/// in-memory apply and the overlay publish and OUTSIDE <c>_gate</c>, awaited. A failed write is logged at Error and
/// reported as <see cref="PauseTierResult.Persisted"/> = <c>false</c>; it never rolls the tier back. At startup the
/// rehydrator puts each tier back exactly as persisted through <see cref="Restore"/>, so an App Service restart no
/// longer clears the tiers; only the controller's runtime reset (<see cref="ResetAsync"/>, DF-28) does.</para>
///
/// <para><b>No telemetry here (XC-004).</b> The ONE <c>steering_action</c> event per transition is emitted by the
/// console (<c>usePauseState</c>, story 03) and is deliberately NOT duplicated server-side now that a live POST
/// additionally fires.</para>
/// </summary>
public sealed partial class PauseTierRegistry
{
    private readonly IExerciseClock _clock;
    private readonly IPauseOverlayPublisher _overlayPublisher;
    private readonly IExerciseRuntimeStatePersister _persister;
    private readonly ILogger<PauseTierRegistry> _logger;
    private readonly ConcurrentDictionary<Guid, PauseTier> _tiers = new();

    // Exercises frozen by a pause in Cadence, and the tier each goes back to when Cadence resumes. A freeze that Pulse
    // staff made is never in here, so Cadence cannot lift it.
    private readonly ConcurrentDictionary<Guid, PauseTier> _cadenceHolds = new();

    // Serializes the read-decide-write of a tier transition (plus its clock effect) so two concurrent
    // controllers cannot interleave into a lost/duplicated clock freeze. Per-exercise state stays fully
    // independent (COR-001) — this only makes each transition atomic; last write wins, by design (no locking
    // /CRDT conflict resolution is in scope).
    private readonly Lock _gate = new();

    /// <summary>Creates the registry over the shipped exercise clock and the overlay-publisher seam.</summary>
    /// <param name="clock">The native per-exercise scenario clock a Freeze/Unfreeze drives.</param>
    /// <param name="overlayPublisher">The participant-overlay seam (no-op until story 08).</param>
    /// <param name="logger">Logs the transition and the "clock not started" edge case.</param>
    public PauseTierRegistry(
        IExerciseClock clock,
        IPauseOverlayPublisher overlayPublisher,
        ILogger<PauseTierRegistry> logger)
        : this(clock, overlayPublisher, new NullExerciseRuntimeStatePersister(), logger)
    {
    }

    /// <summary>
    /// Creates the registry with the runtime-state write-through (demo-feedback story 18) — the constructor DI uses.
    /// </summary>
    /// <param name="clock">The native per-exercise scenario clock a Freeze/Unfreeze drives.</param>
    /// <param name="overlayPublisher">The participant-overlay seam.</param>
    /// <param name="persister">Writes the applied state through to the exercise's runtime-state row.</param>
    /// <param name="logger">Logs the transition and the "clock not started" edge case.</param>
    public PauseTierRegistry(
        IExerciseClock clock,
        IPauseOverlayPublisher overlayPublisher,
        IExerciseRuntimeStatePersister persister,
        ILogger<PauseTierRegistry> logger)
    {
        ArgumentNullException.ThrowIfNull(clock);
        ArgumentNullException.ThrowIfNull(overlayPublisher);
        ArgumentNullException.ThrowIfNull(persister);
        ArgumentNullException.ThrowIfNull(logger);

        _clock = clock;
        _overlayPublisher = overlayPublisher;
        _persister = persister;
        _logger = logger;
    }

    /// <summary>
    /// The tier exercise <paramref name="exerciseId"/> is currently in. An exercise that has never been paused
    /// reads <see cref="PauseTier.Running"/> — never another exercise's tier (COR-001).
    /// </summary>
    /// <param name="exerciseId">The exercise whose tier to read.</param>
    /// <returns>The active tier.</returns>
    public PauseTier GetTier(Guid exerciseId) =>
        _tiers.TryGetValue(exerciseId, out var tier) ? tier : PauseTier.Running;

    /// <summary>
    /// The tier exercise <paramref name="exerciseId"/> goes back to when Cadence resumes, or <c>null</c> when a pause in
    /// Cadence is not what froze it.
    /// </summary>
    /// <param name="exerciseId">The exercise to inspect.</param>
    /// <returns>The tier to go back to, or <c>null</c>.</returns>
    public PauseTier? GetCadenceHold(Guid exerciseId) =>
        _cadenceHolds.TryGetValue(exerciseId, out var tier) ? tier : null;

    /// <summary>
    /// Whether exercise <paramref name="exerciseId"/>'s scenario clock is actually frozen — read straight off
    /// the shipped clock, so the console can tell a recorded tier from a genuinely halted engine.
    /// </summary>
    /// <param name="exerciseId">The exercise to inspect.</param>
    /// <returns><c>true</c> when the exercise clock is frozen.</returns>
    public bool IsClockFrozen(Guid exerciseId) => _clock.IsFrozen(exerciseId);

    /// <summary>
    /// Applies the Freeze/Unfreeze clock effect, records <paramref name="tier"/> for exercise
    /// <paramref name="exerciseId"/>, and publishes the transition to <see cref="IPauseOverlayPublisher"/>.
    /// Setting the already-active tier is a no-op (<see cref="PauseTierOutcome.Unchanged"/>): no clock call, no
    /// publish; it only ends a hold that Cadence had. A Freeze whose clock effect cannot be applied and verified records
    /// NOTHING and returns <see cref="PauseTierOutcome.ClockUnavailable"/> — never a success for a world that kept moving (CR-001).
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise (COR-001); must not be <see cref="Guid.Empty"/>.</param>
    /// <param name="tier">The tier to enter.</param>
    /// <param name="actingHumanId">The controller behind the shared account (COR-018).</param>
    /// <param name="clockStart">
    /// Where to START a clock that has never been started, so a Freeze before the engine's first tick still
    /// genuinely halts the exercise. <c>null</c> means "cannot be started" — a Freeze then fails closed.
    /// </param>
    /// <param name="overlayRegister">
    /// The console's selected participant-overlay register (story 08) — a PRESENTATION choice, carried through to
    /// <see cref="PauseTierTransition.OverlayRegister"/> for the overlay publisher and read by nothing else.
    /// VALIDATED here rather than trusted: anything that is not exactly <c>in-fiction</c> (including <c>null</c>,
    /// an omitted field, or a bogus literal) is coerced to <c>out-of-fiction</c> — the conservative default, since
    /// an out-of-fiction notice is safe when the fiction is already broken, whereas wrongly staying in-fiction
    /// would HIDE a real stop from participants. A presentation typo must never block a safety action, so this
    /// coerces instead of refusing the Freeze.
    /// </param>
    /// <param name="cancellationToken">
    /// Accepted for API shape; deliberately NOT passed to the overlay publish or the write-through, which run on
    /// <see cref="CancellationToken.None"/> once the tier is applied (Gate-1 M-1 / M-A).
    /// </param>
    /// <returns>The outcome plus the completed transition when one happened.</returns>
    public Task<PauseTierResult> SetTierAsync(
        Guid exerciseId,
        PauseTier tier,
        string actingHumanId,
        PauseClockStart? clockStart = null,
        string? overlayRegister = null,
        CancellationToken cancellationToken = default) =>
        // Whatever staff choose ends Cadence's hold, so a later resume in Cadence leaves their choice alone.
        ApplyAsync(exerciseId, _ => (tier, null), actingHumanId, clockStart, overlayRegister);

    /// <summary>
    /// Follows a pause or resume in Cadence. A pause freezes the world and remembers the tier it interrupted; a resume goes
    /// back to that tier, so an engine that a controller had paused stays paused. A freeze that staff made is left alone in
    /// both directions. Repeating either changes nothing, but saves it again in case that failed. One exception: a pause that
    /// Cadence repeats because it never got the answer freezes again even if staff resumed in between. A freeze too many shows
    /// at once and is easily lifted; one too few would leave players posting through a pause.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise (COR-001); must not be <see cref="Guid.Empty"/>.</param>
    /// <param name="paused">Whether Cadence is paused.</param>
    /// <param name="actingHumanId">The controller whose key Cadence used (COR-018).</param>
    /// <param name="clockStart">See <see cref="SetTierAsync"/>.</param>
    /// <returns>The outcome plus the completed transition when one happened.</returns>
    public Task<PauseTierResult> FollowCadenceAsync(
        Guid exerciseId, bool paused, string actingHumanId, PauseClockStart? clockStart) =>
        ApplyAsync(
            exerciseId,
            from => paused
                ? (PauseTier.Freeze, from == PauseTier.Freeze ? GetCadenceHold(exerciseId) : from)
                : (GetCadenceHold(exerciseId) ?? from, null),
            actingHumanId,
            clockStart,
            OverlayStateWire.OutOfFiction,
            alwaysPersist: true);

    // choose: from the current tier, the tier to enter and the Cadence hold to leave behind.
    private async Task<PauseTierResult> ApplyAsync(
        Guid exerciseId,
        Func<PauseTier, (PauseTier To, PauseTier? CadenceHold)> choose,
        string actingHumanId,
        PauseClockStart? clockStart,
        string? overlayRegister,
        bool alwaysPersist = false)
    {
        if (exerciseId == Guid.Empty)
        {
            throw new ArgumentException("A pause-tier change must name an exercise (COR-001).", nameof(exerciseId));
        }

        ArgumentException.ThrowIfNullOrWhiteSpace(actingHumanId);

        PauseTierTransition? transition = null;
        lock (_gate)
        {
            var from = GetTier(exerciseId);
            var (tier, cadenceHold) = choose(from);
            if (from == tier && cadenceHold == GetCadenceHold(exerciseId) && !alwaysPersist)
            {
                return new PauseTierResult(PauseTierOutcome.Unchanged, null);
            }

            // SG-002 + CR-001: the clock effect happens FIRST and must succeed. A refused or unverifiable
            // freeze/unfreeze leaves NO recorded tier behind, so the console can never render a pause state the
            // server did not apply.
            if (from != tier && !TryApplyClockEffect(exerciseId, from, tier, clockStart))
            {
                return new PauseTierResult(PauseTierOutcome.ClockUnavailable, null);
            }

            _tiers[exerciseId] = tier;
            SetCadenceHold(exerciseId, cadenceHold);

            // The register is CLIENT-SUPPLIED presentation (like tier/actingHumanId, unlike the scope) — validated
            // to one of the two contract literals HERE, the single place a transition is constructed, so every
            // downstream reader (the participant overlay publisher) is guaranteed a legal, fiction-safe value.
            if (from != tier)
            {
                transition = new PauseTierTransition(
                    exerciseId, from, tier, actingHumanId, OverlayStateWire.CoerceRegister(overlayRegister));
            }
        }

        if (transition is null)
        {
            // The world stays as it is. Either staff chose the freeze that Cadence was holding, so it is theirs to lift now, or
            // Cadence repeated itself.
            var holdPersisted = await _persister.PersistAsync(exerciseId, CancellationToken.None).ConfigureAwait(false);
            return new PauseTierResult(PauseTierOutcome.Unchanged, null, Persisted: holdPersisted);
        }

        LogTierChanged(transition.ExerciseId, transition.From, transition.To, transition.ActingHumanId);

        // WR-004: the overlay publish is BEST-EFFORT and must never undo an applied tier. The interface documents
        // that implementations swallow their own transport failures, but documentation is not enforcement — story
        // 08's real SignalR publisher lands on this seam next, and a throw here would 500 a request whose clock
        // was already frozen, making the client revert to RUNNING while the server's world stays FROZEN.
        //
        // NOTE for story 08 (SG-206, carried into its brief): the publish happens deliberately OUTSIDE `_gate`
        // (you cannot await inside a lock), so two rapid transitions on the same exercise can be PUBLISHED out of
        // order even though the tier state itself is serialized and correct. A real publisher that participants
        // see should therefore carry its own ordering signal (a sequence/timestamp) rather than trusting arrival
        // order.
        try
        {
            // Re-review M-A: CancellationToken.None — the tier is already applied, so a request abort must neither
            // skip the participant publish nor (by throwing) the write-through below.
            await _overlayPublisher.PublishAsync(transition, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogOverlayPublishFailed(ex, transition.ExerciseId, transition.To);
        }

        // DF-24: write the tier, clock anchor and overlay snapshot through — AFTER the in-memory apply and the overlay
        // publish (so the row carries the snapshot participants were sent), OUTSIDE _gate, awaited. The persister
        // never throws (cancellation aside) and never rolls back: a failed write is logged at Error by it and reported
        // to the console as persisted:false while the applied tier stands.
        //
        // Gate-1 M-1: deliberately CancellationToken.None, never the request's token — the in-memory change is already
        // applied, so a client that disconnects (RequestAborted) must not leave the row behind the world.
        var persisted = await _persister.PersistAsync(transition.ExerciseId, CancellationToken.None).ConfigureAwait(false);

        return new PauseTierResult(PauseTierOutcome.Applied, transition, Persisted: persisted);
    }

    /// <summary>
    /// Puts exercise <paramref name="exerciseId"/>'s persisted <paramref name="tier"/> back at startup (story 18,
    /// DF-26) — in memory only: no clock effect (the rehydrator restores the clock from its own anchor), no overlay
    /// publish and no write-through (the row it came from is already current). Used only by the rehydrator.
    /// </summary>
    /// <param name="exerciseId">The exercise the persisted row belongs to (COR-001); must not be empty.</param>
    /// <param name="tier">The persisted tier.</param>
    /// <param name="cadenceHold">The persisted <see cref="GetCadenceHold"/>. Ignored unless the tier is Freeze.</param>
    public void Restore(Guid exerciseId, PauseTier tier, PauseTier? cadenceHold = null)
    {
        if (exerciseId == Guid.Empty)
        {
            throw new ArgumentException("A pause-tier restore must name an exercise (COR-001).", nameof(exerciseId));
        }

        lock (_gate)
        {
            if (tier == PauseTier.Running)
            {
                _tiers.TryRemove(exerciseId, out _);
            }
            else
            {
                _tiers[exerciseId] = tier;
            }

            SetCadenceHold(exerciseId, tier == PauseTier.Freeze ? cadenceHold : null);
        }
    }

    private void SetCadenceHold(Guid exerciseId, PauseTier? returnTo)
    {
        if (returnTo is { } tier)
        {
            _cadenceHolds[exerciseId] = tier;
        }
        else
        {
            _cadenceHolds.TryRemove(exerciseId, out _);
        }
    }

    /// <summary>
    /// The in-memory half of the controller's runtime reset (DF-28) for exercise <paramref name="exerciseId"/>: the
    /// tier goes back to <see cref="PauseTier.Running"/>, the scenario clock is CLEARED to unstarted (through
    /// <see cref="IExerciseClockPersistence.Clear"/>; a clock without it is at least unfrozen), and the participant
    /// overlay is re-published as <c>none</c> with the next sequence — ALWAYS, even when the tier was already
    /// Running, so every connected participant converges on no holding page. Idempotent. Deleting the persisted row
    /// is the caller's job (<c>RuntimeStateResetService</c>). Never touches another exercise.
    /// </summary>
    /// <param name="exerciseId">The server-resolved exercise (COR-001); must not be <see cref="Guid.Empty"/>.</param>
    /// <param name="actingHumanId">The staff human behind the reset (staff-side attribution only, XC-002).</param>
    /// <param name="cancellationToken">
    /// Accepted for API shape; the overlay publish runs on <see cref="CancellationToken.None"/> once the in-memory
    /// reset is applied (M-A), so an aborted request can never skip it or the caller's row delete.
    /// </param>
    /// <returns>The tier the exercise was in before the reset.</returns>
    public async Task<PauseTier> ResetAsync(
        Guid exerciseId, string actingHumanId, CancellationToken cancellationToken = default)
    {
        if (exerciseId == Guid.Empty)
        {
            throw new ArgumentException("A runtime reset must name an exercise (COR-001).", nameof(exerciseId));
        }

        ArgumentException.ThrowIfNullOrWhiteSpace(actingHumanId);

        PauseTier from;
        lock (_gate)
        {
            from = GetTier(exerciseId);
            _tiers.TryRemove(exerciseId, out _);
            _cadenceHolds.TryRemove(exerciseId, out _);

            if (_clock is IExerciseClockPersistence persistableClock)
            {
                persistableClock.Clear(exerciseId);
            }
            else if (_clock.IsFrozen(exerciseId))
            {
                try
                {
                    _clock.Unfreeze(exerciseId);
                }
                catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
                {
                    LogClockEffectFailed(ex, PauseTier.Running, exerciseId);
                }
            }
        }

        LogRuntimeReset(exerciseId, from, actingHumanId);

        var transition = new PauseTierTransition(
            exerciseId, from, PauseTier.Running, actingHumanId, OverlayStateWire.InFiction);

        // Best-effort, exactly as SetTierAsync's publish (WR-004): a failed push never undoes the reset.
        try
        {
            // Re-review M-A: CancellationToken.None — the tier is already applied, so a request abort must neither
            // skip the participant publish nor (by throwing) the write-through below.
            await _overlayPublisher.PublishAsync(transition, CancellationToken.None).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OperationCanceledException)
        {
            LogOverlayPublishFailed(ex, exerciseId, PauseTier.Running);
        }

        return from;
    }

    /// <summary>
    /// TEST-ONLY reset: clears every exercise's recorded tier. Production has one long-lived registry per host.
    /// </summary>
    internal void ResetForTests()
    {
        _tiers.Clear();
        _cadenceHolds.Clear();
    }

    /// <summary>Source-generated runtime-reset audit log (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Runtime state for exercise {ExerciseId} was RESET (tier {From} -> Running, clock cleared, overlay " +
                  "none) by {ActingHumanId}.")]
    private partial void LogRuntimeReset(Guid exerciseId, PauseTier from, string actingHumanId);

    /// <summary>Source-generated tier-transition audit log (CA1848: no per-call allocation).</summary>
    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Pause tier for exercise {ExerciseId} moved {From} -> {To} by {ActingHumanId}.")]
    private partial void LogTierChanged(Guid exerciseId, PauseTier from, PauseTier to, string actingHumanId);

    /// <summary>Source-generated "a Freeze had no clock to start" warning (CA1848) — the fail-closed case.</summary>
    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "Pause tier {Tier} for exercise {ExerciseId} was REFUSED: its scenario clock has never been " +
                  "started and no start point could be resolved, so the freeze could not be applied.")]
    private partial void LogClockUnavailable(PauseTier tier, Guid exerciseId);

    /// <summary>Source-generated "the clock was started by a Freeze" audit log (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Information,
        Message = "Pause tier Freeze for exercise {ExerciseId} started its scenario clock at {ScenarioStart} " +
                  "({TimeZoneId}) before freezing — the reaction loop had not ticked it yet.")]
    private partial void LogClockStartedForFreeze(Guid exerciseId, DateTimeOffset scenarioStart, string timeZoneId);

    /// <summary>Source-generated clock-effect failure warning (CA1848) — the fail-closed case.</summary>
    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "Pause tier {Tier} for exercise {ExerciseId} was REFUSED: the scenario-clock effect failed.")]
    private partial void LogClockEffectFailed(Exception exception, PauseTier tier, Guid exerciseId);

    /// <summary>Source-generated "a refused freeze still started the clock" warning (CA1848, SG-201).</summary>
    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "A REFUSED Freeze for exercise {ExerciseId} had already started its scenario clock, and " +
                  "IExerciseClock offers no un-start: the clock now runs from the start point resolved for the " +
                  "freeze rather than the reaction loop's own.")]
    private partial void LogClockStartLeaked(Guid exerciseId);

    /// <summary>Source-generated best-effort overlay-publish failure warning (CA1848).</summary>
    [LoggerMessage(
        Level = LogLevel.Warning,
        Message = "The pause overlay publish for exercise {ExerciseId} (tier {Tier}) failed; the tier and its " +
                  "clock effect STAND — participants may not have been notified.")]
    private partial void LogOverlayPublishFailed(Exception exception, Guid exerciseId, PauseTier tier);

    /// <summary>
    /// Applies the tier's scenario-clock effect, returning whether it took. The clock is touched on
    /// entering/leaving <see cref="PauseTier.Freeze"/> and ONLY there — Injects-paused and Engine-paused leave
    /// scenario time advancing exactly as when running (the story-03 safety invariant, now enforced server-side).
    ///
    /// <para><b>Entering Freeze STARTS an unstarted clock first (CR-001).</b> An unstarted clock is the default
    /// state of a fresh host, so simply skipping the freeze would silently no-op the controller's safety action
    /// forever (and a later reaction-loop tick would start a RUNNING clock under a console reading WORLD FROZEN).
    /// The freeze is then VERIFIED via <see cref="IExerciseClock.IsFrozen"/> — this method returns
    /// <c>false</c> if it cannot be applied or cannot be verified, and the caller records nothing.</para>
    ///
    /// <para><b>Leaving Freeze must also really take.</b> A Resume that cannot unfreeze would leave the world
    /// frozen under a console reading RUNNING — the same class of lie — so it fails closed too. An exercise with
    /// no started clock at all has nothing to unfreeze and succeeds trivially.</para>
    /// </summary>
    private bool TryApplyClockEffect(Guid exerciseId, PauseTier from, PauseTier to, PauseClockStart? clockStart)
    {
        var entering = to == PauseTier.Freeze;
        var leaving = from == PauseTier.Freeze;
        if (!entering && !leaving)
        {
            return true;
        }

        var started = _clock.IsRunning(exerciseId) || _clock.IsFrozen(exerciseId);

        if (leaving && !started)
        {
            // Nothing was ever ticking, so there is nothing to resume. Never block a Resume on this.
            return true;
        }

        var startedHere = false;
        try
        {
            if (entering && !started)
            {
                if (clockStart is null)
                {
                    LogClockUnavailable(to, exerciseId);
                    return false;
                }

                // ReactionLoopHost.ShouldStartClock only starts a clock that is neither running NOR frozen, so
                // starting-then-freezing here is safe: the loop will leave this frozen clock exactly as it is.
                // Atomic: if going live (or the loop) started it since the check above, freeze THAT clock, unmoved.
                startedHere = _clock.StartIfUnstarted(exerciseId, clockStart.ScenarioStart, clockStart.TimeZone);
                if (startedHere)
                {
                    LogClockStartedForFreeze(exerciseId, clockStart.ScenarioStart, clockStart.TimeZone.Id);
                }
            }

            if (entering)
            {
                _clock.Freeze(exerciseId);

                // Verify, never assume — the console must not be told a freeze took when it did not.
                if (!_clock.IsFrozen(exerciseId))
                {
                    // SG-202: a clock that ACCEPTED Freeze but reports itself unfrozen is non-conforming. Since we
                    // are about to refuse the tier, compensate so we cannot leave it half-frozen either — a frozen
                    // clock under a console reading RUNNING is the mirror-image lie.
                    CompensateFailedFreeze(exerciseId, startedHere);
                    LogClockUnavailable(to, exerciseId);
                    return false;
                }

                return true;
            }

            _clock.Unfreeze(exerciseId);
            return !_clock.IsFrozen(exerciseId);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            if (entering)
            {
                CompensateFailedFreeze(exerciseId, startedHere);
            }

            LogClockEffectFailed(ex, to, exerciseId);
            return false;
        }
    }

    /// <summary>
    /// Best-effort cleanup after a REFUSED freeze, so a rejected transition leaves as little behind as the
    /// <see cref="IExerciseClock"/> contract allows:
    /// <list type="bullet">
    ///   <item>an <see cref="IExerciseClock.Unfreeze"/> in case the freeze partially took (SG-202) — the refusal
    ///   means the console will show RUNNING, so the clock must not stay held;</item>
    ///   <item>a LOG when this call had already STARTED the clock (SG-201). The interface has no "un-start", so
    ///   the started clock is a real, unavoidable side effect of a refused freeze: it now runs from the start
    ///   point resolved here rather than the one the reaction loop would have supplied. It is logged loudly
    ///   rather than left silent.</item>
    /// </list>
    /// </summary>
    private void CompensateFailedFreeze(Guid exerciseId, bool startedHere)
    {
        try
        {
            _clock.Unfreeze(exerciseId);
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException)
        {
            LogClockEffectFailed(ex, PauseTier.Running, exerciseId);
        }

        if (startedHere)
        {
            LogClockStartLeaked(exerciseId);
        }
    }
}

/// <summary>
/// The wire vocabulary for <see cref="PauseTier"/> — the kebab/lowercase literals the console's frozen
/// <c>PauseTier</c> TypeScript union already uses (<c>'running' | 'injects' | 'engine' | 'freeze'</c>). The
/// frozen client is the seam: these literals match it field-for-field.
/// </summary>
public static class PauseTierWire
{
    /// <summary><c>running</c> — the unpaused baseline.</summary>
    public const string Running = "running";

    /// <summary><c>injects</c> — INJECTS PAUSED.</summary>
    public const string Injects = "injects";

    /// <summary><c>engine</c> — ENGINE PAUSED.</summary>
    public const string Engine = "engine";

    /// <summary><c>freeze</c> — WORLD FROZEN.</summary>
    public const string Freeze = "freeze";

    /// <summary>Formats <paramref name="tier"/> as its wire literal.</summary>
    /// <param name="tier">The tier to format.</param>
    /// <returns>The wire literal the console reads.</returns>
    public static string ToWire(PauseTier tier) => tier switch
    {
        PauseTier.Injects => Injects,
        PauseTier.Engine => Engine,
        PauseTier.Freeze => Freeze,
        _ => Running,
    };

    /// <summary>Parses a wire literal to its <see cref="PauseTier"/>; anything else is rejected (a 400).</summary>
    /// <param name="raw">The client-supplied literal.</param>
    /// <param name="tier">The parsed tier when recognised.</param>
    /// <returns><c>true</c> when <paramref name="raw"/> is one of the four literals.</returns>
    public static bool TryParse(string? raw, out PauseTier tier)
    {
        switch (raw)
        {
            case Running:
                tier = PauseTier.Running;
                return true;
            case Injects:
                tier = PauseTier.Injects;
                return true;
            case Engine:
                tier = PauseTier.Engine;
                return true;
            case Freeze:
                tier = PauseTier.Freeze;
                return true;
            default:
                tier = PauseTier.Running;
                return false;
        }
    }
}
