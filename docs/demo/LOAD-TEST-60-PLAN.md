# 60-user load test: plan and thresholds

For [#1022](https://github.com/dynamisinc/pulse/issues/1022). Written on 23 December 2026, before the run. Not run yet.
Results go in [`LOAD-TEST-REPORT.md`](LOAD-TEST-REPORT.md).

**Question.** Is UAT's current server (B1, one instance) enough for the 12 January demo at up to 60 people, now that the
stall fix ([#1021](https://github.com/dynamisinc/pulse/pull/1021)) is live?

If the confirmed headcount is above 60, change `steps` to that number and give setup about 5 more participants.

## The run

| Item | Value | Why |
|---|---|---|
| Users | 60, AI engine on | The expected maximum |
| Arrival | 60 joins a minute | Everyone signs in within a minute, as when a room is told to start. The last run used 25 a minute. UAT allows 200 a minute per address |
| Length | 2 steps of 15 minutes at the same 60 users | 30 minutes with two bursts, one early and one after the app has been busy for a while. The second December stall came with no burst running, so quiet time counts too |
| Each step | Background posts at High, one 20-post burst item at minute 1, 120 posts a minute from minute 2 to 4 | Same as December, so the numbers compare |
| Config | `tools/Pulse.LoadTest/loadtest.60-users.json` | |

The run is about 32 minutes. It isn't longer because staff and participant sessions last 60 minutes, and the demo's two
hours would triple the window for little more evidence. This run does not prove that the app holds up for two hours; the
rehearsal will be the first look at that.

**Order.** The app starts opening its 50 database connections about 10 seconds into the arrivals, when 10 people are
connected. The first burst item comes one minute after the 60th person has joined and the 120-a-minute burst two minutes
after, so the connections should be open well before either.

## Pass and fail

Decided before the run. Request figures cover only the time when all 60 are in, over both steps.

| Check | Pass | December, 40 users | December, 100 users |
|---|---|---|---|
| Joined and connected | 60 of 60, no 429 | 40 of 40 | 100 of 100 |
| Failed requests | None on posts; at most 0.1% overall; no HTTP 5xx | 0 | 1 (a 403) |
| Posting p95, all posts | At most 1 s | 0.5 s | 11.1 s |
| Posting p95, 120-a-minute burst posts | At most 1.5 s | 0.65 s | 12.2 s |
| Feed read p95 | At most 1 s | 0.4 s | 2.4 s |
| Stall | No 10-second period in which more than 10% of requests take over 3 s | none | 30 s |
| Post to someone else's screen, p95 | At most 2 s | 0.56 s | 10.8 s |
| Live updates lost | 0 | 0 | 0 |
| Dropped connections | 0 | 0 | 0 |

| Evidence for #1021 | Expected |
|---|---|
| `pulse.sql.active-hard-connections` | At least 50 before the first burst item, and never above 80 (the limit is 100) |
| `pulse.sql.hard-connects` | 0 in every reading from the first burst item to the end |
| `pulse.threadpool.delay_ms` | Under 100 ms in at least 95% of readings, and never above 1 s |
| App Service CPU and memory | CPU averages under 70%; memory stays under 90% |

**What the result means**

- **All of the first table passes:** B1 is enough for 60. If the second table misses, say that there is little headroom.
- **Anything in the first table fails:** B1 is not enough. File it with `jan-27-demo` and recommend scaling up
  ([#935](https://github.com/dynamisinc/pulse/issues/935)). The Azure quota is approved, but the scale-up needs its own yes.
- **The harness's stop rules trip:** a fail, reported with the partial results.

## Getting the #1021 evidence

- `Get-LoadTestMetrics.ps1` reads the `pulse.*` metrics from Application Insights. They are sent every 10 seconds and
  never sampled. They arrive a few minutes late.
- **These metrics have not been seen on UAT yet**, because nobody has connected since the fix went live. Check for them
  before the load: someone opens the demo feed for a minute, then the script is run. If none arrive, stop and find out why.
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

Allow two hours: about 15 minutes to set up, 35 to run, 10 for the metrics to arrive, 10 to tear down, and the rest spare.
Steps that need a secret are run by a person in their own terminal. Everything runs from the repository root, on a
checkout that has `loadtest.60-users.json`.

1. Add the address and certificate to the App Service (README, "Before the run"). Check `/health` on it answers and
   `/api/exercise-context` gives 404. Check that the `pulse.*` metrics arrive.
2. Create the exercise. It asks for the bootstrap secret at a hidden prompt.

   ```powershell
   pwsh scripts/uat/Copy-StaffSecret.ps1 controller1; $env:PULSE_STAFF_SECRET = Get-Clipboard
   pwsh scripts/uat/Copy-StaffSecret.ps1 planner1; $env:PULSE_PLANNER_SECRET = Get-Clipboard; Set-Clipboard -Value $null
   pwsh scripts/uat/New-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest2-api.cobrasoftware.com -Participants 65 -BurstItems 2 -SeedEngine
   ```

3. Check, then run.

   ```powershell
   $links = (Get-ChildItem scripts/uat/out/loadtest-join-urls-*.csv | Sort-Object LastWriteTime | Select-Object -Last 1).FullName
   $run = '--config', 'tools/Pulse.LoadTest/loadtest.60-users.json', '--api-host', 'pulse-loadtest2-api.cobrasoftware.com', '--join-urls', $links, '--demo-exercise-id', 'a72df119-81f2-48e3-acf6-c5d07a7682eb'
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run --dry-run
   dotnet run --project tools/Pulse.LoadTest -c Release -- @run
   ```

4. Collect the metrics: `Get-LoadTestMetrics.ps1 -SummaryPath <the run's summary.json>`. Run it again after 5 minutes if
   the last readings are missing.
5. Tear down, even if the run failed.

   ```powershell
   pwsh scripts/uat/Remove-LoadTestExercise.ps1 -ExerciseHost pulse-loadtest2-api.cobrasoftware.com
   $env:PULSE_STAFF_SECRET = $null; $env:PULSE_PLANNER_SECRET = $null
   ```

6. Remove the address and certificate from the App Service. Check the size, `/health` and the demo exercise.

The demo's AI engine is lost whenever the API restarts, so seed it again before the demo is next used if a deploy or
restart has happened since it was last seeded. This test does not restart the API.
