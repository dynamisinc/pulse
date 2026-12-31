# Story: Exercise branding on the sign-in page

**Feature:** Exercise configuration  ·  **Epic:** E1  ·  **Phase:** 1  ·  **Status:** Complete
**Requirements:** COR-030, PRD 01 "Participant first login" ("a clean, brandable login page"), NFR-001

## Context
Each exercise has its own address, so its sign-in page is its front door. The brand name and colors already
existed for use after sign-in; this adds a logo and shows all of them on the participant sign-in pages.

## Acceptance criteria
- [x] A planner sets a logo beside the brand name and colors, sees a preview, and can remove it.
- [x] Sign in, personal link, group link, forgot password and reset password show the logo (or the brand
  name) and the colors. The staff sign-in page keeps the COBRA look.
- [x] With nothing set, or when the branding cannot be read, the pages look as they did before.
- [x] Any color stays readable: button text is black or white, whichever reads better on the fill; links,
  labels and focus rings use the color darkened to at least 4.5:1 on white; the card stays white.
- [x] `GET /api/auth/participant/branding` needs no session. It returns the brand name, three colors and a
  read URL for the logo image of the exercise at that address, and nothing else.
- [x] The logo must be an image of the same exercise. A copied exercise gets its own copy of it, and a reset
  keeps it.

## Notes
- `Exercise.BrandLogoMediaId` has no foreign key: the media row already refers to its exercise, so a key
  back would be a cycle. Reads go through the exercise filter, and a missing file shows no logo.
- The logo is not yet used after sign-in or in the installed app's icon (`BrandTokens.logo` is the place).
