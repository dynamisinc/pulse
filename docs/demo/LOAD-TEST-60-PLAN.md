# 60-user load test: plan and thresholds

For [#1022](https://github.com/dynamisinc/pulse/issues/1022). Written on 23 December 2026, before the run. Not run yet.
Results go in [`LOAD-TEST-REPORT.md`](LOAD-TEST-REPORT.md).

**Question.** Is UAT's current server (B1, one instance) enough for the 12 January demo at up to 60 people, now that the
stall fix ([#1021](https://github.com/dynamisinc/pulse/pull/1021)) is live?

If the confirmed headcount is above 60, add `--steps 70,70` (for 70) to the run and give setup about 5 more participants.

## The run

| Item | Value | Why |
|---|---|---|
| Users | 60, AI engine on | The expected maximum |
| Arrival | 60 joins a minute | Everyone signs in within a minute, as when a room is told to start. The last run used 25 a minute. UAT allows 200 a minute per address |
| Length | 2 steps of 30 minutes at the same 60 users | An hour with two bursts, one early and one after the app has been busy for a while. The second December stall came with no burst running, so quiet time counts too. An hour also covers memory growth (B1 already sits above 80%), and everyone's session renewing at almost the same moment, about 55 minutes in |
| Each step | Background posts at High, one 20-post burst item at minute 1, 120 posts a minute from minute 2 to 4 | Same as December, so the numbers compare |
| Config | `tools/Pulse.LoadTest/loadtest.60-users.json` | |

The run is about 62 minutes. It does not prove two hours, which is the length of the rehearsal and the demo.

**Order.** The app starts opening its 50 database connections about 10 seconds into the arrivals, when 10 people are
connected. The first burst item comes one minute after the 60th person has joined and the 120-a-minute burst two minutes
after, so the connections should be open well before either.

## Pass and fail

Decided before the run. **Each step must pass on its own**, over the time when all 60 are in. The two live-update rows also
include the arrivals. `scripts/uat/Test-LoadTestResult.ps1` does the checking. On the December runs it passes 40 users and
fails 100, with the stall at 14:47 UTC.

**First, the run must be valid:** both steps complete, both burst items fire, all 240 paced posts are sent in each, white noise
is on, at least one AI draft is published, and no restart or failed control call is logged. If users were fine but one of these
missed, the run is **invalid**, not a pass, and has to be repeated.

| Check | Pass | December, 40 users | December, 100 users |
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

- **All of the first table passes:** B1 is enough for 60. If the second table misses, say that there is little headroom.
- **Anything in the first table fails:** B1 is not enough. File it with `jan-27-demo` and recommend scaling up
  ([#935](https://github.com/dynamisinc/pulse/issues/935)). The Azure quota is approved, but the scale-up needs its own yes.
- **The harness's stop rules trip:** a fail, reported with the partial results.

## Getting the #1021 evidence

- `Get-LoadTestMetrics.ps1` reads the `pulse.*` metrics from Application Insights. They are sent every 10 seconds and
  never sampled. They arrive a few minutes late.
- **These metrics have not been seen on UAT yet**, because nobody has connected since the fix went live. Check for them
  before the load. Someone opens the demo site signed in as a participant and leaves it open for a minute. That is an ordinary
  sign-in, and the only step that touches the demo. A few minutes later, run
  `pwsh scripts/uat/Get-LoadTestMetrics.ps1 -Start (Get-Date).AddMinutes(-15)`. It must list both
  `pulse.sql.active-hard-connections` and `pulse.sql.hard-connects`; the thread pool lines alone are not enough. If they
  have not arrived after about 10 minutes, find out why before the load.
- The log line `SQL pool warmed: 50 connections opened` should be in Application Insights `traces`, but sampling can drop
  it. UAT's application logging is off, so **the App Service log stream does not show it**. Turning logging on is a
  settings change and isn't needed: 50 or more open connections in the metrics proves the same thing.

## Before the window

- **A new test address is needed: `pulse-loadtest2-api.cobrasoftware.com`.** The December exercise is archived but still
  owns `pulse-loadtest-api`, and Pulse has no way to release it. Two GoDaddy records:
  - CNAME `pulse-loadtest2-api` → `app-pulse-api-uat-dynamis.azurewebsites.net`
  - TXT `asuid.pulse-loadtest2-api` → the same value as the existing `asuid.pulse-loadtest-api` record
- Nobody is on UAT, and no merge that changes `src/Pulse.WebApi`, `src/Pulse.Core`, `global.json` or `pulse.slnx` lands
  during the window. Such a merge deploys and restarts the API.
- No App Service or database change is planned beyond the address and its certificate.

## Sequence

Allow two and a half hours: about 20 minutes to set up, 65 to run, 10 for the metrics to arrive, 10 to tear down, and the rest
spare.
Steps that need a secret are run by a person in their own terminal. Everything runs from the repository root, on a
checkout that has `loadtest.60-users.json`.

1. Add the address and certificate to the App Service (README, "Before the run", with `pulse-loadtest2-api` as the
   name). Check `/health` on it answers and
   `/api/exercise-context` gives 404. Check that the `pulse.*` metrics arrive.
2. Create the exercise. It asks for the bootstrap secret at a hidden prompt.

   ```powershell
   pwsh scripts/uat/Copy-StaffSecret.ps1 controller1; $env:PULSE_STAFF_SECRET = Get-Clipboard
   pwsh scripts/uat/Copy-StaffSecret.ps1 planner1; $env:PULSE_PLANNER_SECRET = Get-Clipboard; Set-Clipboard -Value $null
   pwsh scripts/uat/New-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest2-api.cobrasoftware.com -Participants 65 -BurstItems 2 -SeedEngine
   ```

3. Check, then run. The demo exercise id below must match the one the setup script just printed; if not, use the printed one.

   ```powershell
   $links = (Get-ChildItem scripts/uat/out/loadtest-join-urls-*.csv | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
   $run = '--config', 'tools/Pulse.LoadTest/loadtest.60-users.json', '--api-host', 'pulse-loadtest2-api.cobrasoftware.com', '--join-urls', $links, '--demo-exercise-id', 'a72df119-81f2-48e3-acf6-c5d07a7682eb'
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run --dry-run
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run
   ```

4. About 10 minutes after the run, collect the metrics and judge it.

   ```powershell
   $folder = (Get-ChildItem loadtest-results/run-* | Sort-Object Name | Select-Object -Last 1).FullName
   pwsh scripts/uat/Get-LoadTestMetrics.ps1 -SummaryPath $folder/summary.json -OutFile $folder/metrics.csv
   pwsh scripts/uat/Test-LoadTestResult.ps1 -RunFolder $folder -MetricsPath $folder/metrics.csv
   ```

5. Tear down, even if the run failed. This doesn't have to wait for step 4.

   ```powershell
   pwsh scripts/uat/Remove-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest2-api.cobrasoftware.com
   $env:PULSE_STAFF_SECRET = $null; $env:PULSE_PLANNER_SECRET = $null
   ```

6. Remove the address and certificate from the App Service (teardown prints the commands). Check the size, `/health`, and that
   the demo address still names the demo exercise, live.

The demo's AI engine is lost whenever the API restarts, so seed it again before the demo is next used if a deploy or
restart has happened since it was last seeded. This test does not restart the API.
