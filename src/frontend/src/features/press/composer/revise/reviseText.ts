/**
 * features/press/composer/revise/reviseText.ts
 * The words of the revise flow (press-room story 11). Server error text is never shown
 * (NFR-004). World: participant.
 */

export const UPDATE_LABEL = 'Update this release'

export const NOTHING_CHANGED_REASON = 'Change something on the sheet to update this release.'
export const UPLOADING_REASON = 'Wait for the upload to finish.'
export const HELD_IMAGE_REASON = 'Describe the new image before you update.'
export const RESOLVE_CONFLICT_REASON = 'Load the latest version before you update.'

export const IN_DOUBT_TEXT = 'We could not confirm whether the update was posted. Your text is '
  + 'still on the sheet. Check the release page before you try again.'

/** The one thing a conflict says aloud: the heading that takes focus says the rest. */
export const NOT_OVERWRITTEN_TEXT = 'Nothing has been overwritten.'

export const HELD_TEXT = 'The wire is holding changes to this release right now. Nothing was '
  + 'posted and your text is still on the sheet. Try again in a moment.'

export function markerNote(time: string): string {
  return `A public \u201cUpdated ${time}\u201d marker will appear on this release.`
}

export function refusalText(status: number | null): string {
  switch (status) {
    case 400: return 'The wire could not accept this update. Check the headline, contact and attachments.'
    case 401:
    case 403: return 'Your account cannot update this release.'
    case 404: return 'This release is no longer available to update.'
    case 413: return 'Something on the sheet is too large to send. Remove the last attachment or image.'
    case 422: return 'Something on the sheet was not accepted. Remove the last attachment or image.'
    case 423:
    case 503: return 'Updates are paused right now. Your text is still on the sheet.'
    case 429: return 'The wire is busy. Wait a moment and try again.'
    default: return 'The update did not go through. Your text is still on the sheet.'
  }
}
