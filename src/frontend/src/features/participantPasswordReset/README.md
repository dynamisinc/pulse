# participantPasswordReset

Participant "Forgot password?" and set-password pages (identity-auth-roles story 21, #576;
Tom's decision 6, 2026-12-15). PARTICIPANT world: the sign-in page's brand-neutral skin
(`login/pages/ParticipantSignInPage.module.css`), no COBRA, no `@mui/*`, product label only (never the
exercise name). Pre-auth routes in `app-shell/routes.tsx`: `/forgot`, `/reset`.

- `pages/ParticipantForgotPasswordPage.tsx` - email form. 202 and every 4xx except 429 show ONE
  confirmation ("ask your exercise controller" fallback); 429 and 5xx have their own copy; never a link.
- `pages/ParticipantResetPasswordPage.tsx` - token from `#token=` (stripped from the address bar) or from
  router state (`{ resetToken }`, the temporary-password sign-in); New + Confirm, 8+ character guidance,
  policy-code messages, uniform invalid-token message, success with a Sign in link to `/login`.
- `resetToken.ts` - reads the token; never a query string, never logged.
- `services/participantPasswordService.ts` - `POST /auth/participant/password/forgot` and the shared
  `POST /auth/password/reset`; `USE_MOCK_DATA` adapters (sentinels documented in the file header).

A temporary-password sign-in (`POST /auth/login` answering `{ passwordChangeRequired, resetToken }`) is
handled in `login/pages/ParticipantSignInPage.tsx`, which navigates here with the token in router state.
