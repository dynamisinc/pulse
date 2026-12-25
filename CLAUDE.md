# CLAUDE.md - AI Assistant Guide

> **Project:** Pulse - Simulated Media Environment for EM Exercises
> **Status:** Scaffold (Phase 1 build starting)
> **Family:** Dynamis (sibling to Cadence & COBRA)

## What is Pulse?

Pulse simulates the information ecosystem participants experience during an
emergency-management exercise: a fake social network, local news portals, TV /
newspaper / wire outlets, and a weather service. Controllers and evaluators drive
and observe it from Cadence-style **staff consoles**.

Read [`docs/design/D0-FOUNDATIONS.md`](docs/design/D0-FOUNDATIONS.md) before any
design or UI work — it is the shared context for every surface.

## The cardinal rule: two worlds

Pulse has two visual worlds that must never blur into each other:

| | Participant world (the fiction) | Staff world (the machine) |
|---|---|---|
| Feel | Consumer apps — warm, familiar, brandable | Cadence operator tooling — dense-on-purpose |
| Theming | Per-exercise brands, per-outlet skins | Fixed **COBRA** system look |
| Rule | **Nothing breaks fiction**; no default MUI look | **Never confusable** with a participant view |

- **Participant surfaces** (social, portal, outlets, weather) are heavily skinned.
  They must NOT read as an enterprise app. Do **not** apply the COBRA staff theme to
  them — each brand mounts its own theme within its route subtree.
- **Staff surfaces** (controller console, evaluator dashboard) use COBRA, exactly
  like Cadence.

## Tech stack (latest stable; ahead of Cadence)

| Technology | Version | Notes |
|------------|---------|-------|
| React | 19.x | UI framework |
| TypeScript | **6.0.x** | Pinned <6.1: `typescript-eslint` has no stable TS 7 support yet |
| Vite | 8.x | Build tool (Rolldown; dev server on **5198**) |
| Material-UI | **9.x** | Component library (skinned on participant paths) |
| FontAwesome | 7.x | **Icons (MANDATORY)** — never `@mui/icons-material` |
| React Query | 5.x | Server state |
| Axios | 1.x | HTTP client (`src/core/services/api.ts`) |
| React Router | 7.x | Routing |
| Vitest + RTL | 4.x / 16.x | Testing |

> **Divergence from Cadence.** The design doc (D0 §1) names MUI 7 "same as Cadence";
> Pulse was deliberately taken to **latest stable** (MUI 9 / TS 6 / Vite 8), so it now
> leads Cadence (MUI 7 / TS 5 / Vite 7). The COBRA theme + components under `theme/` are
> the **MUI 9 port**. When sharing code with Cadence, mind the MUI major gap.
> **TS 7:** bump `typescript` to 7.x once `typescript-eslint` ships stable support.

### MUI 9 gotcha: system props are `sx`-only

MUI 9 removed direct system style props from layout/typography components. Put them in
`sx`, not as top-level props (this differs from Cadence's MUI 7):

```tsx
// ❌ MUI 7 style (breaks type-check on MUI 9)
<Stack alignItems="center" flexWrap="wrap"><Typography fontWeight={700} /></Stack>
<Box padding="18px" />

// ✅ MUI 9
<Stack sx={{ alignItems: 'center', flexWrap: 'wrap', gap: 1 }}>
  <Typography sx={{ fontWeight: 700 }} />
</Stack>
<Box sx={{ padding: '18px' }} />
```

`direction` / `spacing` (Stack), `variant` / `color` (Typography), and `maxWidth`
(Container) remain valid own-props.

A .NET backend is expected later (real-time feeds, staff APIs), mirroring Cadence's
`*.Core` / `*.WebApi` split. Not present yet.

## Project structure

```
src/frontend/src/
├── core/
│   ├── services/api.ts        # Shared axios instance (VITE_API_URL)
│   └── utils/validateEnv.ts   # Startup env validation
├── theme/                     # COBRA styling system (STAFF surfaces)
│   ├── cobraTheme.ts          # MUI theme + palette augmentations
│   ├── CobraStyles.ts         # Spacing/padding constants
│   └── styledComponents/      # CobraPrimaryButton, CobraTextField, ...
├── features/
│   └── home/                  # Scaffold landing page
├── App.tsx                    # Theme + Router + Query + Toasts
└── main.tsx
```

New surfaces should follow the Cadence feature pattern:

```
features/{surfaceName}/
├── components/
├── pages/
├── hooks/
├── services/
├── types/
└── README.md
```

## Code conventions

### COBRA styling (staff surfaces only)

```tsx
// ❌ NEVER on a staff surface
import { Button, TextField } from '@mui/material'

// ✅ ALWAYS on a staff surface
import { CobraPrimaryButton, CobraTextField } from '@/theme/styledComponents'
```

Available COBRA components: `CobraPrimaryButton`, `CobraSecondaryButton`,
`CobraDeleteButton`, `CobraLinkButton`, `CobraTextField`. Spacing/padding via
`CobraStyles`.

### Icons (everywhere)

```tsx
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPlus, faTrash } from '@fortawesome/free-solid-svg-icons'

<FontAwesomeIcon icon={faPlus} />
```

Never import from `@mui/icons-material`.

### Naming

- Components / Types: `PascalCase`
- Variables / functions: `camelCase`
- Hooks: `useCamelCase`

### Formatting (enforced by ESLint)

2-space indent · single quotes · no semicolons · trailing commas (multiline) ·
100-char line warning. Run `npm run lint:fix` before committing.

## Design non-negotiables (from D0 §4)

1. **Accessibility (NFR-001):** WCAG 2.1 AA on participant + evaluator surfaces. We must be able to
   attest to Section 508 (#680), so staff surfaces count too. A new screen joins the gate in
   `src/frontend/src/test/a11y/` (every PR) and `e2e/accessibility.spec.ts` (nightly). What was
   tested, and what still needs a person: `docs/compliance/ACCESSIBILITY-AUDIT.md`. Never claim
   conformance from the automated gate alone.
   Severity/alert states **never color-only**.
2. **Scenario time only (COR-053):** every timestamp participants see is scenario
   time — never wall-clock.
3. **Verification is a trainable signal (SOC-052):** lookalike unverified accounts
   must be visually possible (impersonation training).
4. **Persistent alert bar (PRT-010):** the EAS analog across all channels;
   severity-styled, not color-only.
5. **Burst legibility (SOC-071, NFR-002):** feeds stay smooth/readable at 120
   posts/min. The stress is the training; jank is not.
6. **Mobile:** participant surfaces mobile-first; staff surfaces desktop-first.
7. **Watermark readiness (NFR-008):** high-risk templates reserve an "EXERCISE"
   watermark slot.

## Agents & the story backlog

Pulse carries a small set of Claude Code subagents in `.claude/agents/`, plus a docs-as-code
backlog decomposed from the epics:

| Agent | Use for |
|-------|---------|
| `story-agent` | Decompose epics into buildable stories under `docs/features/`; write `implementation.md`; fold in design-review amendments (`STORY-UPDATES.md`); mirror to GitHub issues. |
| `frontend-agent` | Build web surfaces (both worlds) on the React 19 / MUI 9 / COBRA stack. |
| `backend-agent` | Build `Pulse.WebApi` on .NET 10 / EF Core 10 / ASP.NET Core: minimal-API feature slices, EF entities + migrations, exercise-scoped data access (`IExerciseScoped` + `PulseDbContext` central filter), XC-004 telemetry, SignalR — behind the orchestrator-owned `Program.cs`. |
| `testing-agent` | Vitest coverage — isolation, scenario-time, and telemetry first; backend/e2e later. |
| `code-review` | Review a diff against the two-worlds rule, exercise isolation, and the story's ACs; the orchestration review gate. |

The backlog lives in `docs/features/{feature-slug}/` (`feature.md` + `implementation.md` +
`NN-<slug>.md` stories), sourced from the epics (`docs/00-MASTER-PRD.md` + `docs/01…11`) and the
design briefs/amendments (`docs/design/`). GitHub mirroring is an Epic → Feature → Story sub-issue
hierarchy — see [`docs/GITHUB_TRACKER.md`](docs/GITHUB_TRACKER.md) and
[`docs/FEATURE_ORCHESTRATION_PLAYBOOK.md`](docs/FEATURE_ORCHESTRATION_PLAYBOOK.md).

## Pull requests

- **Request a GitHub Copilot review on every PR** as soon as it opens (GitHub MCP `request_copilot_review`,
  or add Copilot as a reviewer in the UI). Request it again after a push that changes code substantially.
  It is Tier-1 review alongside the `code-review` agent
  ([`docs/ORCHESTRATION_MECHANICS.md` §3](docs/ORCHESTRATION_MECHANICS.md)). Fold its findings before
  merge: fix them, or reply on the thread with why not.

## Common tasks

**Verify the frontend compiles** without killing a running dev server:

```bash
npm run type-check   # or: npm run build:check
```

Use `npm run build` only for deployment validation.

**View a staff page on mock data** (for example `/staff/console/report`). The dev server
(`npm --prefix src/frontend run dev`, port 5198) signs you in as the mock participant. For a
staff page, temporarily edit `MOCK_SESSION_BASE` in `src/frontend/src/core/auth/mockSession.ts`:

```ts
world: 'staff',      // was 'participant'
role: 'controller',  // was 'participant'
```

Change **both** fields. A staff role in the participant world fails the role/world check
(`normalizeBody`), which sends you to `/login` with "resolveSession failed" in the console.

For the **org-scope** console (People, Exercise Management at org scope, #967), change four:

```ts
exerciseId: null,    // was 'ex-mock-0001'
world: 'staff',      // was 'participant'
scope: 'org',        // was 'exercise'
role: 'orgAdmin',    // was 'participant'
```

The mock `/exercise-context` then answers 404, as the server does for an org session. Revert
the file before committing.

## FAQ

**Q: Should participant surfaces use COBRA components?**
A: **No.** COBRA is the staff-world look. Participant surfaces are per-brand skins
and must never read as an enterprise app.

**Q: Which icon library?**
A: FontAwesome only.

**Q: What time do participants see?**
A: Scenario time, always (COR-053).

**Q: Where do design requirements live?**
A: `docs/design/` (foundations + per-surface briefs D1–D6) and the epic docs.
