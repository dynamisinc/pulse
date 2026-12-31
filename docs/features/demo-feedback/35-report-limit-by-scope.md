# Story: Exercise report and export: the limit counts the chosen time window

**Feature:** Demo feedback cut  ·  **Phase:** 1  ·  **Status:** Complete
**Requirements:** EVL-030 (lite), EVL-031  ·  **Decisions:** amends DF-43; DF-42, DF-44, DF-45 unchanged  ·  **Issue:** #845
**Stack:** backend, frontend  ·  **Depends on:** 30, 31

## Context

The report and the post export refused any exercise with more than 50,000 posts, counted over the whole exercise. No
filter could bring it under, and each refusal pointed at the other. An exercise rehearsed for weeks lost both.

## Decision

- **DF-43, amended.** The 50,000 limit counts the posts the request covers: those in the time window, plus the 30
  minutes after `to` that the inject-response search reads (DF-42). Without a window it is the whole exercise, as before.

## Acceptance criteria

- [x] A window under the limit builds in an exercise over it. Only that window is read; what its sections need from
      outside (an inject delivered earlier, the author a reply answers, the authors a lookalike is matched against, the
      latest day, the set-up count) comes from small queries.
- [x] Over the limit, the 413 says how many posts there are and to choose a shorter time window, and carries `latestDay`.
- [x] After a 413 the From / To fields and **Latest scenario day** still work.
- [x] `GET /api/staff/exports/posts.xlsx` takes the same `from` / `to`. The limit counts the posts in it. The report page
      has **Export posts**, which uses its window.
- [x] The summary still includes noise; sources still narrow only the record.

## Out of scope

Raising the limit, purging posts, and leaving practice exercises out of exports.
