# Feature: Direct messages

**Epic:** E2 — Social Network  ·  **Phase:** 1  ·  **Feature ref:** F2.7
**World:** participant (with a staff read and reply surface)  ·  **Issue:** #89

## Summary
1:1 direct messages: citizen tips to officials, participant coordination, and targeted
misinformation or social engineering from a persona. Controllers and evaluators can see them, and
participants are told so.

## Requirements covered
SOC-060, SOC-061, SOC-062, with SOC-006/COR-018 (org accounts, later), NFR-007 disclosure, XC-004
telemetry, XC-002, COR-001, COR-015, COR-053, NFR-001/002/004/009.

## Design references
`docs/design/D1-social-app/README.md` §7 (two-pane, 952px, own bubbles accent; featured beat: the
Newsline 7 reporter verification exchange). D1-011 (observer: composer absent).

## Release scope
Customer demo 12 Jan 2027; development cut-off end of 6 Jan 2027.
- **Demo core** (01-06, 11): text-only 1:1 DMs, polling delivery, controller reply as persona, staff read,
  disclosure, demo reset. Ships **off** (`DirectMessages:Enabled=false`) until signed off.
- **Later** (07-10): push delivery, notification rows, org account identities, takedown and export.
- **Drop order if time runs short:** 11 (clear by hand), then the new-conversation form in 05. Do not drop
  03 or 06 while participants can send.

## Stories
| # | Story | Requirement(s) | Scope | Status | Issue |
|---|-------|----------------|-------|--------|-------|
| [01](01-direct-messages.md) | Data model and participant API | SOC-060 | Demo core, W1 | Not Started | #114 |
| [02](02-dm-use-cases.md) | Controller sends and answers as a persona (API) | SOC-061 | Demo core, W2 | Not Started | #115 |
| [03](03-dm-observability.md) | Staff read API | SOC-062 | Demo core, W2 | Not Started | #116 |
| [04](04-participant-messages-ui.md) | Messages page (participant) | SOC-060/061 | Demo core, W2 | Not Started | — |
| [05](05-staff-dm-console.md) | Direct messages page (staff) | SOC-062/061 | Demo core, W3 | Not Started | — |
| [06](06-ground-rules-disclosure.md) | Ground-rules disclosure | NFR-007 | Demo core, W1 | Not Started | — |
| [07](07-realtime-delivery.md) | Realtime delivery | SOC-060 | Later | Not Started | — |
| [08](08-dm-notifications.md) | Notification center entries | SOC-070 | Later | Not Started | — |
| [09](09-org-account-dms.md) | DMs as an organization account | SOC-006 | Later | Not Started | — |
| [10](10-dm-moderation-and-export.md) | Takedown and after-action export | XC-010 | Later | Not Started | — |
| [11](11-demo-reset.md) | Demo reset archives DMs | XC-010 | Demo core, W2 | Not Started | — |

## Open decisions
The stories are written to the recommended default. A different answer changes the named story.

**Decided 2026-12-26:** build to the recommended defaults (OD-1..OD-8). Still open: the story-01 EF
migration needs Tom's explicit sign-off before merge, and the 06 disclosure wording needs approval.

| ID | Question | Recommended default | Other options and what they cost |
|----|----------|---------------------|----------------------------------|
| OD-1 | Who may DM whom? May a participant open a DM to any persona, or only reply? | Any participant may open a DM to any persona in the exercise, including other participants' personas. Controllers may open one to anyone. | **Reply only to non-participant personas:** no unprompted tips, so the SOC-061 tip case needs a controller to start it. **Open only to "accepts DMs" personas:** real-platform feel, but a new persona setting and a second migration column; not by 6 Jan. |
| OD-2 | Can controllers send DMs as a persona, and is it demo core? | Yes, demo core (02, 05). Never as a persona a participant holds. | **Later:** saves 02 and most of 05, but tips to personas go unanswered and the featured vector beat cannot be shown. **Also allow sending as a participant-held persona:** staff could put words in a trainee's name. |
| OD-3 | Does a tip to a persona need an answer, and where is it seen? | Not required. It shows as "Needs reply" on `/staff/messages`; no timer, no queue item, no engine trigger. | **Console badge or queue item:** nothing gets missed, but it edits the console and adds to the CTL-034 decision budget. **Engine auto-reply:** E8 work, brings NFR-005/ADP-024 in; not for this release. |
| OD-4 | Retention and evaluator visibility: live or after, read-only? | Controllers and evaluators see DMs live; evaluators read-only; planners not at all. Kept for the life of the exercise, soft delete only, no purge tool yet. | **After EndEx only for evaluators:** more private, but they cannot observe in the moment and 03 needs a lifecycle gate. **Purge-on-request now:** meets more of NFR-007, adds a story. |
| OD-5 | Must the NFR-007 disclosure ship with DMs? | Yes. Standing line on Messages plus a ground-rules guide page (06). The wording needs approval. | **Rely on a verbal brief:** covert monitoring of private-looking messages; SOC-062 says participants are told. |
| OD-6 | Visible in the demo, or hidden behind a switch? | Merge dark. One server switch, off by default, plus the staff nav entry in `offeredFeatures.ts`. Turn on in UAT after sign-off; decide on the demo by 6 Jan. | **On from merge:** a half-built tab is visible during rehearsals and the freeze. **Per-exercise setting:** best long term, but adds a settings column, UI and more work. |
| OD-7 | Group DMs? | Out (SOC-060 calls them stretch). The schema holds exactly two personas. | **Plan for groups now:** a member table and per-member rules; larger migration and isolation surface for an unscheduled feature. |
| OD-8 | Message length limit? | 1,000 characters, text only. | 280 like posts is tight for a reporter exchange; media in DMs adds access-checked media work. |

## Dependencies
E1 sessions, isolation and clock (shipped); E7 persona operation (shipped); identity-auth-roles/09 for 09.
Consumed later by E7 monitoring (CTL-030) and E10.

## Design notes
Two worlds: 04 and 06 are participant (brand skin); 05 is staff (COBRA). Membership follows the **persona**,
not the person: rebinding a persona to another account hands over its history. Official replies by DM do not
count as storyline responses (the engine observes posts only).
