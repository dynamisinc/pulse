# Seed-DemoContent.ps1: how to run it and how each AC is tested

Story: `docs/features/demo-polish/24-seed-script.md` (S1, #443), extended by
`docs/features/demo-feedback/S1-seed-script-update.md` (#510: exercise pins, the white-noise pool, media marking
and `-RunSheet`). The full behaviour is in the script's comment-based help:
`Get-Help scripts/uat/Seed-DemoContent.ps1 -Full`.

## Run

```powershell
pwsh scripts/uat/Seed-DemoContent.ps1 -WhatIf                              # validate + plan; no sign-in, no writes
pwsh scripts/uat/Seed-DemoContent.ps1 -StaffUsername controller1           # full run (hidden secret prompt, or $env:PULSE_STAFF_SECRET)
pwsh scripts/uat/Seed-DemoContent.ps1 -StaffUsername controller1 -RunSheet exceptMsel   # THE DEMO (DF-16): the MSEL import adds the msel items
pwsh scripts/uat/Seed-DemoContent.ps1 -RunSheet exceptMsel -WhatIf         # plan it: lists each item left for the import
pwsh scripts/uat/Seed-DemoContent.ps1 -StaffUsername controller1 -Resume   # finish a partial run on its original anchor
pwsh scripts/uat/Seed-DemoContent.ps1 -StaffUsername controller1 -ReloadFiredRunSheet   # re-arm a run sheet a rehearsal fired
```

## Demo reset: `Invoke-DemoReset.ps1` and `Test-DemoReady.ps1` (story 26, #544)

One command puts UAT into the demo's opening state, in the right order, and ends with the yes/no pre-flight:

```powershell
pwsh scripts/uat/Invoke-DemoReset.ps1 -WhatIf                                   # the plan, the scheduled items, each script's own preview; writes nothing
pwsh scripts/uat/Invoke-DemoReset.ps1                                           # THE RESET
pwsh scripts/uat/Invoke-DemoReset.ps1 -ReloadFiredRunSheet                      # after a rehearsal that fired the run sheet
pwsh scripts/uat/Invoke-DemoReset.ps1 -AllowLiveProvider                        # the demo runs the live AI on purpose (check 4)
pwsh scripts/uat/Test-DemoReady.ps1                                             # the pre-flight alone (read-only), any time
pwsh scripts/uat/Test-DemoReady.ps1 -Json                                       # ... and its results to scripts/uat/logs/demo-ready-<timestamp>.json
```

**When to run `Invoke-DemoReset`:**

- **Before every rehearsal, and after the last deploy before it.** Every merge to `main` redeploys UAT, and the
  restart stops the AI engine and forgets auto-confirm until the reset runs again.
- **On demo morning, at least 1 hour before the show** (time for a re-run, or for the restart fallback's wait).
  The day before's seed is a day old by then and would not trend (see "Why Tuesday" below).

It is safe to run twice in a row.

**What it runs, stopping at the first failure and naming the step:**

1. `POST /api/steering/runtime-state/reset` (story 18, DF-28): pause tier running, scenario clock unstarted, overlay
   none. The engine loop starts the clock again within seconds, from the time of the reset (#654). Until story 18 is deployed the route answers 404 and the script falls back to `Reset-DemoState.ps1 -Restart`,
   then polls `/health` and the pause tier until the new process answers (it marks the old process first, so
   "running" can only come from the new one) instead of waiting a fixed 8 minutes.
   Then white noise goes off (`PUT /api/staff/noise`, checked) and the script waits until no noise post has landed
   for 10 s, so `Clear-DemoContent.ps1` (which archives posts older than the moment it starts) catches every one.
   The step starts by unscheduling every scheduled item, before the clock restarts, and ends with the exercise's
   [set-up](#the-exercises-set-up-945): 1c notes the customer personas, 1d looks for scheduled items again, 1e sets
   the channels.
2. `Reset-DemoState.ps1` (engine loop re-seed, with auto-confirm, so an official post calms the AI crowd;
   `-AutoConfirmResponses:$false` turns it off). It fails if the server did not apply auto-confirm.
3. `Clear-DemoContent.ps1` (old posts, MSEL-imported run-sheet items, news articles and alerts, weather products and alerts,
   direct messages and evaluator notes archived, stale drafts vetoed).
4. `Seed-DemoContent.ps1 -RunSheet exceptMsel` (which sets pause tier `engine`, DF-38).
5. `Seed-DemoNews.ps1` (the news outlets and opening articles; see [News](#news-seed-demonewsps1)). Then 5b
   compares the customer personas with 1c.
6. `Test-DemoReady.ps1` (its check 12 is the news, 13 the channels, 15 the scheduled items, 16 the customer
   personas, 17 Portal's starter stories, and its Auto-confirm line passes on step 2's word; see below).

When every step passes, the closing **NEXT** line says what Portal's starter stories need: step 3 archived them,
so a controller or planner adds them again in Portal set-up (**Add starter stories**) before go-live (see
[the set-up](#the-exercises-set-up-945)). A second **NEXT** line says the same of the weather sample storm: step 3
archived and freed it, so for a demo that shows it, load it after the reset with `Add-SampleStorm.ps1`
([the sample storm](#the-sample-storm-weather-source-15)).

`-SkipNews` leaves news out: step 1e leaves the News channel as it is (and still turns Portal on), step 3 gets
`-KeepNews`, step 5 is not run, step 6 gets `-SkipNews` (so check 12 is skipped, and check 17 too when News is off:
Portal's Top Stories are news articles and show only while News is on).

### The exercise's set-up (#945)

- **Channels (1e, check 13):** exactly Social, News, Weather and Portal; Press off. If they are right already,
  nothing is written. If not, the change needs a **planner** of the exercise: `-PlannerUsername` (default
  `planner1`), whose secret comes from `PULSE_PLANNER_SECRET` or, through your `az login`, the App Setting. The API
  replaces every exercise setting at once, so the script sends all of them back as it read them and then checks them.
- **Scheduled items (1 and 1d, check 15):** any item still `scheduled`, on any channel, goes back to draft and is named in
  the output. Otherwise it would publish itself during the demo. Unscheduled News and Weather items are then archived
  by step 3; Press releases stay as drafts. Nothing is deleted. A press release's embargo is lifted
  this way without the Press Room's own "embargo cancelled" audit entry. Portal has no items of its own; its
  starter stories are news articles (next bullet). Only the demo exercise's items are touched: the staff session
  reaches no other exercise. **`-WhatIf` lists them** (channel, kind, headline and scheduled scenario time) and
  changes nothing: it waits for the API and its database as step 1 does, signs in as the controller, reads the list
  once and signs out, so it needs the same staff secret as the reset. The demo seeds schedule nothing, so check 15
  fails on any scheduled item except a Portal starter story, which is scheduled on purpose.
- **Portal starter stories (1 and 3, check 17): seed them again after each reset.** Portal set-up (**Add starter
  stories**, `POST /api/portal/filler/seed`) adds news articles marked `pulse-filler-v1`: the first few published, the
  rest scheduled an hour apart from the clock at that time. A reset takes them away with the rest of the rehearsal:
  step 1 puts the scheduled ones back to draft and step 3 archives every news article. The seed counts an archived
  starter story as already seeded, so step 3 also **frees** every archived one of the exercise (its source becomes
  `pulse-filler-v1@<archive time>`); the next **Add starter stories** then adds a fresh set, timed from the clock
  then. `Clear-DemoContent.ps1 -WhatIf` lists them. Checked on a local database: seed, reset, seed, reset, seed, 14
  created each time. So after the last reset before the demo, run Portal set-up's seed once more; check 17 counts
  them (published, scheduled and the next one's scenario time, draft, retracted if any), with a WARN when there are
  none, when none is published or scheduled, or when one is a draft. **In the reset's own step 6 check 17 is always a WARN (none)**, because step 3 has just archived them.
  Portal is on after a reset, so until then its Top Stories show only the news pack's articles. The reset's closing
  **NEXT** line says so: seed, then run `Test-DemoReady.ps1` again. With `-SkipNews` step 3 keeps news, and step 1's unscheduled ones stay drafts (the seed does not schedule
  an item again once it was changed, and deleting one in the console archives it without freeing it): reset without
  `-SkipNews`, then seed. With `-SkipNews`, check 17 runs only when News is on, because Portal shows them only then. The clear's
  undo puts a restored starter story's source back. If a newer set holds the same stories by then (live, or deleted in
  the console), the whole restore is refused, whatever the live-news guard would say, and changes nothing: restore with
  `-KeepNews`, or clear first and then restore.
- **Ready-made scenarios (Load a ready scenario): don't reset an exercise built from one.** A ready pack loads only
  while the exercise is in Build or Staged. The reset archives its stories and opening posts, and a live exercise
  has no way to load them again, so the reset would leave that exercise without them.
- **Weather leftovers (step 3, check 14):** every weather product and weather alert of the exercise is archived.
  **Prepared weather drafts go too:** nothing in the data tells them from test ones. `Clear-DemoContent.ps1 -WhatIf`
  lists them by name, and the undo command brings them back. A run-sheet item that publishes an archived product
  would fail if fired. The API's sample storm is archived with the rest and **freed** so it can be loaded again
  ([below](#the-sample-storm-weather-source-15)). Alerts raised by hand or by Press are not cleared; check 14 fails on any alert still active, and names it.
- **Direct messages (step 3):** every direct message of the exercise sent before the clear is archived
  (`DmMessages.DeletedAt`, nothing deleted). Its conversation and read markers stay; a conversation with no live
  message left is not listed, and comes back with the show's first message in it. `-WhatIf` counts them; the
  undo command brings them back. DMs are archived only once the DirectMessages migration is on the target: without
  the `DmMessages` table the clear reports 0 direct messages and says why, and a restore skips them with a warning.
  That restore still ends with exit code 0, because everything else it holds is restored and committed (unlike a
  refused news restore, which ends with 2).
- **Evaluator notes (step 3):** every evaluator note of the exercise written before the clear is archived
  (`EvaluatorNotes.DeletedAt`, nothing deleted), so a rehearsal's observations do not carry into the show's
  evaluation. The app has no note delete, so the reset is the only thing that archives one; the undo brings back
  only that clear's notes (by its stamp), not an earlier clear's. `-WhatIf` counts them, with the ones kept (written since). Until the evaluator-notes migration is
  on the target there is no `EvaluatorNotes` table: the clear reports 0 evaluator notes and says why, and a restore
  skips them with a warning (exit code 0), as for direct messages.
- **Weather zones (check 14):** kept by the reset. If there is none, a **controller** adds one, once: sign in at
  `/staff/login`, open **Weather Zones** (`/staff/weather-zones`), add a zone (a name and a kind) and save.
- **The weather sample storm (step 3, check 18):** see the next section.
- **Customer personas (1c, 5b, check 16):** a persona someone made in the staff console carries `createdByStaff`; the
  seeds, the roster and the ops routes never set it. The reset does not change them: it stops at 1c if one has a
  handle the demo pack seeds (as `Seed-DemoContent.ps1` does on its own; `-WhatIf` does not read the personas, so before the first reset
  of another exercise compare its check 16 list with the handles in `docs/demo/pack/pack.json`, and
  with the retired `FulcoEM` and `Newsline7`), and it compares each one, and the accounts
  bound to it, before and after, and stops if anything differs. The values before are saved in
  `scripts/uat/logs/personas-before-<timestamp>.json` (git-ignored). A **seeded** persona that staff edited is not
  covered: the seed puts the pack's values back. **`createdByStaff` cannot tell a
  customer's persona from a test one made in the same console**, so read the list check 16 prints.
- **Auto-confirm:** no route reports it, so the pre-flight cannot read it. The proof is step 2's
  `[PASS] Official posts — auto-confirm ON`; step 2 stops the run if the server did not apply it. In the reset's own
  step 6 the pre-flight's Auto-confirm line is therefore a `PASS` that names step 2 as its evidence. The pre-flight run
  on its own shows it as a `SKIP`. A restart or a deploy after the reset turns auto-confirm off: run the reset again.

### The sample storm (weather-source 15)

`POST /api/weather/seed-sample-timeline` lays out a scripted storm as three weather products (`ExternalSource`
`pulse-sample`): a **forecast** at its start, a Severe Thunderstorm **Watch** two scenario hours later (it raises an
advisory alert and posts from the weather desk's account) and the **Warning** that replaces it an hour after that (an
emergency alert). The load reuses the exercise's weather zone, or adds `kestrel-county` when there is none, and needs an
enabled weather outlet (otherwise `409`).

**Its times are relative, not fixed dates.** They are counted from the start the load is given
(`startScenarioTime`), or, with no start, from the scenario clock's now at the moment of the load. After a reset the
scenario clock runs with the wall clock, from the time of the reset, so "scenario time" during the demo is the time
of day (shown in the exercise's time zone). Freezing the world stops it, and the storm waits with it.

**The reset takes it away.** Step 1 puts a scheduled watch or warning back to draft (a draft never goes out) and step
3 archives the storm and **frees** it: the load counts an archived item as already loaded, so the clear retags every
archived storm item's source to `pulse-sample@<its archive time, UTC>`, in the same transaction. The next load then lays
out a fresh storm. Only archived rows of this exercise, on the weather channel, whose source is exactly `pulse-sample`.
`Clear-DemoContent.ps1 -WhatIf` lists them. The undo puts a restored item's source back; if a storm loaded since
that clear holds the same item (live, or deleted in the console), the **whole** restore is refused before any write:
clear first (it archives and frees the newer storm), then restore. A load creates nothing while a storm is in place,
so to move a loaded storm's times, reset (or clear) and load again.

**Load it with `Add-SampleStorm.ps1`** (no console button, by Tom's decision). It signs in like the other scripts
here (`PULSE_STAFF_SECRET`, or the App Setting through your `az login`; nothing is printed or logged), runs against UAT
by default, and refuses a production-looking host unless `-Production` and `-ExerciseId` are given. It prints the
exercise, the scenario time now and the wall clock, then each item's scenario time and the wall-clock time it will
publish, before it sends anything; `-WhatIf` stops there. It refuses (and says how to fix it) when the scenario clock is
not started, and when the warning's hour would be over or have under ten minutes left (the server would leave the
warning out, or its alert would barely show). A second run says **ALREADY LOADED** and changes nothing. A storm whose
items are drafts or retracted (a reset that stopped after step 1, or one unscheduled in the console) is **HELD**: it
would never go out, so the loader changes nothing, exits 1 and says to reset. A draft an earlier load created but never
scheduled (it stopped part way) is not held: loading again schedules it, and check 18 says so (if the server still
cannot schedule it, the loader says NOT SCHEDULED and exits 1: reset). With no start given it sends the planned
minute, so the storm is laid out exactly as printed. If the server lays the storm out from another start than the one
printed (a storm item deleted in the console after the reset still holds its old start), it says so in red and exits 1:
run the reset, then load again. Give the timing one of two ways:

- `-WarningInMinutes N`: the warning publishes N minutes after the load (1 to 1440). The start is then N minutes from
  now, less three hours.
- `-StartScenarioTime <ISO with offset>`, e.g. `2027-01-12T08:30:00-06:00`: the forecast's time; the watch is two
  hours later and the warning three. With neither, the start is now on the scenario clock (the watch two hours away).

**A start in the past is how the storm fits a one-hour demo.** Proved locally on a scratch database: items whose times
have passed **publish at once**, on the scheduler's next tick (a few seconds). The scheduler stamps them with the
scenario time of the load, never earlier, so the feed and the weather page show them as just issued. Each keeps its intended
scheduled time and its effective and expiry times (the watch is valid four hours from its own time, the warning one).
The watch raises its **advisory** alert and the weather desk posts it at once. When the warning's time comes it
publishes, and the alert bar moves from the watch's advisory to the warning's **emergency** alert. Nothing is refused
or left unpublished, except a warning whose hour is over or has under ten minutes left: the loader refuses that start. While the world is
**frozen** nothing publishes, overdue or not; the loader and check 18 say so.

**For 12 Jan (America/Chicago): the warning about 20 minutes into the demo.** Load it about ten minutes before the
demo starts, after the last reset:

1. Run the last reset (`Invoke-DemoReset.ps1`). It ends with the NEXT lines.
2. Add Portal's starter stories (Portal set-up, **Add starter stories**).
3. At about 09:50 CST for a 10:00 demo, preview, then load:

   ```powershell
   pwsh scripts/uat/Add-SampleStorm.ps1 -WarningInMinutes 30 -WhatIf
   pwsh scripts/uat/Add-SampleStorm.ps1 -WarningInMinutes 30
   ```

   That is UAT, the loader's default. **On production** (after `scripts/prod/Invoke-DemoReset.ps1`), use the command
   the reset's NEXT line prints: it names this run's `-ApiHost` and adds `-Production -ExerciseId <the demo exercise>`
   and production's `-Subscription`, `-ResourceGroup` and `-WebAppName`. Without them the loader goes to UAT (and refuses
   a production host). Pass the same `-ApiHost` to `Test-DemoReady.ps1`.

   The start is 07:20 CST. The forecast (07:20) and the watch (09:20) are overdue, so they go out at once, and the
   watch's advisory alert is up from 09:50. The warning goes out at 10:20, about 20 minutes into the demo, and its
   emergency alert replaces the watch's. Loading later or earlier than 09:50? Keep the warning at 10:20 by changing N
   (the -WhatIf shows the wall-clock time), or give `-StartScenarioTime 2027-01-12T07:20:00-06:00` instead.
4. Run `Test-DemoReady.ps1` again. Check 18 lists the forecast and the watch (published) and the warning (scheduled,
   with the scenario minutes until it publishes). Checks 14 and 15 let through exactly the storm's three items (source
   `pulse-sample`), its own alerts and the desk's post; any other weather product, alert, post or scheduled item still
   FAILs. Once the warning is out the storm has played out, and check 18 WARNs: a storm left from a rehearsal is not
   ready for the demo.

A freeze stops the scenario clock and the warning waits with it (it goes out that much later in wall-clock time).
Do not reset after loading it: the reset takes the storm away, and it has to be loaded again.

**A second demo exercise** gets the same reset with its own `-ApiHost` (every script resolves its exercise from the
host). Add `-ExerciseId <guid>`: if the host is bound to another exercise, the run (and its `-WhatIf`) stops before it does
anything. A `-WhatIf` with `-ExerciseId` also stops before any preview when the API does not wake, since it cannot
check the exercise. `Invoke-DemoReset.ps1` needs PowerShell 7.4 or later.

The transcript goes to `scripts/uat/logs/demo-reset-<yyyyMMdd-HHmmss>.log` (git-ignored). No secret is ever passed on a
command line or written to the log: step 1 and the pre-flight read the staff secret from `PULSE_STAFF_SECRET` or the
App Setting (through your `az login`), and each seed (steps 4 and 5) asks for it with a hidden prompt when
`PULSE_STAFF_SECRET` is not set; answer it in the same window. Needs `az login` and the SQL firewall rule (for `Clear-DemoContent.ps1`).

**After story 18 an App Service restart no longer clears the pause tier or the scenario clock (DF-28).** They are
persisted per exercise and come back on start, so a world left FROZEN stays frozen across a restart. The clean slate
is the runtime reset (step 1); `Reset-DemoState.ps1 -Restart` only clears the in-memory engine state (loop
registration, storylines, autonomy, kill switch).

**Expected `Test-DemoReady` output** on a ready exercise (exit 0). Any `FAIL` exits 1 and says what to do. `WARN`
lines do not block: before Wave 4 is deployed, "Wave 4 schema" and the edits route are `WARN`, and check 11 is
`WARN` when the exercise is `staged` (participants see the pre-start page until StartEx; the demo may start staged).
Any other lifecycle state than `live` or `staged` (paused, completed, archived, build) fails. `-ApiHost` takes a bare
host or an https URL; both scripts reduce it to the bare host before any request and pass only that on. `http://`
(localhost included) and an explicit port are refused: the UAT scripts use https on 443 only. A demo pack that
cannot be loaded fails the pre-flight, with the pins, run-sheet, anchor and edits checks.

**End locked (#941).** Check 11 also reports `End locked`: it FAILS unless the API says End is turned off for the
exercise. An ended exercise cannot be reopened, so the demo exercise's id must be in the API setting
`Lifecycle__EndLockedExerciseIds` (`endLockedExerciseIds` in `infrastructure/parameters/uat.bicepparam`, comma-separated).
Changing that setting restarts the API, which drops every exercise's in-memory engine state: change it at a quiet time,
then run the reset.

**Check 4 and the live AI.** By default check 4 expects the Fake provider (DF-38) and FAILS on a live one. When the
demo runs the live AI on purpose (as on 10/20, AzureOpenAI), pass `-AllowLiveProvider` to `Test-DemoReady.ps1`, or to
`Invoke-DemoReset.ps1`, which hands it to its step 6. Check 4 then PASSES on a live provider (AzureOpenAI or ClaudeFoundry), and WARNS if a live
provider is configured but generation has been cut to Fake (the kill switch), because the live AI would not answer.

```text
Pulse demo pre-flight (read-only) — https://app-pulse-api-uat-dynamis.azurewebsites.net
  [PASS] 1. API health — expected /health and /health/ready 200; got both, the database answering after 41 s (...)
  [PASS] 1. Schema matches code — expected /api/exercise-context 200; got 200, exercise 'Kestrel ...' (...), status live
  [PASS] 2. Pause tier — expected engine (DF-38); got engine
  [PASS] 1. Wave 4 schema — expected migration DemoFeedbackWave4RuntimeAndEdits (story 17); deployed: ... persisted = true
  [PASS] 3. Engine review queue — expected 0 pending drafts; got 0
  [PASS] 4. Generation provider — expected Fake (DF-38); got Fake
  [PASS] 5. White noise — expected off; got off (pool ...)
  [PASS] 5. Media marking — expected watermarkEnabled on; got on
  [SKIP] 5. Noise posts in the opening feed — expected none newer than the seed anchor; the feed does not expose a post's origin, ...
  [PASS] 6. Exercise pins — expected p09, p10 pinned for everyone; got all 2
  [PASS] 7. Run sheet — expected the 7 seeded items pending and no MSEL-imported item (DF-16); got all 7 pending, ...
  [PASS] 8. Media (image) — expected 200 with image/*; got 206 image/jpeg from <storage host> (SAS reachable)
  [PASS] 8. Media (video) — expected 200 with video/*; got 206 video/mp4 from <storage host> (SAS reachable)
  [PASS] 9. Scenario clock — expected a minute inside the pack's window (0 to 720 after the seed anchor ...); got minute 4 (...)
  [PASS] 10. Route /api/feed/pinned — expected an answer, not 404; got 200
  [PASS] 10. Route /api/posts/{id}/edits — expected an answer, not 404; got 200 for seeded post p10
  [PASS] 11. Exercise lifecycle — expected live; got live
  [PASS] 11. End locked — expected End turned off; it is
  ... (12: the news, see below)
  [PASS] 13. Channels — expected exactly social, news, weather, portal; got social, portal, news, weather
  [PASS] 14. Weather zones — expected at least one; got 1: Kestrel County
  [PASS] 14. Weather products — expected none left over; got none (the sample storm's 3 item(s) are loaded on purpose: check 18)
  [PASS] 14. Active alerts — expected no active alert; got none (the sample storm's own 1 alert(s) are up on purpose: check 18)
  [PASS] 14. Weather posts — expected no post by the weather outlet in the feed; got none (the sample storm's own 1 post(s) are on purpose: check 18)
  [PASS] 15. Scheduled items — expected none on any channel; got none (10 Portal starter stories are scheduled on purpose: check 17; 1 sample storm item(s) scheduled on purpose: check 18)
  [PASS] 16. Customer personas — expected the personas staff made for the customer; got 2: @SampleAgency, @SampleOutlet. ...
  [PASS] 17. Starter stories — expected the Portal starter stories (Portal set-up, close to go-live); got 14: 4 published, 10 scheduled (the next at scenario time ...), 0 draft
  [PASS] 18. Sample storm — expected the sample storm, for a demo that shows it (forecast, watch +2 h, warning +3 h); got forecast published at scenario time 2027-01-12 15:50 UTC, watch published at scenario time 2027-01-12 15:50 UTC, warning scheduled at scenario time 2027-01-12 16:20 UTC, publishes in 28 scenario min
  [SKIP] 4. Auto-confirm — expected on, so an official post calms the crowd; no route reports it. ...
Signed out.

READY — 34 checks, 0 warning(s), 2 skipped.
```

That is the pre-flight run on its own. In the reset's step 6 the last check line reads
`[PASS] 4. Auto-confirm — expected on, ...; got on: Invoke-DemoReset.ps1's step 2 saw the server apply it in this run ...`,
and the summary counts one skip fewer; checks 17 and 18 are WARNs there (step 3 has just archived the starter
stories and the sample storm), so add them, load it, and run the pre-flight again. Check 18 is never a FAIL: a demo
need not show the storm.

What the API cannot show, and how the pre-flight copes (its help has the detail):

- **Applied migrations** have no route. Check 1 reads story 17's contract instead: the pause tier carries `persisted`
  once 17 is deployed (WARN before).
- **An item's Inject # (`ExternalRef`)** is not in `GET /api/injects`. Check 7 tells items apart by title: a pending
  or held item that is not a seeded pack item fails (an import, a seeded copy of an msel item, or a console item); a
  spent one warns. `Clear-DemoContent.ps1 -WhatIf` lists the imported items by Inject #.
- **The seed's anchor** has no route. Check 9 reads it from the feed (a pack post's scenario time plus its minutes
  before the anchor). The server's scenario clock does have one, `GET /api/clock` (started, frozen and the scenario
  time; the participant app runs on it), so check 9 FAILS when the clock is not started, WARNS when it is frozen, and
  warns when the server's scenario time is outside 0 to 720 minutes after the anchor (Trending's 12 hours). After a
  reset the engine loop starts the clock within seconds, so an unstarted clock is read again every 5 s (30 s of
  waiting) before the FAIL. If it stays unstarted, a controller starts it from the console's pause pill: **Freeze
  world** (confirm), then **Pause engine** and **Change**. A Freeze starts an unstarted clock and leaving Freeze runs
  it; ending on Pause engine keeps check 2's tier. (**Resume** runs the clock too, but it sets the pause tier to
  running, which check 2 fails, and it may start the AI engine writing again (since #1128 the popover says what
  Resume does to the engine): choose **Pause engine** afterwards.) The server refuses a Freeze unless the exercise is live. On a **staged** exercise the clock does not
  run until StartEx, which starts it, so there an unstarted clock is a WARN: run the pre-flight again after StartEx.

Tests: `Invoke-Pester scripts/uat/Test-DemoReady.Tests.ps1, scripts/uat/Invoke-DemoReset.Tests.ps1, scripts/uat/Add-SampleStorm.Tests.ps1 -Output Detailed`
(no network).

## Demo week (Mon 10/19 rehearsal, Tue 10/20 demo)

**The demo command line** (DF-16), on both days:

```powershell
pwsh scripts/uat/Seed-DemoContent.ps1 -StaffUsername controller1 -RunSheet exceptMsel
```

`-RunSheet exceptMsel` loads every run-sheet item except the ones with an `msel` ref. The on-stage import (the
run sheet's Import button, with the Kestrel run sheet rendered as a Cadence MSEL, C2) adds those, so nothing is
loaded twice. Bursts, and any single post a seeded item replies to, stay seeded: an MSEL row becomes one single
post and cannot reply to anything. Every run also pins the pack's `pins` for everyone, replaces the white-noise
pool with the pack's `noise`, leaves white noise **off** (turn it up on stage with the console's knob), and makes
sure media marking (`watermarkEnabled`) is on.

**Order ("Fire next").** The seed loads its items in pack order, each at the end of the queue. The on-stage import
does not append: it places each item it creates just before the first pending item with a later planned minute
(DF-22, story 16). So after the import the queue reads in pack order again, **as long as every seeded item has a
`plannedMinute`**: the import cannot place its items around one without it, and the plan warns about such an
item when an `exceptMsel` run leaves msel items out. The self-check checks the seeded items' order; the imported
ones arrive later, on stage.

**Monday, rehearsal.** `Clear-DemoContent.ps1` first if an earlier rehearsal imported the MSEL into this exercise
(otherwise Monday's import creates nothing), then `Reset-DemoState.ps1`, then the demo command line. Rehearsing the
import on this exercise is fine: Tuesday's `Clear-DemoContent.ps1` archives what it created.

**Tuesday morning, at least 1 hour before the demo** (time for a re-run, or for `-Restart`'s 8-minute wait):

1. `pwsh scripts/uat/Clear-DemoContent.ps1` (try `-WhatIf` first). It archives Monday's posts (Monday's pins and
   noise posts go with them), and every run-sheet item an MSEL import created, fired or not, so the on-stage
   import of the Kestrel MSEL creates all of them fresh. It lists their Inject #s before writing. Items this
   seed loaded, or that were written in the console, have no Inject # and are not touched. An open console in a visible tab drops the archived items
   within about 3 s (it polls the run sheet); a background tab does once it is brought to the front.
   An imported item publishing a post at that very moment is left alone and named: run the script again a few
   seconds later. If it says **claim stuck** (older than 60 s), Release or Retry that item in the console (a
   firing one settles by itself once PAUSE INJECTS and FREEZE are off), then run the script again.
   The script prints a `-RestoreManifest` command that puts everything back, on the same database only. An
   imported item whose Inject # a newer import holds by then stays archived (it says which), and a restored item
   that was firing publishes its remaining posts at once unless PAUSE INJECTS or FREEZE is on.
   After this step, check the MSEL with the import's **Preview** only: a real import before the show leaves the
   on-stage import nothing to create. If that happened, run steps 1 to 4 again.
2. `pwsh scripts/uat/Reset-DemoState.ps1`.
3. If the rehearsal fired seeded items, first **Skip the leftover unfired seeded items** in the console. Then run
   the demo command line with `-ReloadFiredRunSheet`, or without it if nothing was fired.
   The seed posts the opening feed again under new ids, anchored at now, and pins the new copies. A run-sheet
   item kept from Monday whose reply pointed at one of Monday's (now archived) posts is **re-pointed in place**
   (`PUT /api/injects/{id}`: same item, same place in the queue, console edits kept). A reply a controller
   re-targeted to another live post is left alone. The self-check confirms "every run-sheet reply points at a
   live post", and every self-check line must be ✅ (➖ lines are informational: the items left for the import,
   for example).
4. Open the participant app and check that Trending shows `#WaterIssues` and the Pinned tab opens on the pins.

**Never run `-RunSheet all` after the on-stage import.** It would load the msel items as well. The queue does not
show an item's Inject #, so the seed cannot tell an imported item from its own: it adopts one only when kind, title,
persona and text all match, and otherwise adds a second copy. The plan warns when an msel item an earlier run
recorded is still armable while `exceptMsel` leaves it for the import.

**Why Tuesday.** The participant app's scenario "now" is the server's scenario clock (`GET /api/clock`, kept in step
by `core/clock/serverClockSync.ts`), which runs with the wall clock and which the reset restarts at the time of the
reset; Trending counts only the last 12 hours (`features/social/explore/trending.ts`). A Monday seed is about 24
hours old by Tuesday's demo: none of it would trend.

**Hazard: never leave the world FROZEN overnight.** A frozen server clock falls behind, so Tuesday's run-sheet
fires and engine posts would be stamped in the past and never trend. The seed warns when it finds the world
frozen. If it happened, run `pwsh scripts/uat/Invoke-DemoReset.ps1`: its runtime reset clears the tier and the clock.
(Before story 18, a restart did that: `pwsh scripts/uat/Reset-DemoState.ps1 -Restart`, wait about 8 minutes because
the old process keeps serving, then `Reset-DemoState.ps1` without `-Restart`, then the seed. After story 18 a restart
keeps the frozen tier and clock, DF-28.)

## Rehearsals and re-runs

Run-of-show: `Clear-DemoContent.ps1` (**required** after a rehearsal that imported the MSEL, so the show's import
creates its items; optional otherwise), then `Reset-DemoState.ps1`, then this script. **After a
rehearsal that fired the run sheet: add `-ReloadFiredRunSheet`.** Firing spends an item: the console cannot
fire it again, the server will not delete a fired item, and neither reset script touches an item this script
seeded (`Clear-DemoContent.ps1` archives only the items an MSEL import created, the ones with an Inject #). A
plain run reports each spent item (fired, firing, skipped, failed, or a burst held part-way) in the plan, and
its self-check fails (❌) naming the switch. With `-ReloadFiredRunSheet` each spent item gets a fresh copy
(pending, at the end of the queue); the manifest records the new id and keeps the old one as `superseded`, so it
is never adopted again. The script never fires, deletes or reorders an old item, so the old ones stay visible in
the console: the run sheet's status filter **Open** (pending, held, firing, failed) hides the fired and skipped
ones. Old copies that are **failed** or **held part-way** stay visible under Open, next to the fresh ones, so
delete those old copies in the console (both can be deleted; a fired one cannot), and Open then shows only the
fresh run sheet. An item still **firing** (a burst releasing its posts, or suspended by PAUSE INJECTS or FREEZE)
is refused and nothing is written: wait for it to finish, or Hold it in the console, then run again.

**After a PARTIAL rehearsal** (some items fired, the rest still pending): first **Skip the remaining items in the
console**, then run with `-ReloadFiredRunSheet`. A fresh copy always lands at the end of the queue and the script
never reorders, so reloading only the fired items would put them behind the untouched later ones, and "Fire next"
would open on a mid-storyline beat. Skipping the rest first makes them spent too, so the whole sheet reloads in
pack order. The plan warns about this case, and the self-check fails (❌) when the armable items are not in pack
order in the queue. Dragging them into order in the console also fixes it.

If a run stops while loading the run sheet (for example an uncertain create), wait about a minute and run the
same command again. `-Resume` is not needed then, because the posts are all in.

If a run stops while uploading media because an upload got no clear answer (no response, a 408 or 5xx, or an
unreadable answer), the file was not sent again. The run first looked in the media library for the asset that
upload stored and did not find it. Wait about a minute and run the same command again. The manifest marks the
file "pending", so the next run looks again before it uploads. It adopts the stored asset if it is there now,
and uploads the file only if it is not. That asset has the same kind, name and bytes, and was not in the
library before the upload. A run interrupted mid-upload leaves the same mark.

The run sheet is loaded, not exported. Each `runSheet.items` entry in the pack becomes a pending item in the
console's inject queue through `POST /api/injects` (inject-queue 06's frozen `InjectItemWrite`). There is no
file to import: the items appear in the controller console's run-sheet panel, and nothing is fired. The
manifest maps each item key to its item id, so a re-run skips items still in the queue, creates again an item
deleted in the console, and never duplicates one. Pack shape (`docs/demo/pack/schema/pack.schema.json`):

```jsonc
"runSheet": { "items": [
  { "key": "i01", "kind": "post", "title": "…", "notes": "…", "plannedMinute": 5, "assignee": "me",
    "posts": [{ "persona": "Newsline7", "text": "…", "media": [{ "ref": "harbor-photo" }],
                "replyTo": { "postKey": "p02" }, "engagementBaseline": { "like": 20 } }] },
  { "key": "i02", "kind": "burst", "title": "…", "burstWindowSeconds": 60, "assignee": "Eve Evaluator",
    "posts": [{ "persona": "mvega_fh", "text": "…" },
              { "persona": "Newsline7", "text": "…", "replyTo": { "sequence": 1 } },               // an earlier post of this item
              { "persona": "FulcoEM", "text": "…", "replyTo": { "item": "i01", "sequence": 1 } }] }  // a post of an EARLIER item
] }
```

## News: `Seed-DemoNews.ps1`

The news channel's demo content: the two skinned outlets (**Metro Desk 9**, skin `newsline7`; **The
Courier-Ledger**, skin `courier-ledger`) and nine opening articles in the Fairhaven boil-water storyline, from
[`docs/demo/pack/news-pack.json`](../../docs/demo/pack/news-pack.json) (`pulse.demonewspack.v1`). Change the
articles **there**, never by editing UAT. The full behaviour is in `Get-Help scripts/uat/Seed-DemoNews.ps1 -Full`.

| Key | Outlet / section | What it is for |
|---|---|---|
| `n01` | Courier-Ledger / Local | The Courier-Ledger's **featured lead** (rank 1): the advisory explainer |
| `n02` | Metro Desk 9 / Traffic | Plain: the Elm Street closure |
| `n03` | Courier-Ledger / Government | Published, then **corrected** (four jugs becomes two): shows a Correction note |
| `n04` | Metro Desk 9 / Weather | Plain |
| `n05` | Courier-Ledger / Business | Plain |
| `n06` | Metro Desk 9 / Community | Published, then **retracted** (it repeated the lookalike's $5 claim): shows the retraction notice |
| `n07` | Courier-Ledger / Opinion | Plain: the editorial on the lookalike account |
| `n08` | Metro Desk 9 / Local | Metro Desk 9's **featured lead** (rank 2), with **breaking text**: crews isolate the break. The banner shows on the Metro Desk 9 home and on the article page |
| `n09` | Metro Desk 9 / Local | Published, then **updated**: pressure returning, shows an Updated time |

The articles describe the **opening state** only. The on-stage beats (the Mill Road break, the "do NOT boil" post)
are not in them. They read consistently in any order: the main is isolated (`n08`) and only the later story
(`n09`'s update) looks back on that.

### 1. Turn the news channel on (by a planner)

News is off for an exercise until someone enables it, and **only a planner can**: the save is
`PUT /api/staff/exercise-settings`, which answers 403 to a controller or an evaluator. `controller1` cannot do it.
`Invoke-DemoReset.ps1` does it with the planner's login (step 1e, above). By hand:

1. Sign in at `https://pulse-uat.cobrasoftware.com/staff/login` as a **planner** of the demo exercise.
2. Open **Exercise Settings** (`/staff/plan`), section **Channels**.
3. Under **Enabled channels**, tick **News**. Leave the others as they are.
4. **Save**.

It stays on across resets. Until it is on, participants see no News and every news page answers 404; staff can
still read and write news, so the seed works either way and only warns. `Test-DemoReady.ps1` check 12 fails
until it is on.

If the demo exercise has no planner login yet, add one first: an org admin invites the person (**People**, then
**Invite person**) and assigns them as a planner of the demo exercise. See "Adding staff" in
[`docs/OPERATE.md`](../../docs/OPERATE.md#adding-staff-invite-575b).

### 2. Seed

```powershell
pwsh scripts/uat/Seed-DemoNews.ps1 -WhatIf          # checks the pack, prints the plan; NO network call, no sign-in
pwsh scripts/uat/Seed-DemoNews.ps1                  # the seed, as controller1 (hidden secret prompt, or $env:PULSE_STAFF_SECRET)
pwsh scripts/uat/Seed-DemoNews.ps1                  # again: writes nothing ("already in the pack's state")
```

It signs in as a **controller** (a planner or evaluator gets 403 on every write) and then:

1. creates each pack outlet that is missing (`POST /api/outlets`), enabled, paired with `@MetroDesk9` when that
   persona exists. An outlet that already exists is never edited. If one is disabled, or lacks a section an
   article needs, the run stops before writing any article and says what to fix;
2. for each article, in pack order: create the draft, publish (with empty options: **no paired social post and
   no alert**), then the pack's revision, featured rank and retraction;
3. reads every article back through the participant route.

**Idempotent and resumable.** The server makes an article's slug from its headline and the client cannot set
it, so an article is matched by **outlet + slug** (the headline's slug, or that slug with the server's `-2`,
`-3` suffix). Each run reads the server first and does only what is missing. After a failure, run the same
command again: it resumes and never writes an article twice. There is no `-Resume` switch because a re-run is
the resume. A seeded article a person retracted or scheduled is left alone and reported. A featured rank a person
changed on a seeded article is put back.

**Only its own articles.** Every draft the seed creates carries a mark the staff page never sets and that
survives later edits: `externalSource` = `pulse-demo-news` and an `externalRef` that starts with the pack key
(`n03/<id>`; staff-only fields, never shown to participants). A live item with a pack article's slug is taken
up only when it carries that mark for that key **and** still reads as the pack says (the pack's text or the
pack's revised text, compared by their words, so the server's own tidying of spaces and markup is not taken
for an edit). Otherwise the seed stops **that article** with a `FAIL`, names it, and writes nothing to it:

- an article a person wrote under the same headline is never revised, re-ranked or retracted;
- a draft the seed did not create is never published;
- a seeded article a person edited since is left as they made it.

What to do then: clear the news first (`Clear-DemoContent.ps1`, or the whole `Invoke-DemoReset.ps1`), or rename
or delete that article in `/staff/content`, and run the seed again. In the reset flow the clear runs before the
seed, so this only shows on a seed run by hand.

**Why a separate script.** `Seed-DemoContent.ps1` may only call the API paths its stories list, and its tests
compare that allowlist with the story files. News has its own routes, and its own pack, so it has its own script.

**Scenario time and the order on the page.** The server stamps a publish with the scenario clock's time when
the clock is running. With the clock stopped it uses the exercise's stored scenario time, **the same instant for
every article** (wall-clock time only when the exercise has none). After a demo reset the clock is running again by
the news step, because step 2 sets up the engine. The client cannot backdate an article. So:

- **The lead is fixed.** An outlet's page leads with its newest **featured** story, or with its newest story
  when none is featured (`news/home/homeModel.ts`). The pack features exactly one article per outlet (`n01`,
  `n08`), and the pack check refuses a pack that does not, so each page has the same lead whether or not the
  clock ran. The pre-flight checks both.
- **The order of the other stories is not.** They are listed newest first. Seeded with the clock stopped they
  all carry one time and the server breaks the tie by item id: the order is stable from one read to the next,
  but arbitrary, and different after each seed. The seed says so when it happens (`[INFO] ... tie-break`).
- **For a natural newest-first order** (pack order, the last article newest), seed while the scenario clock is
  running. `Invoke-DemoReset.ps1` does. If you seed by hand, check that the exercise is started and not frozen, and run
  `Clear-DemoContent.ps1` first if news is already there.
- Every seeded article reads as published at seed time, while the opening feed reaches back six hours. Seed
  news on the morning of the session.
- Someone who features another story in an outlet changes its lead (the newest featured one leads). The
  pre-flight then fails check 12 and says which story to unfeature.

**The breaking banner shows on the outlet home and on the article page.** The home draws the banner of its
**lead** story from that story's list row (`payload.breaking.text`; list rows carry `payload`, the same
participant-safe projection the article read has: `src/frontend/src/features/news/README.md`, "Breaking on the
home"). So the Metro Desk 9 home shows `n08`'s banner because `n08` is its lead, and the article page shows the
same text. A breaking story that is not the lead shows its banner on its own page only; the section page has no
banner by design. The pre-flight checks the text on the lead's list row and on its article read.

**Lifecycle state.** The seed works in every state a reset can meet (`staged`, `live`, `paused`). The lifecycle
gate covers a fixed list of participant routes; the staff content and outlet routes are not on it, and a staff
session passes the gate on the routes that are. Nothing needs to be checked first.

**Pack rules** (checked before anything is sent, with one line per problem): the server's own limits (headline
300, dek 600, kicker 80, byline 160, breaking text 120, known payload keys and story types); body HTML of
`p, br, strong, em, h2, h3, ul, ol, li, blockquote, cite` only, no attributes except
`<blockquote class="pull-quote">`, properly nested, on one line, 3 to 6 paragraphs (the server strips anything
else **silently**, so the pack refuses it instead; links, images and embedded posts are not allowed in the pack);
an article's section must be one of its outlet's, exact case (the section page filters on it); unique keys and
ranks; a slug of at most 70 characters that cannot be confused with another article's in the same outlet; a
correction or update needs a note; a retracted article cannot be featured. No hero image: the pack carries none.

### 3. Reset

`Invoke-DemoReset.ps1` does it all (steps 3, 5 and 6 above). By hand:

```powershell
pwsh scripts/uat/Clear-DemoContent.ps1 -WhatIf      # counts: "News articles to archive (channel news, any status): N", by status
pwsh scripts/uat/Clear-DemoContent.ps1              # archives posts, imported run-sheet items, news, weather AND DMs; prints the undo command
pwsh scripts/uat/Seed-DemoNews.ps1                  # seeds fresh copies
pwsh scripts/uat/Clear-DemoContent.ps1 -KeepNews    # the old behaviour: news is not read or written
```

The clear archives **every** news article of the demo exercise created before it started, seeded or written by a
person, whatever its status: one SQL `UPDATE` on `ContentItems`, scoped to the exercise id and `ChannelId = 'news'`,
inside the same transaction as the posts, setting `DeletedAt` and bumping `Version` as the staff page's Delete does.
Nothing is deleted. Outlets, and press and portal content, are never touched (weather is archived by its own statements, above). The restore manifest records
the count, and `-RestoreManifest` puts back exactly the rows of that run. The news alerts go in the same transaction, and so does an `UPDATE`
that frees the archived Portal starter stories (see "The exercise's set-up" above): every archived one of the exercise,
including ones archived before this run; the restore puts the source back only on the rows it un-archives.

Good to know:

- **Slugs move.** An archived article keeps its slug, so the fresh copy becomes `...-2`, then `...-3` after the
  next reset. The seed and the pre-flight follow that. A bookmarked article link from before a reset answers
  404; link to the outlet page (`/news/metro-desk-9`) in training material, not to an article.
- **Open pages.** SQL sends no live push, so a news page that was open during the clear keeps its articles until
  it is refreshed.
- **A restore will not put old news over live news.** Before it restores news, `-RestoreManifest` counts the
  news articles live in the exercise. If there are any (seeded or written since that clear), it restores the
  posts, drafts and run-sheet items as always but **not** the news, and says so: two copies of each story, with
  two leads, would be live, and the next seed would stop. To restore the news too, delete the live articles in
  `/staff/content` (retract a published one first) and run the same restore again, or pass
  `-RestoreNewsOverLive` to restore them beside the live ones. A restore that refused the news ends with
  **exit code 2** and the line `RESTORE INCOMPLETE`, so it cannot be read as a clean restore; what it did
  restore is committed.
- **News alerts are cleared too.** The alert of an article a person published with "Raise alert" is archived with
  the news, and the undo brings it back. A page that is already open keeps showing it until it is refreshed. The
  seed never raises one.
- A run-sheet item that publishes a news article is not looked for; delete it in the console if it pointed at
  an archived one.
- **The news SQL has not yet run against a real SQL Server.** It is pinned in the tests against a mock. Run
  `Clear-DemoContent.ps1 -WhatIf` first on UAT: it runs only the news `SELECT`s (counts, kept, alerts, starter stories)
  and shows them.

### 4. Check

```powershell
pwsh scripts/uat/Test-DemoReady.ps1                 # check 12 is the news
pwsh scripts/uat/Test-DemoReady.ps1 -SkipNews       # a demo without news
```

```text
  [PASS] 12. News channel — expected news enabled for participants; got enabled
  [PASS] 12. News outlets — expected 2 pack outlet(s) present and enabled (metro-desk-9, courier-ledger); got all 2
  [PASS] 12. News articles — expected at least 8 published pack article(s), each the seed's own; got 8, each with the seed's mark (8 published in all across the pack's outlets)
  [PASS] 12. News lead — expected each outlet's page to lead with its one featured pack article (metro-desk-9: n08; courier-ledger: n01); got metro-desk-9 leads with n08, with its breaking text on the page's row and on the article; courier-ledger leads with n01
  [PASS] 12. News article details — expected the pack's correction, update and breaking text on the participant read (n03, n08, n09); got n03 correction, n08 breaking, n09 update
  [PASS] 12. News retraction — expected a retraction notice, without the story, for n06; got state retracted for n06
```

Every line is read-only (`GET`). A `FAIL` says what to do: enable news as a planner, or run `Seed-DemoNews.ps1`.
"News lead" picks each outlet's lead the way the page does (the outlet's list, newest first; the first story
marked featured), so it passes or fails the same whether the clock ran during the seed or not. For a lead with
breaking text it reads the text from that list row, which is what the page draws its banner from.

**Only the seed's own articles count.** A pack article is matched by outlet and slug, and the staff item with
the same id must carry the seed's mark for that key (`externalSource` = `pulse-demo-news`, `externalRef` =
`<key>/...`; `GET /api/content-items?channel=news`, a staff-only read). An article a person wrote under a pack
headline has no mark: "News articles" then fails and names it, as the seed does. The retracted article and both
leads must carry the mark too.

### 5. Manual smoke test (about 10 minutes)

Do this once on UAT after the first seed, and again after any deploy that touches news. Use two browsers (or one
normal and one private window): a **controller** in one, a **participant** in the other. Write a throwaway
article; do not edit the seeded ones.

| # | Controller: `/staff/content` ("Channel content") | Participant should see |
|---|---|---|
| 1 | Sign in at `/staff/login` as `controller1`. Open **Channel content**. The list shows the nine seeded articles with their status (eight published, one retracted). | Sign in at `/login`. **News** is in the channel navigation. `/news/metro-desk-9` shows the Metro Desk 9 look with "Crews isolate Elm Street break" leading and its **breaking banner** ("Boil water advisory in effect for Fairhaven Zones 2, 3 and 4"); open that story: its page shows the same banner. `/news/courier-ledger` shows the newspaper look with the boil water advisory story leading. The other stories may be in any order when the seed ran with the clock stopped. |
| 2 | **New article**. Outlet **The Courier-Ledger**, Category **Local**, Headline `Smoke test: library opens a water refill table`, a Dek, a Byline name, three short paragraphs of body. **Save draft**. | Nothing yet: a draft is not on `/news/courier-ledger`. |
| 3 | **Preview**. | (Controller only.) The preview shows the article in the outlet's own look, not the staff look. |
| 4 | **Publish now**, and confirm. Leave "Raise alert" and "Post from the outlet's account" off. | The article appears in the list on `/news/courier-ledger` (within a few seconds if the page is open, or on refresh) and under its **Local** section. The boil water advisory story still leads: it is featured. The article's own page shows the headline, dek, byline and a scenario time, and no "Updated" time. |
| 5 | Change a fact in the body. **Revise**, choose **Correction**, type a note (`An earlier version gave the wrong room.`), **Publish revision**. | The article shows the new text, an **Updated** time, and a **Correction** note with your sentence and its time. (With the scenario clock stopped these times can equal the published time.) |
| 6 | Type `Refill table open until 8 PM` in **Breaking banner text**. **Revise**, choose **Update** with a short note, **Publish revision**. | The article's page shows the **breaking banner** with exactly that text. `/news/courier-ledger` shows no banner yet: there the banner is the lead story's, and your article is not the lead. |
| 7 | **Featured rank**: type `1`, **Set rank**. | Two stories are now featured on `/news/courier-ledger`, and the newest featured one leads. With the scenario clock **running**, that is your article, and its banner now shows on the outlet page too. With the clock **stopped**, both carry the same time and either may lead (with the banner only if yours does); that is expected, not a bug. |
| 8 | **Unfeature**. | The boil water advisory story leads again, whatever the clock, and the outlet page shows no banner. |
| 9 | **Retract**, type `RETRACT`, confirm. | The article page now shows **"This story is no longer available"** with a withdrawal notice and the time. The headline and body are gone. It is no longer on the outlet page or its section. |
| 10 | **Delete** the test article (so the next seed and pre-flight see only pack articles). | Its link answers the not-found page. |
| 11 | Sign out. As a **planner**, untick **News** in Exercise Settings and save; then tick it again and save. | While it is off: News leaves the navigation and `/news` answers not found. Back on: everything returns. |

If step 1 shows no **News** for the participant, the channel is not enabled (section 1). If the outlet pages are
empty, run the seed. If a step shows the default staff look on a participant page, or a wall-clock time, that is
a bug: note the page and the step.

Tests: `Invoke-Pester scripts/uat/Seed-DemoNews.Tests.ps1 -Output Detailed` (no network; an in-memory fake that
makes slugs, keeps archived slugs taken, bumps versions and answers 409 on a stale one, as the server does). The
news parts of the other scripts are in `Clear-DemoContent.Tests.ps1` (second `Describe`), `Test-DemoReady.Tests.ps1`
(`Check 12: news`) and `Invoke-DemoReset.Tests.ps1`.

## Pins, white noise, media marking and `-RunSheet` (demo-feedback S1, #510)

Pack shape (all optional; `docs/demo/pack/schema/pack.schema.json`):

```jsonc
"pins": ["p02", "p01"],                                     // post keys, pinned for everyone; the Pinned tab shows them in this order
"noise": [{ "persona": "mvega_fh", "text": "…" }],          // the white-noise pool: up to 1,000 entries, text 1–280 code points
"runSheet": { "items": [{ "key": "i03", "kind": "post", "msel": "3", … }] }   // msel: the MSEL Inject #; post items only, unique
```

| Step | Request | Rules |
|---|---|---|
| Before seeding | `PUT /api/staff/noise { level: off }`; `GET` then (only when off) `PUT /api/staff/chrome-settings` | Noise off before the first post, so a run that stops part-way still leaves it off. Media marking on before any media is posted: the PUT is a full replace with no version token, so it sends every field exactly as read with only `watermarkEnabled` changed; nothing is sent when it is already on |
| 9. Pins | `PUT /api/staff/posts/{id}/pin` per pin | The post key resolves to the id step 8 used. Last listed first, so the Pinned tab (newest pin first, DF-5) reads in pack order while the exercise clock runs. With the clock stopped, `PinService` stamps the later of the exercise's stored scenario time and the post's own, so the tab may follow the posts' own times, or its id tie-break. A post already pinned answers 204 and keeps its pin; a refused pin (a 404, a 5xx) is a ❌ |
| 10. Run sheet | as before | Only the items `-RunSheet` loads. A left-out item is never created, adopted, re-pointed, compared or self-checked, and its manifest entry stays, so the import's items are never touched. The queue is read when an item loads, or when an msel item left out has a manifest entry (never with `none`). Plan warnings: a copy of an msel item an earlier run recorded and the console could still fire (delete it before the import, unless the import created it: the queue does not show Inject #); an msel item that replies to a post (an MSEL row cannot carry the reply, so the import creates it top-level: keep in-thread replies seeded); a seeded item without a `plannedMinute` while msel items are left out (the import cannot place around it, DF-22) |
| 11. Noise pool | `PUT /api/staff/noise/pool` | `mode: replace` with the first 1,000 entries, `append` for any more; persona handles sent as ids. Each rejected entry is a warning (`noise[i] (@handle) was not loaded: <server's reason>`). A pack without `noise` leaves the server's pool alone |
| 12. After seeding | `PUT /api/staff/noise { level: off }` | On every run, `-LeaveEngineRunning` included. A run that began writing (step 5) but stops early, throws, or does not get a confirmed off here sends it once more on the way out |
| 13. Self-check | the feed read | Every pin PUT accepted and `pinnedForAll` in the feed, the pool loaded, noise off, media marking on |

Validation adds: noise handles and text (the post-text rules), pins naming pack posts, `msel` on post items only and
unique ignoring case. With `exceptMsel`, a loaded item that replies to an msel item stops the run before any request,
naming both items: its parent would not exist yet when the seed creates it.

## Test

```powershell
Invoke-Pester scripts/uat/Seed-DemoContent.Tests.ps1 -Output Detailed       # Pester 5; no network
```

Most tests run against an in-memory fake behind a mocked `Invoke-WebRequest`. The fake's `POST /api/injects`
enforces the server's own 400 rules (`InjectItemValidator`), written out in the test file independently of the
script and checked against the server's messages, and it can drop or garble a response on a chosen attempt.
Its `POST /api/media` can do the same, before or after it stores the file, and its media library keeps each
stored file's SHA-256, so a test can tell an adopted upload from a second copy. Its white-noise, pin and
chrome-settings routes follow the server's rules (`WhiteNoiseService`, `PinService`, `ChromeSettingsService`):
per-entry pool rejections and the all-rejected 400, an idempotent pin, a full-replace chrome PUT.
The "Real HTTP, no mocks" block starts a `System.Net.HttpListener` on localhost instead, so the real web cmdlet
runs: its debug stream, its error records and its redirect handling.

## Acceptance criteria → tests

| AC | Evidence (Pester `Describe` › `It`, unless noted) |
|----|----|
| **Script and safety** (parameters; anonymous exercise-context first; `{username, secret, exerciseId}` login; secret from `PULSE_STAFF_SECRET` or a hidden prompt; secret and tokens never printed, logged or written) | Secrets never leave memory › *no secret or token in any output stream, the manifest or a run-sheet request (created, adopted, stopped and resumed)*; › *the secret is sent only in the login body…*; › *a rejected secret exits 1 without echoing it*; › *refuses plain http to anything but localhost*. Real HTTP › *H-1: a full run with -Debug -Verbose…*; › *M-1: after a connection failure neither $Error nor Get-Error holds the token*; › *L-5: a redirect is never followed…* |
| **Public APIs only** (allowlisted paths, now including `/api/injects`, `/api/injects/assignees` and `/api/injects/{id}` for `PUT` only, and for #510 `/api/staff/noise`, `/api/staff/noise/pool`, `/api/staff/chrome-settings` and `/api/staff/posts/{id}/pin` for `PUT` only; no `sqlcmd` or SQL) | Public APIs only › *the script names no API path outside the allowlist*; › *the grep catches a forbidden path*; › *the script has no database client, sqlcmd or SQL*; › *its own allowlist matches the stories' list exactly (read from 24-seed-script.md and demo-feedback S1-seed-script-update.md)*; › *refuses a non-allowlisted path at runtime too* (fire and reorder stay refused; an item route takes `PUT` only). Demo feedback S1 › *Set-ExercisePins: … the pin route is PUT-only and GUID-only (never unpin)* |
| **Engine paused by default** (`{"tier":"engine"}` plus the `actingHumanId` the server requires; applied tier reported; `-LeaveEngineRunning`) | End to end › *uploads the poster first… posts carry the real request shape* (GET then one POST, with `actingHumanId`); › *-LeaveEngineRunning never touches the pause tier*. Gate-1 folds end to end › *L-6: a frozen world stays frozen*; › *L-6: a running engine is paused once and reported* |
| **Validate first, write nothing on error; -WhatIf** | Pack validation › *<Name> -> <Code>* (one case per rule, markup and every run-sheet rule included; alt is blank to either JavaScript's or .NET's trim), plus *file over the server limit*, *empty file*, *L-7: a symbolic link…*, *counts code points…*, *the JSON Schema…*, *an invalid pack exits 1 before any request*, *malformed JSON exits 1…*. End to end › *-WhatIf prints the plan, signs in to nothing and writes nothing* (each run-sheet item it would create: kind, title, post count) |
| **Media upload** (once each; poster first, then the video with `posterMediaId`; 429 → `Retry-After`; SHA-256 manifest; no re-upload; `-Resume`; an uncertain upload is looked up and adopted, never sent twice) | Manifest and idempotency › *uploads posters first…*, *second run: zero uploads and zero posts*, *re-uploads a file whose bytes changed…*, *re-uploads an asset that is gone…*, *a re-uploaded video gets a poster from the same staff user*, *manifest lives at <dir>/<exerciseId>.json…*. End to end › *seeds everything, then a second run issues zero uploads, zero posts and zero run-sheet items* (includes a 429 with `Retry-After: 7`). Retry-After › all. Media upload: an uncertain outcome… › end to end: *an uncertain upload (<Fault>) is never sent twice…* (no response, 408, 503, unreadable 201), *an uncertain VIDEO upload is adopted only with its poster…*, *an uncertain upload that did not land stops without re-sending; the next run looks first, then uploads it once*, *an upload that landed after its run stopped is adopted by the next run…*, *a VIDEO upload that landed after its run stopped: the next run keeps its poster (hidden by then)…*, *a recovery run under ANOTHER staff user finds the late video first and keeps its poster…*, *plan and run agree: when the poster's bytes changed…*, *a next run that cannot tell… sends nothing for it*, *marks the file pending… BEFORE its upload is sent*, *a 400 still stops at once…*, *the plan (-WhatIf) says when a file will be looked for first*; Find-UploadedMediaAsset (stubbed HTTP) › all (never a row held before the upload, claimed, or of another name, kind, hints, poster or bytes; the newest of two copies; a full page proves absence only when it reaches a row from before the upload; an unreadable 200 proves nothing; cannot tell → nothing sent); *Get-MediaUrlSha256 over real HTTP* (no token, size-bounded, no redirect, a stalled body cut off at the deadline) |
| **Personas and posts** (handles resolved; merge-patch; unknown handle → stop and list; chronological; `anchor − minutesBeforeAnchor`; replies after parents; baselines; idempotent) | End to end › *an unknown handle stops before any write…*; › *a failed post stops the run; … -Resume finishes on the original anchor without duplicates*. Offset math › all. Gate-1 folds › *L-4: …* (three tests), *M-3: …*. Manifest and idempotency › *a lost manifest adopts…*, *posts again what was archived since*, *never re-posts when the feed is at its 200 cap…*, *persona patch sends only what differs…*. Gate-1 folds end to end › *M-3: … refuses before any write; -AcceptUnverifiableFeed proceeds* |
| **Run-sheet load** (beats → inject items through `POST /api/injects`; handles → persona ids via `GET /api/personas`; media and post keys → real ids; `replyTo` → `{postId}` / `{sequence}` / `{injectPostId}`; bursts → `kind: burst`; item ids in the manifest; a re-run never duplicates) | Pack validation › the run-sheet rows of *<Name> -> <Code>* (the server's limits: title, notes, planned minute, post counts, burst window ≥ 3 × (posts − 1), text, media, alt, replies, loops, baselines, unknown keys). Run sheet (pure) › *a post item: the exact body…*, *a burst: the exact body…*, *sends only what the pack has…*, *refuses to build a body with an unresolved reference*, *plan offline…*, *plan online…*, *adopts only a true match…*, *warns when an item already loaded differs…*, *assignees…*, *a ProblemDetails "detail"…*. Run-sheet load end to end › *the fake is an honest oracle…* (9 cases), *sends the exact InjectItemWrite bodies…*, *loaded after the posts…, and no item is fired*, *an item deleted in the console is created again…*, *warns when a loaded item still replies to a seeded post that was archived…*, *a lost manifest adopts…*, *an uncertain create (<Fault>) is never sent twice…* (no response, 408, 503, unreadable 201), *an uncertain create that did not land stops…; -Resume then creates it once*, *a 429 on a create waits the Retry-After…*, *a 400 stops the run and prints the server's detail as it is*, *an unknown handle in a run-sheet post stops before any write*, *an unknown assignee stops before any write…*, *a server without the inject queue (404)…*, *a pack without a run sheet…*. End to end › *seeds everything, then a second run issues zero uploads, zero posts and zero run-sheet items*. Spent run sheet (`-ReloadFiredRunSheet`) › all: *armable…*, the plan with and without the switch, adopt-by-match never taking a spent or superseded copy, *-ReloadFiredRunSheet creates exactly one fresh copy per spent item, and zero on a second run*, *an uncertain create during a reload adopts the fresh copy*, *a firing item is refused…*, *-WhatIf -ReloadFiredRunSheet sends nothing*, stale replies to a reloaded item, `"me"` not on the roster. Tue 10/20 re-seed (S1c) › *re-seed keeps order: … re-points a postKey reply IN PLACE (same item, same order, version advances)*, *an { item, sequence } reply is re-pointed in place after its target item was reloaded*, *a 409 … re-reads and retries once*, *a 409 that persists after one retry is a warning…*, *the PUT body echoes every child id unchanged and keeps the queue's title, text and assignee*, *fired items are never PUT*, *-WhatIf lists the items it would re-point and sends nothing*, *the secret and the token never appear in a re-seed's output or in a PUT body*, *L-1: a reply re-targeted in the console to another LIVE post is left alone…*, *L-1: … re-pointed once its post is archived*, *S-2: a final PUT whose answer is lost but which landed is a success…*, *S-3: …spent parent…*, *S-3: …outside a full 200-post feed window…*, *S-4: -LeaveEngineRunning still reads the tier once…*, plus the pure body/repair/liveness tests |
| **Self-check** (feed ≥ the top-level posts seeded; `Range: bytes=0-1` → 206 on every media URL; every run-sheet item in `GET /api/injects` with its post count, armable, and in pack order; every run-sheet reply points at a live post; ✅/❌; exit ≠ 0 on failure) | End to end › *self-check: a media URL that does not answer 206 fails the run (exit 1, ❌)*; › *self-check: probes post media, posters, avatars and banners, without the token*; › *seeds everything…* (✅ for the run sheet); Run-sheet load end to end › *self-check: an item missing from the run sheet, or with a post gone, fails the run*; Spent run sheet › *a <Status> item is reported in the plan and fails the self-check…*, *the self-check fails when the queue is out of pack order…*, *passes in pack order*; Tue 10/20 re-seed › *a 409 that persists… the self-check fails*, *re-seed keeps order…* (✅ live replies); Real HTTP › *H-1 …* (a full run that ends "SEEDED — every check passed") |

Demo feedback S1 (#510), `docs/features/demo-feedback/S1-seed-script-update.md`. Every row is in the Pester
`Describe` *Demo feedback S1 (#510): -RunSheet, white noise, exercise pins and media marking*:

| AC | Evidence (`Context` › `It`) |
|----|----|
| **Schema and fixture** (`noise`, `pins`, `msel`; the fixture gains 3 noise entries, 2 pins and the msel-marked `i03`; existing packs stay valid) | pack validation and the JSON Schema › *<Name> -> <Code>* (19 cases: noise, pins and msel, one per rule), › *the JSON Schema takes noise, pins and msel, and refuses their bad shapes; a pack without them stays valid*. The fixture itself passes every older test (`i03` loaded under the default `all`) |
| **Cross-checks** (noise handles like post handles; pins name `posts[].key`; `msel` on post items only, unique; with `exceptMsel` no loaded item may reply to an msel item, both named) | the `<Name> -> <Code>` cases above (noise handles are also in step 4's unknown-handle check); -RunSheet selection (pure) › *exceptMsel: a loaded item that replies to an msel item fails, naming both items; all and none pass*; -RunSheet end to end › *an exceptMsel run whose seeded item replies to an msel item exits 1 before any request, naming both items*, *an unknown persona on an msel item exceptMsel leaves out still stops the run before any write*; white noise › *an unknown noise persona stops the run with the unknown-handle message before any write* |
| **Noise pool and level** (replace, chunks of 1,000 then append; each rejection a warning with index and reason; no `noise` leaves the pool alone; level off at the end of every run) | white noise › *Get-NoisePoolChunks…*, *loads the pool with one replace… off before the first post and again at the end*, *a re-run replaces the pool again*, *a rejected entry is a warning…*, *a replace none of whose entries can be used is refused (400)…*, *more entries than one call takes go in chunks…*, *a refused first chunk sends no append…*, *a pack without noise leaves the server's pool alone…*, *a run that stops part-way still leaves noise off…; -LeaveEngineRunning turns it off too*, *L-2: noise turned up mid-run is turned off again on the way out when the run stops early; a clean run sends no extra call*, *L-2: an error after step 5… still turns noise off on the way out*, *L-2: a failure before step 5 writes nothing, white noise included*, *a server without white noise (404)…*. Real HTTP › *H-1* (level and pool over real HTTP) |
| **Exercise pins** (`PUT /api/staff/posts/{id}/pin`, ids as the script resolves post keys; idempotent) | exercise pins › *pins each pin for everyone after the posts, last listed first, and reads them back from the feed*, *a re-run pins again harmlessly*, *a pin the server refuses (404: taken down)…*, *L-1: a pin PUT that failed fails the self-check even when the feed shows the post pinned*, *Set-ExercisePins: … PUT-only and GUID-only*. Real HTTP › *H-1* (a body-less PUT answered 204) |
| **Media marking** (read first, change only `watermarkEnabled`, everything else sent back; no-op when on) | media marking › *already on: one read, nothing written*, *off: read, then one PUT before any media is posted…; a re-run sends nothing*, *New-ChromeSettingsBody echoes every field it read…*, *a read without the two switches writes nothing…*, *a refused write (400)…* |
| **`-RunSheet all\|exceptMsel\|none`** (the selection in one function; left-out items not drift and never touched; `-WhatIf` reports the skip) | -RunSheet selection (pure) › *Test-RunSheetItemLoaded…*, *Get-RunSheetItems: -Left is exactly the complement…*, *plan: exceptMsel plans only the loaded items…*, *plan: a seeded copy of an msel item is warned about…*; -RunSheet end to end › *exceptMsel loads every item but the msel one…*, *exceptMsel never touches the MSEL import's item… on a re-run or a Tuesday re-seed*, *switching from all to exceptMsel…*, *none: no run-sheet request at all…*, *-WhatIf -RunSheet exceptMsel reports the skip and sends nothing*, *an msel item that itself replies to a post is warned about…*, *exceptMsel with a seeded item that has no plannedMinute warns in the plan…*, *every item msel: the queue is still read when an earlier run recorded one…*; -RunSheet selection (pure) › *plan (DF-22): exceptMsel warns when a loaded item has no plannedMinute…* |
| **Re-running is safe** | the re-run cases above (pool replaced, pins kept, marking not re-sent, imported items untouched) and End to end › *seeds everything, then a second run…* with the new fixture |

Manual checks (🧑, not automated): a `-WhatIf` transcript against UAT, a full run against UAT with the
self-check all ✅, then the participant app showing photos, a playing video, threads with replies, and the
baselines, and the controller console's run-sheet panel showing the pack's items, pending, with their
assignees. For #510: the Pinned tab opens on the pack's pins, the console's noise knob shows Off with the pool
size, every image and video carries the EXERCISE bands, and (with `-RunSheet exceptMsel`) the run sheet holds
no msel item until the on-stage import adds it.
