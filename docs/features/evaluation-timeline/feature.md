# Feature: Evaluation timeline & replay foundation

**Epic:** E10 — Evaluation & AAR  ·  **Phase:** 4  ·  **Feature ref:** F10.1 The timeline (foundation)
**World:** staff  ·  **Issue:** #219

## Summary
The evaluator's foundation surface: a staff-only, exercise-scoped, ordered record of everything
the information environment did — content published, participant/persona actions, controller
actions, engine actions, alerts, and storyline state changes — filterable/searchable and
replayable as a scrubbable, video-style reconstruction with an honest fidelity contract. Every
other E10 feature (metrics, live tools, AAR export) reads from this timeline; it is Wave 1 for
the whole epic.

## Requirements covered
EVL-001, EVL-002, EVL-003, EVL-004 · COR-013 (evaluator read-only), COR-018 (per-human
attribution behind shared org accounts), COR-053 (scenario time), COR-054 (EndEx / hotwash
availability), CTL-025 (takedown tombstoning — replay honors it), CTL-026 (off-platform response
marker)

## Design references
`design/handoffs/evaluator-dashboard/README.md`, `design/handoffs/evaluator-dashboard/DECISIONS.md`
(**D6-002, D6-004, D6-005, D6-006, D6-007**), `design/handoffs/evaluator-dashboard/SHELL-CONTRACT.md`
(the D7 staff shell this surface renders inside), and `design/handoffs/evaluator-dashboard/Evaluator
Dashboard.dc.html` (reference DOM: tab row, timeline rows, replay transport bar). Pre-design brief:
`docs/design/D6-evaluator-dashboard.md`. Session 7 (D6) is the final Pulse design surface — there is
no `STORY-UPDATES.md` for it (unlike D5's controller console); `DECISIONS.md`'s D6 section is the
canonical, first-pass log, so this backlog is decomposed directly from it rather than reconciling an
amendment.

> **Phasing note.** E10 is mapped to Phase 4 in the Master PRD (§4). This feature is authored now,
> ahead of that build gate, because the D6 design session just landed and the epic asked to be
> decomposed while the design is fresh — it does not pull E10 work into the active Phase 1/2
> backlog. Build sequencing still waits for Phase 4.

## Stories
| # | Story | Requirement(s) | Design | Status | Issue |
|---|---|---|---|---|---|
| 01 | Read-only staff access, live during conduct | EVL-004, COR-013 | D6-002 | In Progress: mock UI only | — |
| 02 | Timeline explorer (filters, attribution, deep-link) | EVL-001, EVL-002, COR-018, CTL-026 | D6-004 | In Progress: mock UI only | — |
| 03 | Replay player (honest fidelity) | EVL-003, COR-053 | D6-005, D6-006 | In Progress: mock UI only | — |
| 04 | Hotwash mode switch (participant-visible replay) | EVL-014, EVL-033, COR-054 | D6-007 | In Progress: mock UI only | — |
| 05 | Timeline read API (backend) | EVL-001/002/004 (partial), COR-018 | D6-004 | Complete (PR #1055) | — |
| 06 | Live timeline on the real route | EVL-001/002/004 (partial), COR-053 | D6-002, D6-004 | Complete (PR #1059) | — |
| 07 | Server-authored takedown record *(optional)* | EVL-001, CTL-025, XC-004 | none | Complete (PR #1066, #1067) | — |

**Status (24 Dec 2026).** Stories 01-04 exist only as a mock UI in `features/evaluator/` on
`services/mockData.ts`; the route `/staff/evaluate` is absent from real builds. No AC that needs live
data is done.

## Demo slice (12 Jan 2027, dev cut-off end of 6 Jan)
"Read-only, live, exercise-scoped evaluator timeline on the real route": stories 05 and 06, then 07
if time allows. It covers EVL-001 and EVL-002 only in part (no storyline or engine-state rows, no
deep-link, no off-platform rows) and EVL-004. This pulls a narrow piece of Phase 4 forward.

## Open decisions (Tom)
Stories are written on the recommended default; changing one changes only the story named.

| # | Question | Recommended default (built) | Alternative | Story |
|---|---|---|---|---|
| 1 | Who opens the timeline? | Evaluator and controller (mirrors press evaluation); planners no | Evaluator only | 05, 06 |
| 2 | Retracted / taken-down content? | Original text, labelled RETRACTED / TAKEN DOWN (staff already get taken-down posts in posts.xlsx) | Tombstone without text | 05, 06 |
| 3 | What shows in real builds? | Timeline only; mock views stay mock-only | Hide the dashboard until more is live | 06 |
| 4 | Evaluator's home? | Stays the read-only console; dashboard is a launcher entry | Dashboard becomes default | 06 |
| 5 | How is it live? | 10 s polling (no new SignalR fan-out, no participant-leak risk) | Staff-group push | 06 |
| 6 | Noise posts? | Hidden, with a toggle (background content items too) | Shown | 05, 06 |
| 7 | Build "who took it down"? | Yes, after 05 and 06, if time allows | No: takedown rows stay unnamed | 07 |
| 8 | Launcher label? | Keep "Evaluator Dashboard" | "Evaluator Timeline" | 06 |
| 9 | Silent rewrites of articles? | Not listed (visible revisions only) | List them, labelled SILENT REWRITE (useful to evaluators) | 05 |

## Dependencies
E1 telemetry (`XC-004` v0 event schema) — the timeline is a read model over that event stream.
Consumes fired-inject and controller-dial events from `world-steering`/`inject-queue` (E7), engine
events from E8, off-platform markers (`CTL-026`, `world-steering`), and takedown tombstones
(`CTL-025`, `posts`). Renders inside the D7 staff shell (header/toolstrip are shell-owned) and, in
Replay, re-renders the D1 social-app and D2 portal participant skins read-only.

## Design notes
Staff world throughout — COBRA (`@/theme/styledComponents`), MUI 9, desktop-first, never confusable
with a participant view. Read-only is expressed by the *absence* of steering affordances (D6-002,
the `COR-015` pattern extended to evaluators), never a disabled control. The replay player renders
participant surfaces (Portal/Pulse) *inside* the evaluator frame using the real D1/D7 participant
anatomy (green compliance banners, alert bar, channel strip) — that inner "stage" is a faithful skin
render, not a COBRA-themed substitute; it is the one place a staff surface deliberately quotes the
participant world, and it must stay visually contained (a bordered/shadowed stage, never bleeding
into the outer staff frame — the D0 §2 cardinal rule). NFR-001 is a hard constraint across the whole
feature: every state/severity encoding (fidelity chip, jump seam, hotwash tag) is word + shape +
color together, never color alone.
