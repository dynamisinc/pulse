/**
 * features/exerciseLifecycleAdmin/exerciseAddress.ts
 * ---------------------------------------------------------------------------
 * What the create form can say about a new exercise's web address BEFORE it exists (#679).
 * The server decides the address; this only previews it, so it mirrors
 * `ExerciseCreationService.Slugify` and never claims more than "will be ... if it is free".
 *
 * World: STAFF. Pure functions.
 */

/** `ExerciseCreationService.MaxGeneratedSlugLength`. */
const MAX_SLUG_LENGTH = 40

/** `ExerciseCreationService.MinPlainSlugLength`: a shorter slug gets a random ending. */
const MIN_PLAIN_SLUG_LENGTH = 3

/** The name the server would make from an exercise name, or `null` when it is too short to stand alone. */
export function previewAddressName(exerciseName: string): string | null {
  const slug = exerciseName
    .trim()
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, MAX_SLUG_LENGTH)
    .replace(/-$/, '')
    .toLowerCase()
  return slug.length >= MIN_PLAIN_SLUG_LENGTH ? slug : null
}

/**
 * The bare name in what someone typed or pasted: `Flood`, `flood.pulse.example.com` and
 * `https://flood.pulse.example.com/` all mean `flood`. Anything else is returned trimmed, for
 * the server to refuse with a reason.
 */
export function toAddressName(typed: string, baseDomain: string): string {
  const host = typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '')
  const suffix = `.${baseDomain}`
  return host.endsWith(suffix) ? host.slice(0, -suffix.length) : host
}

/** Only an `https` address is ever offered as a link: the value comes off the wire. */
export function isSiteUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}
