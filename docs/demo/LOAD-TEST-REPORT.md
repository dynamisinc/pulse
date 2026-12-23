# Pulse UAT load-test report

Measured on 23 December 2026 for [#933](https://github.com/dynamisinc/pulse/issues/933), as part of
[#547](https://github.com/dynamisinc/pulse/issues/547)
(story [post-demo-feedback/01](../features/post-demo-feedback/01-load-test-report.md)).
Runbook: [`tools/Pulse.LoadTest/README.md`](../../tools/Pulse.LoadTest/README.md).

**Question.** How many participants does UAT carry today, where does it bend, and what does a real exercise need?

**Answer.** On its current B1 server, UAT carried 40 participants comfortably. It got through 100, but posting stalled for
about 30 seconds. It could not carry 200. Don't run 100 people on B1: move to a bigger server and repeat the 100-user
test on it first.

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

Latency in milliseconds. "Error" means a non-2xx answer or no answer within 30 s.

| Measure | 20 users | 40 users | 100 users | 200 users |
|---|---|---|---|---|
| Users joined / connected at start | not run | 40 / 40 | 100 / 100 | 200 / 200 |
| Step outcome | not run | completed | completed | stopped after 171 s: error rate 100% |
| `POST /api/posts` (all) p50 / p95 / p99 | | 165 / 558 / 1,136 | 235 / 10,079 / 14,661 | 5,388 / 30,020 / 30,051 |
| `POST /api/posts` error rate | | 0% | 0% | 21.4% |
| Burst posts (controller) p95 | | 652 | 12,158 | all 42 failed |
| `GET /api/feed` p50 / p95 / p99 | | 158 / 398 / 798 | 236 / 1,998 / 12,103 | 5,810 / 30,014 / 30,026 |
| `GET /api/feed` error rate | | 0% | 0.04% (1 of 2,419) | 16.8% |
| Reactions p50 / p95 / p99 | | 159 / 514 / 839 | 227 / 1,853 / 6,470 | 4,977 / 30,004 / 30,016 |
| Reactions error rate | | 0% | 0% | 6.8% |
| Join p50 / p95 (ramp) | | 163 / 391 | 113 / 362 | 273 / 4,483 |
| Join errors (429s) | | 0 | 0 | 0 |
| Fan-out lag p50 / p95 / max | | 0.5 / 49 / 340 | 7 / 91 / 481 | 0.7 / 233 / 897 |
| Frames delivered / late (>2 s) / dropped | | 12,784 / 0 / 0 | 46,951 / 0 / 0 | 32,009 / 0 / 0 |
| Reconnects / closed / connect failures | | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| App Service CPU % avg / max | | 39 / 59 | 61 / 88 | 98 / 99 |
| App Service memory % avg / max | | 82 / 84 | 83 / 85 | 87 / 89 |
| HTTP 5xx (count) | | 0 | 0 | 0 |
| App connections max | | not available | not available | not available |
| SQL CPU % avg / max | | 4 / 8 | 10 / 12 | 21 / 26 |
| SQL workers % max | | 3 | 4 | 8 |
| SQL data IO % max | | 0 | 0 | 0 |

Azure metrics are one-minute averages, so short spikes don't show. The 200-user figures cover under 3 minutes.
"Fan-out lag" runs from when the post was accepted. It excludes the wait to be accepted, so it stays low even when
posting is slow.

**NFR-002 bar** (feeds stay smooth and readable at 120 posts/min): met at 40 users. Not met at 100, because of the
stall. Not met at 200.

**AI engine.** The model was called about once every 3 minutes: 9 calls across both runs (7,459 input and 598 output
tokens), averaging 5.9 s, with the slowest at 19 s. The 40-user and 100-user steps each published 3 AI posts. This shows
the app coping with light AI use, not heavy use. The server has no price set for this model, so it reported no cost.

## 3. Where it bends, and why

- **First step below the bar: 100 users.** For about 30 seconds during the burst (14:47 UTC), 104 requests took between
  5 and 21 seconds. No stop rule tripped. CPU averaged 64% in that minute and the cause is not known, so a bigger
  server may not fix it on its own. Filed as [#1013](https://github.com/dynamisinc/pulse/issues/1013).
- **First step to trip a stop rule: 200 users.** App Service CPU was at 99% and requests timed out after 30 s.
- **The database was not the limit.** Its CPU peaked at 26%.
- **Memory has little room.** B1 sat at about 80% with almost no users, and rose only slightly under load.
- **Live updates held up.** No update was late or lost in any step.
- **Sign-in limits (#934): no 429s.** The limit on the day was 200 joins a minute per address. The test joined 25 a
  minute, so it did not test 100 people signing in at once.
- **Feed reads** return at most the newest 200 posts (`FeedTake` = 200 in the deployed commit).

## 4. Recommendation: size and scale

Keep **one instance**. The AI engine and the live connections keep their state in one process, so a second instance would
break both. Use a bigger instance instead.

| Participants | App Service plan | SQL | List price per hour / month | Basis |
|---|---|---|---|---|
| 40 | B1 | as today | $0.018 / $13 | Measured |
| 100 | P1v3 (2 vCPU) as a starting point | as today | $0.17 / $124 | **Not tested.** B1 was not enough |
| 200 | P2v3 (4 vCPU) as a starting point | as today | $0.34 / $248 | **Not tested.** B1 ran out of CPU |

Prices are Azure's retail list for Linux in Central US, December 2026, at 730 hours a month, for the App Service only.
Scaling up for a day and back down costs a few dollars.

**Before the 8 January rehearsal and the 12 January demo**

1. Get App Service quota for P1v3 and P2v3 in Central US
   ([#935](https://github.com/dynamisinc/pulse/issues/935)). Nothing above B1 is possible without it.
2. Repeat 100 users on P1v3, after #322. Use P2v3 if CPU stays above about 70% or the stall comes back.
3. Look into the stall (#1013) whatever the size.

## 5. One-slide summary

> **Pulse under load (UAT, 23 Dec 2026)**
>
> - Tested 40, 100 and 200 simulated participants with real sign-ins, live feeds, 120 posts/min bursts and the AI on.
> - **Carried 40 comfortably:** posting p95 0.56 s, no errors, no lost updates.
> - **100 got through with a 30-second stall.** 200 overloaded the server.
> - Measured on today's single small server (B1). For 100 people, move to a bigger one and test again first.

## Appendix: run artefacts

- Test output: `loadtest-results/run-20261223-142147/` (40) and `run-20261223-144036/` (100 and 200), kept out of git.
- Metrics: `scripts/uat/logs/loadtest-metrics-20261223-1416.csv` and `-1435.csv`, kept out of git.
- Teardown: the exercise is archived and its sign-in link files are deleted. The test address and certificate are removed
  from the App Service. UAT was never resized: it is still B1 with one instance, and `/health` answers normally.
- `Test-DemoReady.ps1` was not run. The demo exercise was checked only for being live and reachable. A deploy restarted
  the API after the test, so the demo's AI engine needs seeding again before use.
