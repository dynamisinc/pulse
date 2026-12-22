/**
 * features/press/composer/sheet/identityNote.ts
 * The one sentence shown when another tab signed in as someone else (crossTabSessionSync): the
 * sheet refuses every release write and upload (they would carry the other identity's token) and
 * asks for a reload. Shared by autosave, the image upload and the PDF attach.
 */

export const IDENTITY_CHANGED_NOTE
  = 'You signed in as someone else in another tab, so nothing more is saved or uploaded from '
  + 'this page. Reload to continue.'
