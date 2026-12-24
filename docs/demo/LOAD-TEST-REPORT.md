# Pulse UAT load-test report

Measured on 23 December 2026 for [#933](https://github.com/dynamisinc/pulse/issues/933), as part of
[#547](https://github.com/dynamisinc/pulse/issues/547)
(story [post-demo-feedback/01](../features/post-demo-feedback/01-load-test-report.md)).
Runbook: [`tools/Pulse.LoadTest/README.md`](../../tools/Pulse.LoadTest/README.md).

**Question.** How many participants does UAT carry today, where does it bend, and what does a real exercise need?

**Answer.** On B1, UAT carried 40 participants comfortably. It got through 100, but the app stalled for
about 30 seconds. It could not carry 200. Don't run 100 people on B1: move to a bigger server and repeat the 100-user
test on it first.

**Update, 24 December: 60 users on the same B1 server** ([#1022](https://github.com/dynamisinc/pulse/issues/1022)). An hour
with 60 users had no failed requests and no lost tracked updates, but one slow spell of about 5 seconds missed a limit set
beforehand. That makes it a **fail**: by the plan's rule, B1 is not enough for 60. See [section 6](#6-60-users-on-b1-24-december).

**UAT is now on P1v3,** since 24 December 21:35 UTC and until after the 12 January demo. Every number in this report was measured
on B1. The same 60-user test will be repeated on P1v3: see [the plan](LOAD-TEST-60-PLAN.md#retest-on-p1v3).

## 1. Setup

| Item | Value |
|---|---|
| Runs (UTC) | Run A, 40 users: 14:21–14:33. Run B, 100 then 200 users: 14:40–15:04 |
| Deployed build | `4bced25c` |
| App Service | `app-pulse-api-uat-dynamis` on plan `asp-pulse-uat`, **B1 Basic, 1 instance**, in-process SignalR |
| Database | `sqldb-pulse-uat`, Azure SQL serverless, 0.5 to 2 vCores. Already awake at the start |
| Target | Throwaway exercise `Load test 2026-12-23 0613` on its own host name. The demo exercise was not touched, but it shares the server |
| Users | Generated participants with real sign-in links, joined at 25 a minute from one address |
| Per user | One live connection. A feed read every 30 s, a like or repost about once a minute, a post about every 5 minutes |
| Per step | 10 minutes. Background posts at High (15/min), one 20-post burst item, and **120 posts/min for 2 minutes** |
| AI engine | On, with real calls to `gpt-5.4-mini`. Drafts were approved automatically every 15 s |
| Stop rules | Error rate above 5%, or posting p95 above 5 s, for 60 s |

**Differences from the plan**

- **UAT was not scaled up.** #933 asks for a scaled-up UAT. Azure refused P1v3 because the subscription's App Service
  quota in Central US is zero for every paid size above B1. Tom chose to run on B1 instead.
- **The 20-user step was skipped**, and a 200-user step was added.
- **100 users ran early.** The official 100-user test waits for
  [#322](https://github.com/dynamisinc/pulse/issues/322), so it still needs repeating.

## 2. Numbers per step

Latency in milliseconds. "Error" means a non-2xx answer or no answer within 30 s. Request rows cover only the time when
every user was in. The harness's own summary for these runs mixed in the ramp, so these rows were recalculated from its
`samples.csv`.

| Measure | 20 users | 40 users | 100 users | 200 users |
|---|---|---|---|---|
| Users joined / connected at start | not run | 40 / 40 | 100 / 100 | 200 / 200 |
| Step outcome | not run | completed | completed | stopped after 171 s: requests failing |
| `POST /api/posts` (all) p50 / p95 / p99 | | 163 / 504 / 1,151 | 255 / 11,125 / 14,886 | 30,002 / 30,040 / 30,065 |
| `POST /api/posts` error rate | | 0% | 0% | 54% (52 of 96) |
| Burst posts (controller) p95 | | 652 | 12,158 | all 42 that finished timed out; 60 more were cut off by the stop |
| `GET /api/feed` p50 / p95 / p99 | | 157 / 396 / 833 | 251 / 2,379 / 12,506 | 22,196 / 30,021 / 30,041 |
| `GET /api/feed` error rate | | 0% | 0.05% (1 of 2,008, a 403) | 44% (449 of 1,031) |
| Reactions p50 / p95 / p99 | | 159 / 497 / 863 | 248 / 2,308 / 7,014 | 16,819 / 30,014 / 30,025 |
| Reactions error rate | | 0% | 0% | 23% (74 of 319) |
| Join p50 / p95 (ramp) | | 163 / 391 | 113 / 362 | 273 / 4,483 |
| Join errors (429s) | | 0 | 0 | 0 |
| Send to screen p50 / p95 / max * | | 162 / 562 / 1,279 | 246 / 10,790 / 21,578 | 3,021 / 18,167 / 28,223 |
| Fan-out lag p50 / p95 / max * | | 0.5 / 49 / 340 | 7 / 91 / 481 | 0.7 / 233 / 897 |
| Frames delivered / late (>2 s) / dropped * | | 12,784 / 0 / 0 | 46,951 / 0 / 0 | 32,009 / 0 / 0 |
| Reconnects / closed / connect failures | | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| App Service CPU % avg / max | | 39 / 59 | 61 / 88 | 98 / 99 |
| App Service memory % avg / max | | 82 / 84 | 83 / 85 | 87 / 89 |
| HTTP 5xx (count) | | 0 | 0 | 0 |
| SQL CPU % avg / max | | 4 / 8 | 10 / 12 | 21 / 26 |
| SQL workers % max | | 3 | 4 | 8 |
| SQL data IO % max | | 0 | 0 | 0 |

\* These rows include the ramp, and cover only posts that the server accepted and the harness sent itself. Background,
burst-item and AI posts were not tracked. "Send to screen" is what a participant feels: from pressing Post to the post
showing on someone else's screen. "Fan-out lag" is only the part after the server accepts the post.

Azure metrics are one-minute averages, so short spikes don't show.

**NFR-002 bar** (feeds stay smooth and readable at 120 posts/min): met at 40 users. Not met at 100, because of the
stall. Not met at 200.

**AI engine.** The model was called about once every 3 minutes: 9 calls across both runs (7,459 input and 598 output
tokens), averaging 5.9 s, with the slowest at 19 s. The 40-user and 100-user steps each published 3 AI posts. This shows
the app coping with light AI use, not heavy use. The server has no price set for this model, so it reported no cost.

## 3. Where it bends, and why

- **First step below the bar: 100 users.** For about 30 seconds during the burst (14:47 UTC), 104 requests took between
  5 and 21 seconds. No stop rule tripped.
- **A second, bigger stall came with no burst running.** At 14:57, with roughly 160 to 170 users in and more joining,
  353 of 500 requests took over 5 seconds.
- **The cause of the stalls is not known.** CPU averaged 64 to 71% around the first and 70% during the second, so it was
  not full on that measure, and a bigger server may not fix them on its own. Filed as
  [#1013](https://github.com/dynamisinc/pulse/issues/1013).
- **First step to trip a stop rule: 200 users.** App Service CPU was at 99% and requests timed out after 30 s. The stall
  above came first, so CPU may not be the only cause.
- **The database was not the limit.** Its CPU peaked at 26%.
- **Memory has little room.** B1 sat at about 80% with almost no users, and rose only slightly under load.
- **Live updates held up for posts that got through.** None of the tracked posts reached anyone late or went missing. The
  wait was in getting a post accepted.
- **Sign-in limits (#934): no 429s.** The limit on the day was 200 joins a minute per address. The test joined 25 a
  minute, so it did not test 100 people signing in at once.
- **Feed reads** return at most the newest 200 posts (`FeedTake` = 200 in the deployed commit).

## 4. Recommendation: size and scale

**Since this was written:** Azure approved the quota. P1v3 and P2v3 each have a limit of 1 in Central US.

Keep **one instance**. The AI engine and the live connections keep their state in one process, so a second instance would
break both. Use a bigger instance instead.

| Participants | App Service plan | SQL | List price per hour / month | Basis |
|---|---|---|---|---|
| 40 | B1 | as today | $0.018 / $13 | Measured |
| 100 | P1v3 (2 vCPU) as a starting point | as today | $0.17 / $124 | **Not tested.** B1 was not enough |
| 200 | P2v3 (4 vCPU) as a starting point | as today | $0.34 / $248 | **Not tested.** B1 was overloaded |

Prices are Azure's retail list for Linux in Central US, December 2026, at 730 hours a month, for the App Service only.
Scaling up for a day and back down costs a few dollars.

**Before the 8 January rehearsal and the 12 January demo**

1. ~~Get App Service quota for P1v3 and P2v3 in Central US~~ Done
   ([#935](https://github.com/dynamisinc/pulse/issues/935)).
2. Repeat 100 users on P1v3, after #322. Use P2v3 if CPU stays above about 70%. If the stall comes back, look for its cause first.
3. Look into the stall (#1013) whatever the size.

## 5. One-slide summary

> **Pulse under load (UAT, 23 Dec 2026)**
>
> - Tested 40, 100 and 200 simulated participants with real sign-ins, live feeds, 120 posts/min bursts and the AI on.
> - **Carried 40 comfortably:** posting p95 0.5 s, no errors, no tracked update lost.
> - **100 got through with a 30-second stall.** 200 overloaded the server, which was already stalling on the way up.
> - Measured on today's single small server (B1). For 100 people, move to a bigger one and test again first.

## 6. 60 users on B1, 24 December

Run for [#1022](https://github.com/dynamisinc/pulse/issues/1022), 14:54 to 15:55 UTC, on build `a6186102` with the #1013 fix
([#1021](https://github.com/dynamisinc/pulse/pull/1021)). Two 30-minute steps at the same 60 users, one instance, AI engine on, and
a 120-posts-a-minute burst in each. The limits were written before the run, in
[`LOAD-TEST-60-PLAN.md`](LOAD-TEST-60-PLAN.md).

**Verdict: fail, on one limit.** The run was valid, and every other check passed. The plan's rule is that any miss in the user
limits means B1 is not enough for 60.

| Measure | Limit | First 30 minutes | Second 30 minutes |
|---|---|---|---|
| Joined and connected | 60 | 60 | 60 |
| Failed requests | 0.1% | 0 of 6,161 | 0 of 6,170 |
| Posting p95, all posts | 1,000 ms | 471 ms | 403 ms |
| Posting p95, burst posts | 1,500 ms | 442 ms | 299 ms |
| Feed read p95 | 1,000 ms | 417 ms | 395 ms |
| **Worst 10 seconds: requests over 3 s** | **10%** | **22%** | 0% |
| Post to someone else's screen, p95 | 2,000 ms | 446 ms | 386 ms |
| Live updates lost (posts the harness sent itself) | 0 | 0 of 34,500 | 0 of 34,165 |
| Reconnects, closed or failed connections | 0 | 0 | 0 |
| App Service CPU % avg / max | avg under 70 | 44 / 73 | 41 / 62 |
| App Service memory % avg / max | under 90 | 82 / 85 | 81 / 83 |
| SQL CPU % avg / max | none set | 8 / 14 | 9 / 12 |
| HTTP 5xx | 0 | 0 | 0 |

**The slow spell** ([#1039](https://github.com/dynamisinc/pulse/issues/1039)). From 15:24:09 to about 15:24:14 UTC, requests took 1.5 to 4 seconds, and 8 took
more than 3. It came almost 29 minutes after everyone was in, well after the burst. Nothing failed and nobody was disconnected.

- **The delay was on the server, not in the test computer or its network.** Azure's average response time shows the same peak
  (0.44 s, against 0.13 s the minute before), stamped one minute later. Its other peaks are shifted by a minute too. The app's own log has one request from the
  spell, and it took 1.6 s inside the app.
- It was not #1013 again. The pool held 50 open connections, no new ones were opened, and at most 3 thread pool items were
  waiting in the 10-second readings.
- Database CPU was at most 14% in that minute and the next.
- .NET garbage collection paused the app for 0.41 s in those 10 seconds, the most in the run. That explains only a small part.
- **The cause is not proven.** The app itself used about 16% CPU that minute and the whole server about 40%, but one-minute
  figures can't show what a single core did for 5 seconds.

**A smaller slowdown repeats every 5 minutes.** For about 10 seconds, starting 2 minutes 10 seconds into each 5-minute block of
the clock (14:57:10, 15:02:10 and so on), the typical request took about twice as long: 372 ms against 176 ms overall. Requests over
0.6 s appeared in 10 of the 12 blocks. The 40-user run in December slowed at the same clock times, so it does not come from when
a test starts. It broke no limit. The slow spell did not fall on this pattern, so the two may be unrelated.

**The #1021 fix behaved as intended.** 54 SQL connections were open before the first burst. None of the 355 readings after it
showed a new connection. The thread pool delay never passed 114 ms.

**Session renewal.** The first sign-in sessions were renewed during the run (61 renewals), with no errors and nothing slower than
0.41 s.

**Recommendation.** Scale UAT up for the demo and the rehearsals
([#935](https://github.com/dynamisinc/pulse/issues/935)), and scale back down after. This hour on B1 saw one slow spell. No larger
size has been load-tested. This run does not prove two hours.

**Since this was written:** Tom approved the scale-up, and UAT moved to P1v3 later the same day.

## Appendix: run artefacts

- Test output: `loadtest-results/run-20261223-142147/` (40) and `run-20261223-144036/` (100 and 200), kept out of git.
- Metrics: `scripts/uat/logs/loadtest-metrics-20261223-1416.csv` and `-1435.csv`, kept out of git.
- Teardown: the exercise is archived and its sign-in link files are deleted. The test address and certificate are removed
  from the App Service. UAT was not resized for the test: it was still B1 with one instance when it ended.
- `Test-DemoReady.ps1` was not run. The demo exercise was checked only for being live and reachable. A deploy restarted
  the API after the test, so the demo's AI engine needs seeding again before use.
- 24 December run: `loadtest-results/run-20261224-145421/`, with its metrics in `metrics.csv`, kept out of git. The exercise is
  archived, its sign-in links are deleted, and the test address and certificate are removed. UAT was still B1 with one
  instance when the test ended. `Test-DemoReady.ps1` was not run; the demo exercise was checked only for being live and reachable.
