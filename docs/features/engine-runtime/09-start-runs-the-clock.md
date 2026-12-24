# Story: Start runs the scenario clock  `[backend]`

**Feature:** engine-runtime  ·  **Epic:** E8  ·  **Phase:** 2  ·  **Stack:** backend  ·  **Status:** In Review
**Requirements:** COR-043, COR-050 (COR-001, COR-053)  ·  **Design decisions:** none  ·  **Issue:** #654 (this is a slice of it; the rest is story 08, PR #838)

## Context
A controller presses **Start exercise** (the lifecycle transition `staged → live`) and expects the scenario clock to
run. It did not: the transition only wrote the state. A clock was started by the reaction loop, and only for an exercise
the engine content seed had registered, or by a Freeze. An exercise that was never engine-seeded went live with no
clock, so white noise reported "the clock is not running" and scheduled news and weather never came due.

Customer controllers press Start themselves in the January 2027 demo, so this slice was pulled out of #654 ahead of the
rest of it. Story 08 (`08-cold-clock-seed-and-scenario-now.md`, on the branch of PR #838) put StartEx out of scope.

## Acceptance Criteria
- [x] When an exercise goes live and its clock has never been started (or a runtime reset cleared it), the clock starts,
      whether or not the engine was ever seeded for that exercise. This covers `paused → live` too.
- [x] A clock that is running or frozen is never restarted, moved or unfrozen by Start, including when a Freeze or the
      reaction loop's first tick lands at the same moment.
- [x] The cold start time is the one a Freeze on a cold clock uses, from the same helper: the exercise's stored scenario
      time if it has one, else the server's now, in the exercise's time zone (UTC, with a logged warning, if the zone is
      not recognised).
- [x] The started clock survives an app restart (it is written through like every other clock change).
- [x] Isolation (COR-001): Start on one exercise never starts or changes another's clock.
- [x] The transition still answers 200 if a notification after it fails, and one failing observer does not stop the
      others.
- [x] No migration.
- [x] An engine seed that arrives after Start does not count the time since Start as silence: the starter storyline is
      seeded at the clock's current minute.
- [x] After a runtime reset the clock never comes back at an earlier engine setup's time, whether or not the engine is
      set up again: it restarts from the reset, by the same start rule. (Follow-up PR, stacked on the first.)
- [x] User guide: every page that mentioned Start and the clock (controller, planner, getting started, glossary,
      troubleshooting) says that Start runs it.

## Decisions
- **Start time is "now", not the world's latest post.** Story 08's CLK-1 would start a cold clock at the latest
  non-participant post. Doing that here alone would make the scenario epoch depend on whether Start, a Freeze or the
  engine seed ran first. On main all three resolve to now, so Start matches them. PR #838 can change them together; it
  has one more caller to change now, `ColdClockStart`.
- **`ScheduledStartAt` is not used.** It is a real-world planning value that by definition does not start the clock.
- **The clock starts before the overlay push.** Both observe the transition, and the push can take up to 5 seconds.
- **`StartIfUnstarted` is one atomic step.** `IExerciseClock.Start` replaces whatever is there, so a separate check could
  undo a Freeze that landed in between. The reaction loop and the Freeze path use it too.

## After a demo reset
`scripts/uat/Invoke-DemoReset.ps1` clears the clock and re-seeds the engine. It does not change the lifecycle state.

- **The exercise is usually already live**, so the controller sees **End exercise**, not **Start exercise**. Start does
  not run the clock again; the engine loop does, within about 5 seconds of the clear.
- **The clock restarts at the time of the reset** (or at the stored scenario time, if the exercise has one). It used to
  come back at the time of the previous engine seed: the loop still held that seed's registration, restarted the cleared
  clock from it, and the new seed could not correct a clock that was already running. The reset now moves the
  registration's start on before it clears the clock (`ReactionLoopRegistration.RestartScenarioAt`), and the loop starts a
  clock from the current registration rather than its pass's snapshot.
- **With no new engine seed**, the old storyline carries on. The clock returning to minute 0 adds no silence to it, but it
  keeps the silence it already had. Only a new seed starts a fresh storyline.
- **If this server process has never engine-seeded the exercise** (or restarted since it did) and no new seed follows, the
  clock stays unstarted. The console offers no Start. A Freeze followed by Resume starts it.
- **If the exercise is staged** when it is reset, the engine seed starts the clock before anyone presses Start, and Start
  leaves it alone.

## Out of Scope
- The rest of #654 / PR #838: starting at the latest post, one "scenario now" source, the posts index (a migration).
- Holding the clock while an exercise is staged. The engine seed still starts it there, so
  [exercise-build-golive/04](../exercise-build-golive/04-gated-go-live-startex.md) is not complete.
- The help text in `scripts/uat/Seed-DemoNews.ps1`, which still says a demo reset leaves the clock stopped (#945).
- Stopping the clock at EndEx (COR-054), un-staging, and the reset scripts (#945).

## Technical Notes
- `Features/EngineRuntime/Clock/StartClockOnLiveObserver.cs`, `ColdClockStart.cs`, `IExerciseClock.StartIfUnstarted`.
- `IExerciseLifecycleTransitionObserver` now takes any number of observers, registered with `TryAddEnumerable`. The no-op
  floor is gone. #659 can add its session revoke the same way.
- The clock start happens in memory after the transition commits. If the process dies between the two, the exercise is
  live with a cold clock; Freeze then Resume starts it.
- Known edges, all of which exist on main for the loop or a Freeze too:
  - Bootstrap creates an exercise directly in `live`, with no transition, so its clock stays cold until an engine seed or
    a Freeze.
  - A clock started in the middle of a runtime reset (by Start or by the engine loop) can have its saved row deleted by
    that reset, so it runs but would not survive a restart until its next change.
  - If startup could not read an exercise's saved clock, a later `paused → live` starts a new one at now and saves it
    over the old.

## Dependencies
Story 03 (the clock), demo-feedback/18 (clock persistence), exercise-configuration/03 (the lifecycle transition).

## Tests
After a reset: `Persistence/ExerciseRuntimeStateRestartTests.ResetOfALiveExercise_…` (no new setup, stored time or now,
silence, isolation) and `ResetThenSetupAgain_…` (before and after the loop ticks);
`ReactionLoopHostTests.ColdStart_WhenTheLoopWasReplacedMidPass_…`;
`RequestAbortAndRefreezeTests.AResetWhoseExerciseReadHangs_…`;
`EngineContentSeedServiceTests.Seed_WithAStoredScenarioTime_…`.

In `src/Pulse.WebApi.Tests/Features/EngineRuntime`:
- `Clock/StartClockOnLiveObserverTests`: cold start, stored instant, running and frozen clocks untouched, other states,
  isolation, time zone fallback and its warning, the Freeze race. `ReactionLoopHostTests`: the loop's race.
- `../Ops/EngineContentSeed/EngineContentSeedServiceTests.Seed_AfterStartRanTheClock_…`.
- `Persistence/RuntimeStateResetEndpointTests`: `Start_OnAnExerciseThatWasNeverEngineSeeded_…`,
  `Start_WhenTheClockAlreadyRuns_…`, `AfterARuntimeReset_…`, over the real endpoint and SQL.
- `Steering/SteeringCompositionRootWiringTests` and `PauseOverlayCompositionTests`: both observers are wired in
  `Program.cs`, clock first. `Steering/LifecycleOverlayPushTests`: a throwing observer does not stop the next.
