# Pulse accessibility audit record

**Date tested:** 2026-12-25 · **Issue:** #680 · **Requirement:** NFR-001, Revised Section 508 (36 CFR 1194)

This is a record of what was tested and what was found. **It is not an Accessibility Conformance Report
(ACR / VPAT) and it does not claim conformance.** The ACR comes after the manual tests in section 5.

Revised Section 508 incorporates WCAG 2.0 Level A and AA. We test against WCAG 2.1 A and AA, which
contains it.

## 1. What was tested, and how

| | |
|---|---|
| Build | Frontend at `main` 05901ad5 plus the fixes in the pull request that adds this file |
| Data | Mock data, no server. The Vite development server from `tools/guide-screenshots/serve.mjs` |
| Browser | Chromium 159, headless, on Linux, driven by Playwright |
| Rules | axe-core 4, tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa` and `best-practice` |
| Views | 1280x900; 320x640 (the width of a 1280px window at 400% zoom); 320x640 with the WCAG 1.4.12 text spacing |

At each view a script also looked for page-level sideways scroll, controls or text outside the
screen, cut-off text, and headings. On the controller console, the planner page and the evaluator
dashboard it pressed Tab up to 60 times and checked by script that a focus style was present at each stop. It also
listed elements that react to a mouse click and cannot take keyboard focus, which were then reviewed.

**Player screens:** sign in, feed, composer, a post with replies, explore, notifications, pinned,
alert bar, portal, outlet home, article, weather, press.

**Staff screens:** staff and organization sign in, back from a work account, controller console (live world, run sheet, add
item, Excel import, review queue, persona picker, engine and usage panels), exercise report, exercise
management, participants, channel content, weather zones, portal setup, top stories, exercise
settings, evaluator dashboard (four tabs).

## 2. Found and fixed

| Where | Problem | WCAG |
|---|---|---|
| Every staff page | At 400% zoom the header ran off the screen, with Account and Sign out out of reach | 1.4.10 |
| Persona picker (Ctrl+K) | Wrong roles: a screen reader could not relate the search box, the list and the rows, and each option hid a second button | 1.3.1, 4.1.2 |
| Persona picker | The selected filter was 1.5:1, close to invisible; the Pin buttons were also too light | 1.4.3 |
| Controller console | Text under 4.5:1: selected noise level, held items, engine stopped, failed items, review badge, role line in the header | 1.4.3 |
| Controller console | At 1280px a long exercise name covered the scenario clock | Not a WCAG failure at this size, but it hid information |
| Controller console at 320px | Run sheet buttons spilled out of their panel and became unreadable | 1.4.10, 1.4.3 |
| Evaluator dashboard | Storyline tiles and the replay position worked with a mouse only | 2.1.1 |
| Evaluator dashboard | No page heading, bars without a name, text under 4.5:1, content cut off at 320px | 1.3.1, 4.1.2, 1.4.3, 1.4.10 |
| Report, people, exercises and import tables | Scrolled sideways, but the keyboard could not scroll them | 2.1.1 |
| Weather zones, staff sign in | No page heading; no main landmark | 1.3.1 |
| Evaluator replay | Space on any button started playback and did not press the button | 2.1.1 |
| Planner, switcher and account pages | Loading spinners without a name | 4.1.2 |
| Portal masthead | A long name was cut off with wide text spacing | 1.4.12 |

After the fixes, no screen in section 1 had a serious or critical axe violation of a WCAG rule that
was not reviewed (section 4), and none scrolled sideways at 320px, tables excepted (WCAG 1.4.10
allows tables to).

## 3. Automated gate

- **Every pull request:** `src/frontend/src/test/a11y/` renders whole player and staff screens in
  jsdom and fails on a serious or critical axe violation. Many component suites do the same. jsdom
  cannot check contrast or layout.
- **Nightly:** `src/frontend/e2e/accessibility.spec.ts` checks 20 screens in Chromium at 1280x900 and
  320x640, with contrast and sideways scroll. Its baseline of accepted issues is empty.

Automated rules find only part of the possible WCAG failures. A pass is not conformance.

## 4. Reviewed, and still open

Accepted after review:

- `label-content-name-mismatch` (WCAG 2.5.3 Label in Name) on the Like, Reply and Repost counts
  of 1,000 and up ("1.4K", named "Like, 1.4 thousand (1,450)") and on the Notifications and
  Messages unread badges. The name holds the visible word. The review buttons ("Approve (A)")
  pass: axe ignores the bracketed key.
- Portal social posts are shortened to two lines. Each links to the full post.

How the automated gates treat these (changed with F5, the press toolbar fix):

- Every axe test in Vitest, and the nightly browser run, now runs `label-content-name-mismatch`.
  The Vitest tests all go through `src/frontend/src/test/axe.ts`. One of them names its own rule
  list (the news outlet home's landmark check), which overrides the helper's settings, so it lists
  this rule too. Before F5 the Vitest runs never did: in jsdom the rule needs a canvas, it threw, and axe skipped
  it without failing. The nightly run had it turned off.
- The accepted elements above are excused one by one, by selector, in
  `src/frontend/src/test/a11y/acceptedAxeFindings.ts`. Both gates read that list. The rule still
  runs on everything else on those screens.
- A Vitest axe test now fails when axe cannot run a rule. The one exception is
  `aria-hidden-focus`, which needs `document.elementFromPoint`; jsdom has none. The nightly
  Playwright run checks it, but only on the screens it lists. Screens and states that only Vitest
  renders (dialogs, press screens, editor states, and others) are not checked for it anywhere.
- The nightly change has not run yet. The first nightly after the merge may find Label in Name
  failures that jsdom cannot see.

These are automated checks. Passing them does not show conformance.

Still open, minor or moderate:

- The "Notifications" tab label is cut by a few pixels at 320px. Its full name is announced.
- A label on the participants page ("Or type your own word") is cut at 320px with wide text spacing.
- The report has a header and a footer landmark inside another landmark, and its images are marked
  decorative while they point to their printed description.
- On the desktop console the run sheet is announced as two nested regions with the same name.
- Run sheet rows and review cards can be selected by mouse on the row itself. Every action in them
  has its own button, and the console has shortcut keys.

## 5. Not tested. This needs a person

- **Screen readers.** No test with NVDA, JAWS or VoiceOver (macOS and iOS) has been done. The most
  important cases are the live feed, the alert bar, the review queue timers and the persona picker.
- Eight of the nine sections of exercise settings. Only Identity & schedule was opened in the browser.
- Real browser zoom, Windows high contrast, voice control, and any browser but Chromium.
- A keyboard-only run through a whole exercise by a person.
- Each exercise brand skin. Contrast was measured with the default brand only.
- Media that customers upload: captions, transcripts and the quality of alt text (WCAG 1.2, 1.1.1).
- A real server with live traffic. All of this ran on mock data.
- PDF output from the report page.
- The Section 508 chapters beyond WCAG: functional performance criteria (chapter 3) and support
  documentation and services (chapter 6).

## 6. When to test again

Repeat sections 1 and 5 before each release, and when a screen changes materially. Update this record
and then the ACR (`docs/compliance/ACR-Pulse.md`, not written yet). A new screen joins both gates.
