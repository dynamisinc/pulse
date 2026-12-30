namespace Pulse.WebApi.Features.ExerciseConfiguration.Lifecycle;

using System.Collections.Generic;
using System.Diagnostics.CodeAnalysis;
using System.Linq;

/// <summary>
/// COR-032's exercise lifecycle vocabulary and its state machine, in ONE place — the literals, the
/// legacy→canonical mapping, the allowed transitions, and the per-state behaviour hooks other features
/// subscribe to. Pure and static: no DI, no persistence, no HTTP, so the state machine can be unit-tested
/// and reasoned about without a database.
/// </summary>
/// <remarks>
/// <para>
/// <b>The literals are authoritative and are NOT re-coined.</b> They are exactly the strings story 01a
/// widened <c>Exercise.Status</c> to carry (<c>implementation.md</c> → "Lifecycle string literals"):
/// <c>build</c> | <c>staged</c> | <c>live</c> | <c>paused</c> | <c>completed</c> | <c>archived</c>.
/// Lowercase single tokens, and <c>completed</c> — never the legacy <c>complete</c>. This story introduces
/// <b>no second vocabulary, no parallel lifecycle column and no projection layer</b> (AC1): every read and
/// write below goes through <c>Exercise.Status</c> itself.
/// </para>
/// <para>
/// <b>Why a string-keyed table rather than a C# enum on the column.</b> The column stores the frozen
/// FRONTEND vocabulary verbatim (<c>exerciseContextResolver.ts</c>) and flows onto the frozen
/// <c>ExerciseScope.status</c> wire field. Round-tripping it through an enum would risk emitting a
/// PascalCase name onto a wire whose client guard fails closed on an unknown value — a blank participant
/// world, not a type error. So the canonical form here IS the wire literal.
/// </para>
/// <para>
/// <b>The legacy four are still accepted, deliberately.</b> <c>scheduled</c> | <c>active</c> |
/// <c>complete</c> remain readable through <see cref="TryParse"/>, which folds them onto their canonical
/// COR-032 equivalents using <c>implementation.md</c>'s authoritative mapping table. A transition always
/// PERSISTS the canonical literal, so a legacy row heals the first time it is moved and nothing here ever
/// writes a legacy value. Retiring the legacy four is a documented follow-up — do not "clean them up".
/// </para>
/// </remarks>
public static class ExerciseLifecycleStates
{
    /// <summary><c>build</c> — staff-only content development; participants have no access at all.</summary>
    public const string Build = "build";

    /// <summary><c>staged</c> — participant access is open and the ambient world runs, but the scenario has not started.</summary>
    public const string Staged = "staged";

    /// <summary><c>live</c> — StartEx has occurred: the exercise clock runs and scenario content fires.</summary>
    public const string Live = "live";

    /// <summary><c>paused</c> — the world is held; participants see the holding page (COR-032 / CTL-023).</summary>
    public const string Paused = "paused";

    /// <summary><c>completed</c> — EndEx has occurred. Note the spelling: NOT the legacy <c>complete</c>.</summary>
    public const string Completed = "completed";

    /// <summary><c>archived</c> — the run is closed out and read-only for staff; the terminal state.</summary>
    public const string Archived = "archived";

    /// <summary>Legacy pre-COR-032 literal, mapped to <see cref="Build"/> on read (implementation.md's table).</summary>
    public const string LegacyScheduled = "scheduled";

    /// <summary>Legacy pre-COR-032 literal, mapped to <see cref="Live"/> on read.</summary>
    public const string LegacyActive = "active";

    /// <summary>Legacy pre-COR-032 literal, mapped to <see cref="Completed"/> on read (spelling change only).</summary>
    public const string LegacyComplete = "complete";

    private static readonly IReadOnlyList<string> AllStates =
        [Build, Staged, Live, Paused, Completed, Archived];

    /// <summary>
    /// The allowed transitions (AC2). Read strictly from COR-032's chain
    /// <c>Build → Staged → Live → Paused → Completed (EndEx) → Archived</c>, plus the one transition the
    /// chain's own semantics require but do not spell out: <c>paused → live</c>, because a pause that cannot
    /// be resumed is not a pause.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Everything absent from this table is a 409, on purpose.</b> That includes self-transitions
    /// (<c>live → live</c> is not a no-op success; it is a client that thinks the world is in a state it is
    /// not), every shortcut (<c>staged → completed</c>, <c>live → archived</c>), <c>live → staged</c>, and
    /// everything out of <c>archived</c>, which is terminal here: an org admin restores an archived exercise
    /// through its own route (#580), not through this table.
    /// </para>
    /// <para>
    /// <b>Two backward edges, added deliberately by exercise-build-golive/07 (#580):</b> UNSTAGE
    /// (<c>staged → build</c>, planner) and REOPEN (<c>completed → live</c>, controller). Both keep everything. The
    /// forward edge is always listed FIRST.
    /// </para>
    /// </remarks>
    private static readonly Dictionary<string, IReadOnlyList<string>> Allowed =
        new(StringComparer.Ordinal)
        {
            [Build] = [Staged],
            [Staged] = [Live, Build],
            [Live] = [Paused, Completed],
            [Paused] = [Live, Completed],
            [Completed] = [Archived, Live],
            [Archived] = [],
        };

    /// <summary>The six canonical COR-032 literals, in lifecycle order.</summary>
    public static IReadOnlyList<string> All => AllStates;

    /// <summary>
    /// Parses a stored or client-supplied status into its CANONICAL COR-032 literal, folding the legacy four
    /// onto their mapped equivalents (<c>scheduled→build</c>, <c>active→live</c>, <c>complete→completed</c>,
    /// <c>archived</c> unchanged). Matching is ordinal and case-INSENSITIVE on input, but the result is always
    /// the exact lowercase wire literal — so a hand-edited <c>"Live"</c> row is readable while nothing here
    /// can ever emit a cased variant.
    /// </summary>
    /// <param name="raw">The raw status value.</param>
    /// <param name="state">The canonical COR-032 literal on success.</param>
    /// <returns><c>true</c> when the value is a known lifecycle literal (canonical or legacy).</returns>
    public static bool TryParse(string? raw, [NotNullWhen(true)] out string? state)
    {
        state = null;

        var trimmed = raw?.Trim();
        if (string.IsNullOrEmpty(trimmed))
        {
            return false;
        }

        state = trimmed.ToLowerInvariant() switch
        {
            Build or LegacyScheduled => Build,
            Staged => Staged,
            Live or LegacyActive => Live,
            Paused => Paused,
            Completed or LegacyComplete => Completed,
            Archived => Archived,
            _ => null,
        };

        return state is not null;
    }

    /// <summary>Whether <paramref name="raw"/> is a known lifecycle literal (canonical or legacy).</summary>
    /// <param name="raw">The raw status value.</param>
    /// <returns><c>true</c> when it parses.</returns>
    public static bool IsKnown(string? raw) => TryParse(raw, out _);

    /// <summary>
    /// The states reachable from <paramref name="state"/>. An unknown state — and <c>archived</c>, which is
    /// terminal — yields an empty list, so a caller can render "no transitions available" without special-casing.
    /// </summary>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns>The allowed target states, in COR-032 order.</returns>
    public static IReadOnlyList<string> AllowedTransitionsFrom(string? state) =>
        TryParse(state, out var canonical) && Allowed.TryGetValue(canonical, out var targets)
            ? targets
            : [];

    /// <summary>
    /// Whether the machine permits moving from <paramref name="from"/> to <paramref name="to"/>. Both sides
    /// are canonicalized first, so a legacy <c>active</c> row transitions exactly as a <c>live</c> one does.
    /// An unknown state on either side is never allowed (fail closed).
    /// </summary>
    /// <param name="from">The current state.</param>
    /// <param name="to">The requested state.</param>
    /// <returns><c>true</c> when the transition is allowed.</returns>
    public static bool IsTransitionAllowed(string? from, string? to) =>
        TryParse(to, out var target) && AllowedTransitionsFrom(from).Contains(target, StringComparer.Ordinal);

    /// <summary>
    /// <b>The participant-access rule (COR-032, AC3).</b> "Participants can access Staged and Live only" —
    /// plus <c>paused</c>, which is served precisely so the holding page can render (AC6: a paused exercise
    /// must still answer <c>/api/overlay-state</c> with <c>state: pause</c>). The refusal set is therefore
    /// exactly <c>build</c> / <c>completed</c> / <c>archived</c>, matching AC3's explicit list.
    /// </summary>
    /// <remarks>
    /// <b>Fail closed on anything unrecognized.</b> A status literal this machine does not know is NOT
    /// participant-accessible. A typo in the column must blank the participant world rather than open an
    /// unknown one — the same direction the frontend's own <c>isExerciseStatus</c> guard already fails in.
    /// </remarks>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> when a participant may be served this exercise.</returns>
    public static bool IsParticipantAccessible(string? state) =>
        TryParse(state, out var canonical)
        && canonical is Staged or Live or Paused;

    /// <summary>
    /// <b>The live-push rule (#375).</b> Whether a hub frame (<c>PostReceived</c> and the other
    /// <c>IFeedBroadcaster</c> frames) may be sent to the exercise-wide participant group in
    /// <paramref name="state"/>. Outside it, <c>SignalRFeedBroadcaster</c> sends to the staff-only group instead.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>Equal to <see cref="IsParticipantAccessible"/> today, by design — but a SEPARATE question.</b> REST
    /// access answers "may a participant READ this exercise's surface?"; this answers "may new content be PUSHED
    /// live into an open participant tab?". Participant REST <i>reads</i> are open in <c>completed</c> (the ended,
    /// read-only review, via <see cref="IsParticipantReadServed"/>); live pushes stay closed there, because the run is
    /// over and nothing should keep arriving. Keeping the predicates apart is what let that change leave the hub
    /// closed. Do not re-express one in terms of another.
    /// </para>
    /// <para>
    /// Fails closed exactly like the access rule: an unknown literal or a missing row is never push-open.
    /// </para>
    /// </remarks>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> when live frames may reach the exercise's participants.</returns>
    public static bool IsLivePushOpen(string? state) =>
        TryParse(state, out var canonical)
        && canonical is Staged or Live or Paused;

    /// <summary>
    /// <b>The participant READ carve-out (ended, read-only review — Tom, 2026-10-19).</b> Whether a participant-world
    /// READ (<c>GET</c>/<c>HEAD</c> on a gated route) is served in <paramref name="state"/>: exactly when
    /// <see cref="ExerciseLifecycleBehaviour.ParticipantReadsAccepted"/> holds, so <c>staged</c>, <c>live</c>,
    /// <c>paused</c> and <c>completed</c>. <c>build</c>, <c>archived</c> and an unrecognized or missing status are
    /// refused (fail closed).
    /// </summary>
    /// <remarks>
    /// <para>
    /// It differs from <see cref="IsParticipantAccessible"/> only in <c>completed</c>: after EndEx a participant may
    /// still READ the run (the feed, threads, personas, the shell config) while every WRITE is refused by the gate
    /// with <c>403</c>. The verb half of the rule lives in <see cref="ExerciseLifecycleGatedRoutes.IsServed"/>; this
    /// predicate is the state half, keyed on the same flag the sign-in rule reads
    /// (<see cref="IsParticipantSignInAllowed"/>), so "may sign in" and "may read" cannot drift apart.
    /// </para>
    /// <para>
    /// Live pushes are a separate question and stay CLOSED in <c>completed</c> (<see cref="IsLivePushOpen"/>).
    /// </para>
    /// </remarks>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> when a participant read may be served.</returns>
    public static bool IsParticipantReadServed(string? state) =>
        BehaviourOf(state).ParticipantReadsAccepted;

    /// <summary>
    /// <b>The overlay-endpoint carve-out (Tier-2 human ruling, decision 2).</b> Whether
    /// <c>/api/overlay-state</c> is served in <paramref name="state"/>: every participant-accessible state, plus
    /// <c>completed</c> — which is exactly <see cref="IsParticipantReadServed"/>, and is expressed through it.
    /// </summary>
    /// <remarks>
    /// <para>
    /// <c>paused</c> was already carved out of the refusal set for exactly this reason: an overlay cannot
    /// render if the endpoint that carries it is refused. <c>completed</c> has the identical need —
    /// <c>endex</c> is a first-class literal in the frozen <c>OverlayStateResponse</c> union and COR-054's
    /// whole point is a participant-visible end-of-exercise overlay, so a <c>live → completed</c> transition
    /// that started 403ing this endpoint meant EndEx could never display.
    /// </para>
    /// <para>
    /// <b>Since the read carve-out (2026-10-19)</b> every gated participant READ is served in <c>completed</c>, so
    /// the overlay endpoint's own carve-out is the same set of states. It is kept as a named predicate (the gate still
    /// serves the overlay route on it, whatever the verb) and is now defined through
    /// <see cref="IsParticipantReadServed"/>, so the two cannot diverge. <c>build</c> and <c>archived</c> remain FULLY
    /// closed, and an unrecognized literal still fails closed.
    /// </para>
    /// </remarks>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> when the overlay endpoint may be served.</returns>
    public static bool IsOverlayStateServed(string? state) => IsParticipantReadServed(state);

    /// <summary>
    /// <b>One rule for all (Tom, 2026-10-19).</b> Whether a participant-world sign-in may admit a session in
    /// <paramref name="state"/>: exactly when <see cref="ExerciseLifecycleBehaviour.ParticipantReadsAccepted"/> holds,
    /// so <c>staged</c>, <c>live</c>, <c>paused</c> and <c>completed</c>. <c>build</c>, <c>archived</c> and an
    /// unrecognized or missing status are refused (fail closed).
    /// </summary>
    /// <remarks>
    /// <para>
    /// Every participant sign-in path asks THIS question and no other: the join link, the day word, the participant
    /// password, the shared view-only credential, and the refresh of a participant or view-only session. Staff sign-in
    /// does not. A session is admitted wherever its holder could read, and nowhere else.
    /// </para>
    /// <para>
    /// This is deliberately NOT <see cref="IsParticipantAccessible"/>, which still refuses <c>completed</c>. The two
    /// differ only in <c>completed</c>, where the lifecycle gate serves participant READS (on
    /// <see cref="IsParticipantReadServed"/>, the same flag) and refuses every write.
    /// </para>
    /// </remarks>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> when a participant-world sign-in may admit a session.</returns>
    public static bool IsParticipantSignInAllowed(string? state) =>
        BehaviourOf(state).ParticipantReadsAccepted;

    /// <summary>Whether the exercise is still being built, so what staff write now is set-up content (§5.4).</summary>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> in <c>build</c>.</returns>
    public static bool IsBuild(string? state) => TryParse(state, out var canonical) && canonical == Build;

    /// <summary>
    /// Whether a reset (#580) may clear this exercise: a run that ended, or a dry run while staged. Never one that is running.
    /// </summary>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> in <c>completed</c> and <c>staged</c>.</returns>
    public static bool CanReset(string? state) => TryParse(state, out var canonical) && canonical is Completed or Staged;

    /// <summary>
    /// Whether the run is over (<c>completed</c> or <c>archived</c>), so nothing may still be fired or published into it
    /// (#640). An unknown literal is not "over": the callers' other checks decide it.
    /// </summary>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns><c>true</c> after EndEx.</returns>
    public static bool HasEnded(string? state) =>
        TryParse(state, out var canonical)
        && canonical is Completed or Archived;

    /// <summary>
    /// The per-state behaviour hooks (AC7) other subsystems subscribe to instead of each keeping its own copy
    /// of the lifecycle. <c>exercise-build-golive</c> reads the transitions; <c>exercise-clock</c> reads
    /// <see cref="ExerciseLifecycleBehaviour.ClockRuns"/>; E8 reads
    /// <see cref="ExerciseLifecycleBehaviour.AmbientWorldRuns"/> /
    /// <see cref="ExerciseLifecycleBehaviour.ScenarioContentFires"/>.
    /// </summary>
    /// <param name="state">A canonical or legacy lifecycle literal.</param>
    /// <returns>The behaviour hooks for that state; the fully-closed set for an unknown state.</returns>
    public static ExerciseLifecycleBehaviour BehaviourOf(string? state)
    {
        if (!TryParse(state, out var canonical))
        {
            // Fail closed: an unrecognized state runs nothing and admits nobody.
            return ExerciseLifecycleBehaviour.Closed;
        }

        return canonical switch
        {
            // Build: staff-only content development. Nothing runs and no participant is admitted.
            Build => ExerciseLifecycleBehaviour.Closed,

            // Staged: "participant access is open and the ambient world is running, but the scenario has not
            // started" (COR-032). So ambient texture runs, the clock does NOT, and scheduled scenario content
            // is held — the pre-StartEx familiarization state.
            Staged => new ExerciseLifecycleBehaviour
            {
                ParticipantAccessOpen = true,
                ParticipantReadsAccepted = true,
                ParticipantWritesAccepted = true,
                AmbientWorldRuns = true,
                ClockRuns = false,
                ScenarioContentFires = false,
                IsTerminal = false,
            },

            // Live: StartEx has occurred — the clock runs and scenario content fires.
            Live => new ExerciseLifecycleBehaviour
            {
                ParticipantAccessOpen = true,
                ParticipantReadsAccepted = true,
                ParticipantWritesAccepted = true,
                AmbientWorldRuns = true,
                ClockRuns = true,
                ScenarioContentFires = true,
                IsTerminal = false,
            },

            // Paused: the world is held behind the holding page. Participants are still SERVED (that is how
            // they see the holding page) but nothing advances and nothing is authored while held.
            Paused => new ExerciseLifecycleBehaviour
            {
                ParticipantAccessOpen = true,
                ParticipantReadsAccepted = true,
                ParticipantWritesAccepted = false,
                AmbientWorldRuns = false,
                ClockRuns = false,
                ScenarioContentFires = false,
                IsTerminal = false,
            },

            // Completed (EndEx) and Archived: the run is over. Everything is off; archived is terminal. Completed alone
            // still accepts participant READS (one rule for all, 2026-10-19): the run's content stays readable after
            // EndEx, so a participant may still sign in to read it. Nothing else opens.
            Completed => ExerciseLifecycleBehaviour.Closed with { ParticipantReadsAccepted = true },
            _ => ExerciseLifecycleBehaviour.Closed with { IsTerminal = true },
        };
    }
}

/// <summary>
/// The documented behaviour hooks of one lifecycle state (AC7) — the single server-side seam
/// <c>exercise-build-golive</c>, <c>exercise-clock</c> (COR-050) and the engine (E8) consume, so none of them
/// keeps a duplicated copy of the state machine.
/// </summary>
/// <remarks>
/// Every flag is a fact COR-032 states about the state, not a policy invented here. Consumers ask this type a
/// question ("may the clock run?") rather than comparing status strings, which is what stops the vocabulary
/// leaking into a dozen <c>Status == "live"</c> comparisons across the codebase.
/// </remarks>
public sealed record ExerciseLifecycleBehaviour
{
    /// <summary>The fully-closed set: nothing runs, nobody is admitted. The fail-closed default.</summary>
    public static ExerciseLifecycleBehaviour Closed { get; } = new();

    /// <summary>Whether a participant may be served this exercise at all (the gating middleware's question).</summary>
    public bool ParticipantAccessOpen { get; init; }

    /// <summary>
    /// Whether participant READS are accepted in this state: <c>staged</c>, <c>live</c>, <c>paused</c> and
    /// <c>completed</c>; never <c>build</c>, <c>archived</c> or an unknown state (Tom's "one rule for all" ruling,
    /// 2026-10-19).
    /// </summary>
    /// <remarks>
    /// <para>
    /// <b>The sign-in rule reads this flag.</b> Every participant sign-in path admits a session exactly when it holds,
    /// through <see cref="ExerciseLifecycleStates.IsParticipantSignInAllowed"/>.
    /// </para>
    /// <para>
    /// <b>It is also the flag for the participant REST read carve-out in <c>completed</c>.</b> It differs from
    /// <see cref="ParticipantAccessOpen"/> only in <c>completed</c>. The lifecycle gating middleware serves a gated
    /// participant route when <see cref="ParticipantAccessOpen"/> holds, OR when the request is a <c>GET</c>/<c>HEAD</c>
    /// and THIS flag holds (<see cref="ExerciseLifecycleStates.IsParticipantReadServed"/>). So in <c>completed</c> a
    /// signed-in participant can read every gated route, and every write is refused with <c>403</c>. Sign-in and reads
    /// key on the one flag, so they cannot drift apart.
    /// </para>
    /// </remarks>
    public bool ParticipantReadsAccepted { get; init; }

    /// <summary>Whether participant sim WRITES (post/reply/react) are meaningful in this state.</summary>
    /// <remarks>
    /// <b>Enforced (#379).</b> <c>paused</c> reports <c>false</c> while <see cref="ParticipantAccessOpen"/> stays
    /// <c>true</c> (the holding page must render), so the gating middleware still SERVES a paused exercise; the
    /// write refusal is <c>Pulse.WebApi.Features.EngineRuntime.Steering.ParticipantWriteGate</c>, applied to every
    /// participant write route by <c>Pulse.WebApi.Features.Identity.SharedAccess.ParticipantWritePauseFilter</c>
    /// (<c>.RefuseWhenWritesPaused()</c>): a participant post, reply, reaction, follow, media upload or post edit
    /// gets <c>409 {"reason":"frozen"}</c> before its handler runs, staff sessions excepted. That gate is the one
    /// enforcement point (it also covers the Freeze pause tier); this middleware does not duplicate it.
    /// </remarks>
    public bool ParticipantWritesAccepted { get; init; }

    /// <summary>Whether the ambient (background) world is running — E8's ambient drive.</summary>
    public bool AmbientWorldRuns { get; init; }

    /// <summary>Whether the exercise clock advances (COR-050). Only <c>live</c>.</summary>
    public bool ClockRuns { get; init; }

    /// <summary>Whether scheduled scenario content fires, or is held. Only <c>live</c>.</summary>
    public bool ScenarioContentFires { get; init; }

    /// <summary>Whether the state is terminal (no transition leaves it). Only <c>archived</c>.</summary>
    public bool IsTerminal { get; init; }
}
