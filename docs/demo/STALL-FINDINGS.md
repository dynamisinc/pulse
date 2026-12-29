# Stalls under load: what is known, and the retest that settles it

For [#1013](https://github.com/dynamisinc/pulse/issues/1013) (stalls of 30 s with 100 or more users) and
[#1039](https://github.com/dynamisinc/pulse/issues/1039) (one 5 s slow spell with 60). Written 25 December 2026. Nothing here was
run on UAT.

## Two causes that can produce the #1013 stall

| | Cause | Evidence | Fix |
|---|---|---|---|
| 1 | SQL connections are opened one at a time when demand jumps | UAT metrics from 23 December, and a test of the SQL client alone | [#1021](https://github.com/dynamisinc/pulse/pull/1021), merged. No new connections were opened in the 60-user run |
| 2 | **Console logging can stop the whole app** | Reproduced locally (below). **Not proven to have happened on UAT** | Same change as this file |

**How cause 2 works.** Every SQL command was written to the console: 140,000 lines, 36 MB, in four minutes with 100 users. .NET
queues 2,500 messages. When the queue is full it makes *every thread that logs* wait until something reads the console. If the
reader pauses for longer than the queue lasts (about 20 to 30 seconds at this rate), every request hangs, then all finish at once.

**What fits the UAT stall:** no errors, no dropped connections, spare CPU, an idle database, and gaps of 7 to 9 s inside a request with
no SQL running. **What is missing:** any record of UAT's console reader pausing.

### Local test

The real API on one core, SQL Server 2022 with 4 ms added per round trip, and `tools/Pulse.LoadTest` with 100 users and a
120-a-minute burst. AI engine off. In the paused runs, the console reader was stopped for 45 s.

| Run | Requests | p95 | Slowest | Over 1.5 s |
|---|---|---|---|---|
| Before, reader running (2 runs) | 1,367 and 1,059 | 236 and 302 ms | 1.9 s | 0 and 1 |
| **Before, reader paused** | 1,084 | **13.0 s** | **22.1 s** | **126** |
| After, reader paused | 1,025 | 233 ms | 1.7 s | 1 |
| After, reader paused, SQL logging turned back on | 1,052 | 242 ms | 1.0 s | 0 |

100 users used about a quarter of that core. The core is faster than B1's, so these are not UAT timings. **Without the paused
reader, 100 users did not stall locally.** Logging did not measurably change CPU use.

## #1039 is narrowed, not solved

The slow spell with 60 users was not new SQL connections, the burst, session renewal or database CPU. Garbage collection explains
0.4 s of it. Cause 2 is possible. **It can be checked now, with no new load test:** look at `pulse.threadpool.threads` in Application
Insights from 15:23 to 15:26 UTC on 24 December.

- It climbs by several threads during the spell: threads were blocked, which supports cause 2.
- It stays flat: cause 2 is unlikely, and a busy or throttled B1 core is the better guess.

A read-only look at UAT's data on 26 December found that SQL calls from the app took 40 to 350 ms during the spell while the
database was at 8 to 10% CPU. The delay was on the app server or on the way to the database, and the cause is still unknown.
One-minute CPU averages would hide a few seconds at full load, so the API now also sends the worst second of every 10
(`pulse.server.cpu_worst_second_pct` and `pulse.server.steal_worst_second_pct`).

## The retest

**1. 60 users on P1v3.** As planned in [#1040](https://github.com/dynamisinc/pulse/pull/1040), on a build that has this change.

**2. 100 users on the size and build the demo will use.** This is the one that can close #1013. Same steps and limits as the 60-user plan,
with these differences:

- Setup: `-Participants 105`.
- Run: add `--steps 100,100`.
- It needs its own test address, because an archived exercise keeps its address.

**Passes when** each half meets every limit in the 60-user plan, and:

| Metric | Expected | If not |
|---|---|---|
| `pulse.sql.hard-connects` | 0 from the first burst on | Cause 1 is not fully fixed: raise `Database__WarmPool__Size` |
| `pulse.sql.active-hard-connections` | 50 to 80 | Close to 100 means the pool is the limit |
| `pulse.threadpool.threads` | Steady | A climb during a slow spell means something still blocks threads |
| `pulse.threadpool.delay_ms` | Under 100 ms in 95% of readings | As above |
| App Service CPU | Averages under 70% | Move up one size and repeat |

If it stalls again with all of these normal, both causes are ruled out. Take a `dotnet-stack` dump during the next one.

One clean hour does not prove that a once-an-hour event is gone. Repeat the 100-user run at least once before the demo.

## Sizing for the demo server

| | Advice | Basis |
|---|---|---|
| App Service | P1v3 (2 vCPU, 8 GB) for up to 100 people. P2v3 if CPU averages over 70% | **Not load-tested yet.** B1 is ruled out |
| Instances | Exactly one | The AI engine and live connections live in one process |
| Database | Serverless, up to 2 vCores | CPU peaked at 14% with 60 to 100 users, 26% with 200 |
| Database auto-pause | Off on rehearsal and demo days | A paused database takes time to wake, and the first people in would wait or get errors |
