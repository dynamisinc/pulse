# 60-user load test: plan and thresholds

For [#1022](https://github.com/dynamisinc/pulse/issues/1022). Written on 23 December 2026, before the first run.
Results go in [`LOAD-TEST-REPORT.md`](LOAD-TEST-REPORT.md).

| Run | Server | Status |
|---|---|---|
| 1 | B1, one instance, build `a6186102` | Run on 24 December. [Failed on one limit](LOAD-TEST-REPORT.md#6-60-users-on-b1-24-december) |
| 2, the retest | P1v3, one instance, build `81e62f63` | Run on 29 December. [Passed on every limit](LOAD-TEST-REPORT.md#7-60-users-on-p1v3-29-december) |

**Question.** Is UAT's server enough for the 12 January demo at up to 60 people? Run 1 asked it of B1, run 2 asks it of P1v3.
The load, the steps and the limits are the same for both. Only the start time is chosen differently.

The demo expects at most 40 to 50 people, all remote and hands-on, with live AI. 60 covers that with some to spare.

If the confirmed headcount is above 60, add `--steps 70,70` (for 70) to the run and pass `-Participants 75` to setup.

## The run

| Item | Value | Why |
|---|---|---|
| Users | 60, AI engine on | The expected maximum |
| Arrival | 60 joins a minute | Everyone signs in within a minute, as when a room is told to start. The 23 December runs used 25 a minute. UAT allows 200 a minute per address |
| Length | 2 steps of 30 minutes at the same 60 users | An hour with two bursts, one early and one after the app has been busy for a while. The second December stall came with no burst running, so quiet time counts too. An hour also covers memory growth (B1 sat above 80%), and everyone's session renewing at almost the same moment, about 55 minutes in |
| Each step | Background posts at High, one 20-post burst item at minute 1, 120 posts a minute from minute 2 to 4 | Same as 23 December, so the numbers compare |
| Config | `tools/Pulse.LoadTest/loadtest.60-users.json` | |

The run is about 62 minutes. It does not prove two hours, which is the length of the rehearsal and the demo.

**Order.** The app starts opening its 50 database connections about 10 seconds into the arrivals, when 10 people are
connected. The first burst item comes one minute after the 60th person has joined and the 120-a-minute burst two minutes
after, so the connections should be open well before either.

## Pass and fail

Decided before the run. **Each step must pass on its own**, over the time when all 60 are in. The two live-update rows also
include the arrivals. `scripts/uat/Test-LoadTestResult.ps1` does the checking. On the 23 December runs it passes 40 users and
fails 100, with the stall at 14:47 UTC.

**First, the run must be valid:** both steps complete, both burst items fire, all 240 paced posts are sent in each, white noise
is on, at least one AI draft is published, and no restart or failed control call is logged. If users were fine but one of these
missed, the run is **invalid**, not a pass, and has to be repeated.

| Check | Pass | 23 December, 40 users | 23 December, 100 users |
|---|---|---|---|
| Joined and connected | 60 of 60, and no join refused (a 429 or any other error) | 40 of 40 | 100 of 100 |
| Failed requests | None on posts; at most 0.1% overall | 0 | 1 (a 403) |
| Posting p95, all posts | At most 1 s | 0.5 s | 11.1 s |
| Posting p95, 120-a-minute burst posts | At most 1.5 s | 0.65 s | 12.2 s |
| Feed read p95 | At most 1 s | 0.4 s | 2.4 s |
| Stall | No 10 seconds in which more than 10% of the requests started take over 3 s (checked every 5 s) | none | 30 s |
| Post to someone else's screen, p95 | At most 2 s | 0.56 s | 10.8 s |
| Live updates lost | 0, not counting any missed within 1 s of that user connecting | 0 | 0 |
| Reconnects, closed connections, failed connections | 0 | 0 | 0 |

| Evidence for #1021 | Expected |
|---|---|
| `pulse.sql.active-hard-connections` | At least 50 before the first burst item, and never above 80 (each pool allows 100) |
| `pulse.sql.hard-connects` | 0 in every reading from the first burst item to the end |
| `pulse.threadpool.delay_ms` | Under 100 ms in at least 95% of readings, and never above 1 s |
| App Service CPU and memory | CPU averages under 70% in each step; memory stays under 90% |
| HTTP 5xx | 0 |

**What the result means**

- **All of the first table passes:** the size tested is enough for 60. If the second table misses, say that there is little
  headroom.
- **Anything in the first table fails:** the size tested is not enough. File it with `jan-27-demo`. After B1 the next step was
  P1v3 ([#935](https://github.com/dynamisinc/pulse/issues/935)). After P1v3, look for the cause first: P2v3 has quota for one
  instance, but it needs its own yes.
- **The harness's stop rules trip:** a fail, reported with the partial results.

## Retest on P1v3

UAT moved from B1 to P1v3 (2 vCPU, 8 GB) on 24 December at 21:35 UTC, still one instance. It stays there until after the
12 January demo.

**The size is not the only change.** The build is newer too (`c32310aa` or later, against `a6186102`). If the result is better,
that shows UAT as it now stands is better, not that the bigger server alone did it. Write the deployed build in the report.

The slow spell and the 5-minute slowdown from run 1 are checked again ([#1039](https://github.com/dynamisinc/pulse/issues/1039)). These rules were set before
the retest. No script does this part: work it out from `samples.csv`, using the metrics `feed`, `reaction`, `post` and `reply`
(not `controller-post`), while all 60 are in. Only the stall limit comes from `Test-LoadTestResult.ps1`, which counts every request.

| Look for | How | B1 result |
|---|---|---|
| **The slow spell** | The stall limit above decides pass or fail. Also list every request over 1.5 s, with its time | 22% in the worst 10 seconds. 29 requests over 1.5 s in the hour, 85 over 1 s |
| **The 5-minute slowdown** | Cut each 5 minutes of the clock into 30 slots of 10 seconds, and take the median of each slot over the whole hour. **It is still there if any slot's median is at least 1.5 times the overall median.** Check every slot, in case it has moved | Slot at 2:10: 372 ms against 176 ms overall, 2.1 times. The next highest was 1.4 times |
| **How regular it is** | Count the 5-minute blocks in which the slot with the highest median has a request over 0.6 s | 10 of 12. No other slot had more than 5 |

- **The 5-minute slowdown is not a fail by itself.** It broke no limit on B1. It is not Pulse code: it shows on the idle
  server and survives app restarts, so it is probably an Azure platform job.
- **Use the whole hour and these slot edges.** Half the data, or shifted edges, can push an ordinary slot past 1.5 times. A
  shorter slowdown can also stay under 1.5 times, so a miss means "not seen by this rule", not "gone".
- **If there is a slow spell,** collect these for the same minute: Azure's average response time (stamped one minute later),
  the 10-second `pulse.gc.*`, `pulse.sql.*` and `pulse.threadpool.*` readings, and the app's own request log.
- **Then read `pulse.server.cpu_worst_second_pct` and `pulse.server.steal_worst_second_pct`** for the same seconds. They give the
  worst single second of the whole server's CPU in each 10 seconds. Near 100% busy: the server ran out of CPU. Steal well above
  0: Azure withheld CPU from it. Neither: the delay was on the way to the database or somewhere else. These readings exist only
  if the deployed build includes them. If they are missing, the run is still valid.
- **One clean hour does not prove the slow spell is gone.** B1 had one in an hour. If they come at random about once an hour,
  roughly one hour in three has none anyway. Say "none seen in an hour", not "fixed".

**One change from run 1: when it starts.** Server CPU rises for a minute in every 5. In run 1 both 2-minute bursts began just after
that minute's slowdown had started, so the two were hardly tested together. Both stalls on 23 December began as it hit. In the
retest each burst should cover it. This makes run 2 slightly harder than run 1, so say so if a limit is missed during a burst.

- On P1v3 the rise is in the minute Azure labels 4 and 9 (24 December, idle: 7% against 2 to 3%). The labels run one minute late,
  so it is really minute 3 of each 5-minute block.
- A burst starts 3 minutes after the run starts and lasts 2. Starting 4 minutes 30 seconds into a block puts both bursts at
  2:30 to 4:30, which covers minute 3. The start command below waits for that moment.
- **Check the minute again on the day,** from the last few hours of `CpuPercentage` on the plan. It moved when UAT was resized.
  If it has moved, change `$rise` in the start command.
- In the report, compare the requests in that minute with the rest of the run, inside and outside the bursts.

## Getting the #1021 evidence

- `Get-LoadTestMetrics.ps1` reads the `pulse.*` metrics from Application Insights. They are sent every 10 seconds and
  never sampled. They arrive a few minutes late.
- Run 1 showed that these metrics arrive, so nobody has to open the demo first this time. About 10 minutes into the run,
  check with `pwsh scripts/uat/Get-LoadTestMetrics.ps1 -Start (Get-Date).AddMinutes(-15)`. It must list both
  `pulse.sql.active-hard-connections` and `pulse.sql.hard-connects`. If they are missing, let the run finish: the first table
  doesn't need them.
- The log line `SQL pool warmed: 50 connections opened` should be in Application Insights `traces`, but sampling can drop
  it. UAT's application logging is off, so **the App Service log stream does not show it**. Turning logging on is a
  settings change and isn't needed: 50 or more open connections in the metrics proves the same thing.

## Before the window

- **A new test address is needed: `pulse-loadtest3-api.cobrasoftware.com`.** The exercise from run 1 is archived but still
  owns `pulse-loadtest2-api`, and Pulse has no way to release it. In GoDaddy, rename the two existing records and leave
  their values alone:
  - CNAME `pulse-loadtest2-api` → rename to `pulse-loadtest3-api` (value `app-pulse-api-uat-dynamis.azurewebsites.net`)
  - TXT `asuid.pulse-loadtest2-api` → rename to `asuid.pulse-loadtest3-api` (value unchanged)

  **Do this at least an hour before the window.** The records refresh about every 10 minutes, and the rest leaves room to fix a
  typo. Setup can't start until both answer. Check in PowerShell:

  ```powershell
  Resolve-DnsName pulse-loadtest3-api.cobrasoftware.com -Type CNAME      # app-pulse-api-uat-dynamis.azurewebsites.net
  Resolve-DnsName asuid.pulse-loadtest3-api.cobrasoftware.com -Type TXT  # the App Service's verification id
  ```

- **Why not the shared API address?** Since [#1041](https://github.com/dynamisinc/pulse/pull/1041) a request can name its exercise
  with an `X-Pulse-Site` header, with no extra DNS record or certificate. The test keeps its own address for two reasons:
  - **It is safer.** On the shared address, a request that names no site is answered as the demo exercise. On the test's own
    address, joins and participants can only reach the test exercise.
  - The test tool and scripts don't send the header. They work unchanged with an address of their own, as in run 1.
- The plan is still P1v3 with one instance.
- Nobody is on UAT, and no merge that changes `src/Pulse.WebApi`, `src/Pulse.Core`, `global.json` or `pulse.slnx` lands
  during the window. Such a merge deploys and restarts the API.
- No App Service or database change is planned beyond the address and its certificate.

**On the morning, recheck** (read-only, before anything is set up):

1. **What has been deployed** since `4fe25783`, the build this plan was checked against. If a change touches sign-in, joining or its
   rate limit, choosing the exercise, the exercise's settings or lifecycle, the roster or personas, the live feed, posts,
   reactions, injects, background noise, pausing and the clock, the AI engine or the ops bootstrap, compare it with the calls
   the tool and scripts make. No backend deploy may be running or about to start.
2. **The safeguard.** `/api/exercise-context` on `app-pulse-api-uat-dynamis.azurewebsites.net`, with no header, must give the
   demo exercise `a72df119-81f2-48e3-acf6-c5d07a7682eb`. The tool refuses that id, and any exercise whose name doesn't start
   with "Load test".
3. **The server:** P1v3, one instance, `/health` Healthy, and nobody halfway through the
   [second-address runbook](../features/exercise-isolation/SECOND-EXERCISE-ADDRESS-RUNBOOK.md), which restarts the API.
4. **The renamed records** resolve, and the TXT value matches the app.
5. **The minute of the CPU rise,** for `$rise` in step 3 below.
6. **Live AI is on,** if [#1050](https://github.com/dynamisinc/pulse/pull/1050) has been deployed. It adds switches for the
   organization and for each exercise. An organization that already had exercises starts on, and so does a new exercise.
   `--dry-run` in step 3 stops with a clear message if either is off.

If the first check finds a change that matters, settle it before setting anything up. Don't count on the setup script and
`--dry-run` to catch it: they don't test joining, the live feed, posts, reactions, firing injects, approving drafts or teardown.

## Run it unattended

**Actions → Load test (UAT) → Run workflow**, on `main`, does the whole [sequence](#sequence) below:

- **check only** (the default) does checks 2 to 6 of the morning recheck, except the live AI switches. It changes nothing and
  sends no load.
- **run** does the checks again, then steps 1 to 6: address, exercise, load, teardown, address off, metrics and verdict. About two
  hours. It is real load with live AI, so agree each run with the owner first.
- **cleanup only** takes down what an interrupted run left behind.

It signs in to Azure as Deploy Backend does, and reads the staff logins and the bootstrap secret from the App Service's settings, so nobody
types or stores one. While it runs, a backend deploy waits. The verdict is on the run's page, and the measurements are its
artifact `load-test-results` (public, like the repository; it holds no join links). The rechecks for #1039 are still done by hand from
`samples.csv`. Each address works for one run: give the next number in `exercise_host` once its DNS records exist.

## Sequence

The same by hand.

Allow two and a half hours: about 20 minutes to set up, 65 to run, 10 for the metrics to arrive, 10 to tear down, and the rest
spare.
Steps that need a secret are run by a person in their own terminal. Everything runs from the repository root, on a
checkout that has `loadtest.60-users.json`.

1. Add the address and certificate to the App Service (README, "Before the run", with `pulse-loadtest3-api` as the
   name). Check `/health` on it answers and
   `/api/exercise-context` gives 404.
2. Create the exercise. It asks for the bootstrap secret at a hidden prompt.

   ```powershell
   pwsh scripts/uat/Copy-StaffSecret.ps1 controller1; $env:PULSE_STAFF_SECRET = Get-Clipboard
   pwsh scripts/uat/Copy-StaffSecret.ps1 planner1; $env:PULSE_PLANNER_SECRET = Get-Clipboard; Set-Clipboard -Value $null
   pwsh scripts/uat/New-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest3-api.cobrasoftware.com -Participants 65 -BurstItems 2 -SeedEngine
   ```

3. Check, then run. The demo exercise id below must match the one the setup script just printed; if not, use the printed one.

   ```powershell
   $links = (Get-ChildItem scripts/uat/out/loadtest-join-urls-*.csv | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
   $run = '--config', 'tools/Pulse.LoadTest/loadtest.60-users.json', '--api-host', 'pulse-loadtest3-api.cobrasoftware.com', '--join-urls', $links, '--demo-exercise-id', 'a72df119-81f2-48e3-acf6-c5d07a7682eb'
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run --dry-run
   ```

   Then start it. This waits up to 5 minutes, so that the bursts cover the CPU rise. `$rise` is the real minute of the rise in each
   5-minute block (0 to 4): Azure's label minus one.

   ```powershell
   $rise = 3
   $now = Get-Date; $wait = ((($rise * 60 - 210) - (($now.Minute % 5) * 60 + $now.Second)) % 300 + 300) % 300
   "Starting at $($now.AddSeconds($wait).ToString('HH:mm:ss'))"; Start-Sleep -Seconds $wait
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run
   ```

   While it runs, open the demo exercise on one phone and only read: change pages and scroll. The tool does not run the web
   pages, so this is the only check of how Pulse feels to a person while the same server is busy with 60 others. The test's own
   join links are for the tool: the UAT website does not serve the test exercise.

4. About 10 minutes after the run, collect the metrics and judge it.

   ```powershell
   $folder = (Get-ChildItem loadtest-results/run-* | Sort-Object Name | Select-Object -Last 1).FullName
   pwsh scripts/uat/Get-LoadTestMetrics.ps1 -SummaryPath $folder/summary.json -OutFile $folder/metrics.csv
   pwsh scripts/uat/Test-LoadTestResult.ps1 -RunFolder $folder -MetricsPath $folder/metrics.csv
   ```

   Then do the checks in [Retest on P1v3](#retest-on-p1v3).

5. Tear down, even if the run failed. This doesn't have to wait for step 4.

   ```powershell
   pwsh scripts/uat/Remove-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest3-api.cobrasoftware.com
   $env:PULSE_STAFF_SECRET = $null; $env:PULSE_PLANNER_SECRET = $null
   ```

6. Remove the address and certificate from the App Service (teardown prints the commands). Check the size, `/health`, and that
   the demo address still names the demo exercise, live.

The demo's AI engine is lost whenever the API restarts, so seed it again before the demo is next used if a deploy or
restart has happened since it was last seeded. This test does not restart the API.
