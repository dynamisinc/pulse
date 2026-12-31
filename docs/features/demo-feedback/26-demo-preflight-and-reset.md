# Story: Demo pre-flight check and one-shot reset

**Feature:** Demo feedback cut (10/20)  ·  **Phase:** 1  ·  **Status:** In Review
**Requirements:** demo plan §7 (reset/seed calendar), §10 (fragile UAT state)  ·  **Decisions:** DF-16 (amended), DF-28, DF-38  ·  **Issue:** #544
**Stack:** script  ·  **World:** ops  ·  **Review:** Tier-1  ·  **Priority:** Must  ·  **Wave:** 4  ·  **Effort:** S
**Owner:** planning session · **Branch:** `build/demo-feedback/26-preflight-reset` → readiness PR to `main`

## Context

The pieces exist but the order lives in people's heads: `Reset-DemoState.ps1` (health, engine re-seed; `-Restart`
restarts the App Service and stops), `Clear-DemoContent.ps1` (archive old posts, veto stale drafts, archive imported
run-sheet items), `Seed-DemoContent.ps1` (pack, pins, noise pool, watermark, **pause tier engine**; `-RunSheet` defaults
to `all`, the demo needs `exceptMsel`), `Test-DemoFeedbackLive.ps1` (01-05 live checks). On 10/15 UAT sat at LIVE
(suggest) with ~37 drafts because the seed had not run after a reset. Rehearsal 1 (Sat), rehearsal 2 and the final
reset (Mon) and demo morning all need the same sequence and the same yes/no answer.

## Acceptance Criteria

### `Test-DemoReady.ps1` (read-only)

- [x] Signs in as staff the way `Import-Roster.ps1` does (`Connect-StaffSession`, `PULSE_STAFF_SECRET` or the App
      Setting), signs out at the end, writes nothing. Prints PASS / WARN / FAIL per check and exits non-zero on any
      FAIL. `-Json` writes the results for the run-of-show log.
- [x] Checks, each with the expected value in its message:
      1. API health and schema (migration `DemoFeedbackWave4RuntimeAndEdits` applied once 17 is deployed; WARN before).
         The first call also wakes serverless SQL (auto-pause after 60 min); report the wake time.
      2. Pause tier (`GET /api/steering/pause-tier`) is `engine` (FAIL on `running` or `injects`; FAIL on `freeze`:
         "never leave FROZEN").
      3. Engine review queue (`GET /api/engine/review-queue`) has 0 pending drafts (WARN 1-5, FAIL more).
      4. Generation provider is Fake (`GET /api/engine/settings`), DF-38.
      5. Noise level `off`; `WatermarkEnabled` on.
      6. Exercise pins p09 and p10 present (`GET /api/feed/pinned` as staff preview, or the staff read the seed uses).
      7. Run sheet: the expected seeded items pending, **no** MSEL-imported items (`ExternalRef` set) present, so the
         on-stage import shows its rows (DF-16).
      8. Media: one pack image and one pack video URL return 200 with the right content type (SAS reachable).
      9. Scenario clock reads a minute inside the pack's window (WARN otherwise).
      10. Wave 3/4 routes answer (not 404): `GET /api/feed/pinned`, `GET /api/posts/{a seeded id}/edits`.
- [x] `-ExerciseId` / `-ApiHost` / `-SiteUrl` parameters with the same defaults as the other UAT scripts.

### `Invoke-DemoReset.ps1` (the one-shot)

- [x] Runs, in order, stopping at the first failure with the failing step named:
      1. `POST /api/steering/runtime-state/reset` (story 18; until 18 is deployed, `Reset-DemoState.ps1 -Restart`, then
         the documented wait, polling health instead of a fixed 8 minutes);
      2. `Reset-DemoState.ps1` (engine loop re-seed);
      3. `Clear-DemoContent.ps1`;
      4. `Seed-DemoContent.ps1 -RunSheet exceptMsel` (which sets pause tier `engine`);
      5. `Test-DemoReady.ps1`.
- [x] `-WhatIf` prints the plan and each script's own `-WhatIf` output without writing. A transcript goes to
      `scripts/uat/logs/demo-reset-<timestamp>.log` (git-ignored).
- [x] It never passes a secret on the command line or into the log; Tom signs in where a sign-in is interactive.

### Docs

- [x] `README-seed.md` gets a "Demo reset" section: when to run `Invoke-DemoReset` (Sat after the last merge, Mon after
      the last deploy, demo morning ≥ 1 h before), that an App Service restart **no longer** clears tier or clock
      after story 18 (DF-28), and the expected `Test-DemoReady` output.
- [x] `Reset-DemoState.ps1 -Restart` help text says the same.

### Build notes (what the API cannot show)

- Check 1: no route lists applied migrations, so `DemoFeedbackWave4RuntimeAndEdits` is read from story 17's contract:
  `GET /api/steering/pause-tier` carries `persisted` once 17 is deployed (WARN before; `persisted = false` is a WARN).
- Check 7: `GET /api/injects` does not expose `ExternalRef`. Items are told apart by title against the pack: a pending
  or held item that is not a seeded pack item FAILS (an MSEL import, a seeded copy of an msel item, or a console item);
  a spent one WARNS (if imported, `Clear-DemoContent.ps1` archives it).
- Check 9: `GET /api/clock` reads the server's scenario clock (`started`, `frozen`, `scenarioTime`; the participant
  app runs on it). It FAILS when the clock is not started, after reading it again every 5 s for up to 30 s (the engine
  loop starts it within seconds of a reset), and says how to start it (console pause pill: Freeze world, then Pause
  engine; a Freeze needs a live exercise). On a staged exercise (check 11) an unstarted clock is a WARN, read once:
  StartEx starts it (COR-032). It WARNS when frozen. The seed's anchor still comes from the feed (a pack post's `scenarioTime` +
  `minutesBeforeAnchor`), and the server's scenario time must fall 0-720 minutes after it (Trending's 12 h): WARN
  otherwise. (Before the clock fix there was no read route, and the check judged the window from the wall clock.)
- Check 10: `GET /api/posts/{id}/edits` 404 is a WARN until story 19 deploys.
- Step 1 fallback: before the restart the old process is marked (pause tier `engine` if it read `running`), then the
  script polls `/health` + `GET /api/steering/pause-tier` until two consecutive `running` reads (only the new process
  can answer that) instead of a fixed 8 minutes. `-WhatIf` uses `Reset-DemoState.ps1 -CheckOnly` (it has no `-WhatIf`)
  and does not run `Test-DemoReady.ps1`.
- Pass-through switches: `-AutoConfirmResponses` (step 2; on by default since #945), `-ReloadFiredRunSheet` (step 4).

### Amendment: the exercise's set-up (#945)

- [x] Channels are exactly Social, News and Weather after a reset (planner login, only when one is wrong; every other
      setting sent back unchanged and checked). Check 13 fails when one is off, or Portal or Press is on. Since
      superseded: Portal is on too (next amendment).
- [x] Step 2 seeds with auto-confirm by default, and fails when the server does not apply it. The pre-flight reports it
      as a SKIP: no route exposes it.
- [x] Personas made in the staff console (`createdByStaff`) and their bound accounts are compared before and after the
      seeds; a difference stops the run. Check 16 lists them.
- [x] `Clear-DemoContent.ps1` archives the exercise's weather products and weather alerts (reversible, one transaction).
      Check 14 fails on a published product, an active weather alert or a weather outlet's post left in the feed.
- [x] Every `scheduled` item, on any channel, is unscheduled and named. Check 15 fails on any, with its channel, kind
      and scheduled scenario time.
- [x] Check 14 fails when there is no weather zone, and says how to add one. The reset adds none.
- [x] `-ExerciseId` must match the exercise bound to `-ApiHost`, or nothing is written.

### Amendment: Portal stays on (Tom, 2026-12-31)

- [x] Step 1e sets exactly Social, News, Weather and Portal; Press stays off. Check 13 expects the same: Portal off is
      a FAIL, as for the other demo channels, and Press on is still a FAIL. With `-SkipNews`, News may be on or off.
- [x] Portal's starter stories are news articles, and its Top Stories show only while News is on. With `-SkipNews`,
      check 17 runs when check 13 read News as on (Portal shows them then), and is a SKIP when News is off. When the
      channels could not be read, it runs.
- [x] A reset that passes ends with a NEXT line: step 3 archived the starter stories, so a controller or planner adds them again (Add starter stories) in
      Portal set-up before go-live, then runs the pre-flight again (check 17 warns until then). With `-SkipNews` the
      line says the news was kept, any scheduled starter story is a draft now, and how to get a fresh set.
- [x] Check 9's help: Resume runs the clock, but sets the pause tier to running (check 2 fails) and, since #1128, may
      start the AI engine writing again (the popover says which). The remedy stays Freeze world, then Pause engine.

### Amendment: the sample storm can be loaded again (Tom, 2026-12-31)

Tom shows the weather sample storm (weather-source 15) on 12 Jan. `POST /api/weather/seed-sample-timeline` counts an
archived storm item as already loaded, so after a clear it created nothing. Scripts only; no server or schema change.

- [x] `Clear-DemoContent.ps1` frees the storm as it frees Portal's starter stories: in the clear's transaction, after the
      weather archive, every archived item of this exercise on the weather channel whose source is exactly
      `pulse-sample` (this clear's, an earlier clear's, or one deleted in the console) gets the source
      `pulse-sample@<its DeletedAt, UTC, yyyyMMddTHHmmssZ>`. `-WhatIf` lists them (reference and status); the manifest
      records `sampleStormRetagged`; items archived only by an earlier clear are enough to run the clear.
- [x] The restore puts the source back on the items it un-archives (its stamp and tag), before the weather restore. It
      first checks whether a storm loaded since holds the same reference (live or archived), and if so refuses the
      WHOLE restore before any write: clear first, then restore.
- [x] Checks 14 and 15 let through exactly the storm: the weather channel, source `pulse-sample` (case-sensitive) and
      its three references, plus the alerts those items raised and the posts paired with them. Any other weather
      product, alert, post or scheduled item still FAILs. They say the storm is check 18's. Check 18 (Sample storm)
      lists each step's status and scenario time, and when a scheduled step publishes (in scenario minutes, from
      check 9's clock reading). It is a WARN at most, never a FAIL: none loaded, a step missing, a draft or retracted
      step, an unfinished load (load it again), a storm that has played out (its warning already published), or the
      list unreadable.
- [x] `Add-SampleStorm.ps1` loads it (Tom: no console button; by API call before the training). It signs in and
      guards the environment like the other scripts (UAT by default; production only with `-Production` and
      `-ExerciseId`, and never with UAT's secret). It prints the exercise, the scenario time and the wall clock, and each
      item's scenario and wall-clock publish time; `-WhatIf` stops there. It refuses, with the fix, an unstarted clock
      and a start whose warning has under ten minutes of its hour left; a second run says ALREADY LOADED and changes
      nothing; a storm with a draft or retracted item is HELD (exit 1: reset first), except a draft an earlier load
      created but never scheduled (version 1, no scheduled time), which a load completes, as the server does. With no
      start it sends the planned minute; a load the server laid out from another start (an archived item holds an
      older one) exits 1. `-WarningInMinutes N` sets the start so the warning lands N minutes after the load.
- [x] The reset's NEXT line prints the loader command for this run's host, with `-Production`, `-ExerciseId` and
      production's app on a production host (`scripts/prod/Invoke-DemoReset.ps1` runs this reset).
- [x] A start in the past, proved locally: the overdue items publish at once (the scheduler's next tick), stamped with
      the scenario time of the load, never earlier, and keep their intended scheduled, effective and expiry times; the
      watch raises its advisory alert and posts; the warning, when it comes, replaces it with the emergency alert.
- [x] A reset that passes ends with a second NEXT line: the storm was unscheduled and freed, so load it after the
      reset with `Add-SampleStorm.ps1 -WarningInMinutes N`, then run the pre-flight again.
- [x] README-seed.md, *The sample storm*: its times are relative to the start it is loaded with (or the scenario
      clock's now), not fixed dates, and the 12 Jan order: last reset, starter stories, load the storm about ten
      minutes before the demo with `-WarningInMinutes 30` (the warning about 20 minutes in), the pre-flight, go-live.

## Out of Scope

Any API change (18 owns the reset route). Load-test setup (post-demo-feedback/01).

## Technical Notes

Pester tests beside the scripts (`*.Tests.ps1`, same style as `Seed-DemoContent.Tests.ps1`), mocking
`Invoke-PulseApi` / `Invoke-RestMethod`. Scripts run on Tom's Windows box with PowerShell 7.

## Dependencies

18 deployed for step 1's route (with the fallback until then). Seed/Clear/Reset as on `main` (#519).

## Tests

`Test-DemoReady.Tests.ps1` (72 tests at first, 208 now; Pester 5, no network): a ready exercise passes all ten checks and is read-only
(only GETs besides sign-in/sign-out; sign-out also after a throw); sign-in body and `-ExerciseId`; check 1 health
down / slow wake / schema 5xx / Wave 4 `persisted` true, absent, false; check 2 engine, running, injects, freeze;
check 3 0 / 1 / 5 / 6 drafts; check 4 Fake, AzureOpenAI, cut to Fake; check 5 noise and watermark; check 6 missing
pin, personal pin; check 7 seeded item fired / missing, unknown pending item, armable msel copy, unknown spent item
(WARN), spent earlier copies; check 8 ranged GET without the token, 403, wrong content type, no video; check 9 (GET /api/clock) started and inside
the window, the window judged from the server's scenario time and not the wall clock, 13 h old (WARN), frozen (reported on
every path: WARN, or added to a FAIL), not started (7 reads 5 s apart, then FAIL with the console remedy), started during the wait, not
started on a staged exercise (WARN, one read), the route failing (404, 500, 401, bad body, no answer: FAIL, one read); check 10 edits 404 (WARN), seeded post id, pinned 404 (FAIL); the real
script's exit code (1 on FAIL, 0 on WARN only); `-Json` contents and nothing written without it; no secret, token or
SAS link in any stream (with `-Verbose -Debug`), the JSON file or `$Error`.

`Invoke-DemoReset.Tests.ps1` (50 tests at first, 113 now): order (reset route, Reset-DemoState, Clear, Seed `-RunSheet exceptMsel`,
Test-DemoReady) and each step's arguments; sign-out before step 2; stop on first failure at steps 2-5 (exit and
throw), and at step 1 on 403/500, naming the step and the steps not run; fallback on 404: marker then `-Restart` then
polling (no fixed wait), no marker when already off running, two consecutive `running` reads, `-Restart` exit not 3,
timeout, refused marker; `-WhatIf` sends no request, uses each script's preview and skips the pre-flight, and keeps
going past a failed preview; transcript file name and contents; no secret or token in any argument, transcript or
stream (live, fallback, `-WhatIf`); `.gitignore` lists `scripts/uat/logs/`; `Reset-DemoState -Restart` help (DF-28);
the real `Invoke-DemoScript` seam returns a child's exit code.

Portal on (2026-12-31): step 1e turns Portal on from the old demo set (Social, News, Weather) and sends
`enabledChannels` social, news, weather, portal; `-SkipNews` still turns Portal on and Press off; the closing NEXT line
(with and without `-SkipNews`; none on a stopped run or under `-WhatIf`). In `Test-DemoReady.Tests.ps1`: check 13 Portal
off is a FAIL (also with `-SkipNews`), its PASS names the four, and its list matches the reset's `$DemoChannels`
(parsed); check 17 with `-SkipNews` runs when News is on (PASS, and the draft WARN), is a SKIP when News is off or no
channel is on, and runs when the channels cannot be read (403, 500); without `-SkipNews` it runs even with News off.

Sample storm (2026-12-31): the ready fake has a loaded storm (forecast published, watch and warning scheduled), so a
ready exercise passes checks 14, 15 and 18 with it. Check 18: the PASS (pinned, with when each step publishes, and no
second clock read), a step due now, a due step under a frozen clock, no clock reading, none loaded (WARN, exit 0),
drafts (WARN, and check 14 still passes), an unfinished load (a version-1 draft never scheduled: WARN, load again; a
later version is held), a played-out storm (WARN; the watch out and the warning to come still PASS), a step missing, a
look-alike source (`PULSE-SAMPLE`: check 14 FAILs, check 18 finds none), a refused list (WARN; check 14 FAILs on the
same read), a request that throws and anything else that throws inside the check (WARN, one line). The exact
identity: another reference, another source or the news channel still FAILs checks 14 and 15; the storm's own alert
and post pass check 14 and any other weather alert or post FAILs; nothing is exempt when the weather list is
unreadable. Check 15 names starter stories and the storm together.

`Add-SampleStorm.Tests.ps1` (47): the guards (before any request), the exercise check, the unstarted clock, the plan
(`-WhatIf`, overdue AT ONCE, the wall-clock time, a frozen clock), the too-late start and the ten-minute margin (ten
exactly is allowed), ALREADY LOADED on the exact identity, PART LOADED (with the times of what is there), HELD (a draft
or retracted step), an unfinished load (scheduled by the POST, not held; with nothing else carrying a start it is a
fresh plan, the too-late refusal applies and a start the server took elsewhere exits 1) and NOT SCHEDULED (the server
left it a draft), the planned minute sent with no start, the POST body and answer, 409/403/400/500, a start the server
took from elsewhere, nothing created, the sign-out on every path, and no secret or token in any stream or `$Error`
(the script itself, `-Verbose -Debug`). In `Invoke-DemoReset.Tests.ps1`: the storm's NEXT line with and without
`-SkipNews` (this run's loader command), none on a stopped run or under `-WhatIf`, and the command for a production
host (`-Production`, `-ExerciseId` or a placeholder, production's app). In `Clear-DemoContent.Tests.ps1` (117): the
preview (pinned read, `-WhatIf` writes nothing), the retag (pinned, after the weather archive, in the transaction), the
manifest key, earlier-clear rows alone, `-KeepNews` still frees it, a failing retag rolls back; the restore's source
UPDATE (pinned, before the weather restore), its guard (pinned, before any write, refuses whole), no weather no
statement, an older manifest.

Gate-1 folds: M-1 a failure after step 1 sets pause tier `engine` (best effort) and prints the tier in red, or "pause
the engine from the console"; none after a step 1 failure or under `-WhatIf`. M-2 step 1 polls `/health` then
`/health/ready` first (slow wake goes on; never waking fails before any sign-in). L-1 a pinned read with no answer is a
check 10 FAIL. L-2 a review queue that is not a JSON array is FAIL "unexpected shape". L-3/L-4 help notes (one-instance
assumption; 17-without-18 keeps the marker, also in the timeout message). L-5 anchor printed in UTC. L-6 duplicate
pending copies of a seeded item WARN; check 8 prefers a pack media item (file name or alt), falls back to any.

PR #548 review (Copilot): after step 1, white noise goes off (`PUT /api/staff/noise`, checked with GET) and
`postedCount` must be still for 10 s (at most 90 s) before step 2, so an in-flight noise post lands before
Clear-DemoContent takes its cutoff; a failed write, a level that reads back on, or noise that never settles stops the
run (and pauses the engine). Test-DemoReady cannot flag noise posts in the opening feed: `GET /api/feed` has no origin
field, so check 5 adds a SKIP line with the noise post count and the last one's scenario time.

PR #548 review, round 2: `-ApiHost` is normalized once before any request in both scripts (bare host or http(s)
URL; scheme, trailing slash, path and query dropped; another scheme, user info, an invalid host or non-local plain
http refused with "Nothing was sent"), and only the bare host goes to the child scripts. Test-DemoReady adds check 11,
the exercise lifecycle (`GET /api/staff/exercise-lifecycle`, the signed-in exercise): `live` PASS, `staged` WARN
(pre-start page until StartEx), anything else FAIL.

PR #548 review, round 3: a demo pack that cannot be loaded (missing, unreadable, invalid JSON, not an object) is a
FAIL, and checks 6, 7, 9 and the edits route FAIL with it instead of skipping. The restart wait has an elapsed-time
budget on a monotonic clock (each request timeout and sleep capped to what is left; the real elapsed time reported).
`-ApiHost` refuses any `http://` (localhost included) and any explicit port, before any request: https on 443 only.

Existing `Clear-DemoContent`, `Import-Roster` and `Seed-DemoContent` suites: 483 passed, unchanged (full scripts/uat run: 605 passed).

**Manual (pending):** the live run on UAT, both scripts, Saturday 10/17 after the last merge (Tom).

### Amendment: News alerts (#1101)

- [x] `Clear-DemoContent.ps1` archives the alerts News articles raised, with the news (`-KeepNews` leaves both). The
      undo brings them back with the articles.
- [x] Check 14 fails on any active alert, whoever raised it, not only one from Weather. The sample storm's own alerts are
      still let through.
