/**
 * features/controller/runSheet/InjectPostEditor.tsx
 * ---------------------------------------------------------------------------
 * The fields of ONE scripted post inside the run-sheet editor (inject-queue story
 * 07, AC "Author live"): persona, text with a 280 CODE-POINT counter, media (via
 * the `InjectMediaField` adapter), reply-to, and an optional engagement baseline.
 * STAFF world: COBRA fields (`RunSheetField` -> `CobraTextField`), COBRA buttons,
 * FontAwesome icons, MUI 9 `sx`-only.
 *
 *   - PERSONA: a native select over the staff persona list (`useStaffPersonas`,
 *     passed in). The `@handle` is in every option label so the verified account is
 *     never confused with its unverified lookalike (SOC-052).
 *   - TEXT: counted in Unicode code points (an emoji is 1). Over the limit is an
 *     error you see as you type, as text with an icon, never colour alone.
 *   - REPLY TO: "Not a reply" | an EARLIER post of THIS burst (works on a new burst too:
 *     it is held by the target's draft key and sent as `{ sequence }`) | an earlier post in
 *     another item (`{ injectPostId }`) | "A post id…" (paste an existing post's id,
 *     `{ postId }`). The server validates all three in scope. If a reorder or removal made a
 *     sibling reply impossible the editor cleared it and says so inline (`replyNotice`).
 *   - BASELINE: optional starting likes / reposts / replies (0..1,000,000), off by
 *     default.
 *
 * Presentational: it owns no state beyond what its parent passes; every change goes
 * out through `onChange(patch)`. Errors arrive keyed RELATIVE to this post
 * (`personaId`, `text`, `media`, `media.0.alt`, `replyTo`, `engagementBaseline`).
 */

import { memo } from 'react'
import { Box, Checkbox, FormControlLabel } from '@mui/material'
import {
  faArrowDown,
  faArrowUp,
  faCircleInfo,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { StaffPersona } from '@/features/personas'
import { consoleChrome as chrome } from '../consoleChrome'
import { darkChromeFocusScope } from '@/theme/focusRing'
import { RunSheetField } from './RunSheetField'
import { RunSheetIconButton } from './RunSheetButtons'
import { InjectMediaField } from './media/InjectMediaField'
import { ParticipantAccountConfirm } from '../components/ParticipantAccountConfirm'
import { needsParticipantConfirm, type DraftPost, type DraftReply } from './injectDraft'
import { INJECT_LIMITS, countCodePoints } from './injectRules'

export interface ReplyOption {
  /**
   * For `replyOptions`: the scripted post's id (`replyTo.injectPostId`). For `siblingOptions`:
   * the earlier draft post's stable key.
   */
  readonly value: string
  readonly label: string
}

export interface InjectPostEditorProps {
  readonly idPrefix: string
  /** 0-based position within the burst. */
  readonly index: number
  /** How many posts are shown (1 in post mode). */
  readonly count: number
  readonly burst: boolean
  readonly post: DraftPost
  readonly personas: readonly StaffPersona[]
  readonly personasUnavailable: boolean
  /** Posts in OTHER items this post may reply to (`{ injectPostId }`). */
  readonly replyOptions: readonly ReplyOption[]
  /** EARLIER posts of this same item (`{ sequence }`), keyed by draft key. */
  readonly siblingOptions: readonly ReplyOption[]
  /** The post already fired: it is immutable, so every field and button is locked. */
  readonly locked: boolean
  readonly errors: Readonly<Record<string, string>>
  readonly disabled: boolean
  readonly canMoveUp: boolean
  readonly canMoveDown: boolean
  readonly canRemove: boolean
  readonly onChange: (patch: Partial<DraftPost>) => void
  readonly onMoveUp: () => void
  readonly onMoveDown: () => void
  readonly onRemove: () => void
}

const NOT_A_REPLY = ''
const PASTE_ID = '__post-id'
const SCRIPTED_PREFIX = 'inj:'
const SIBLING_PREFIX = 'sib:'

function replySelectValue(reply: DraftReply): string {
  if (reply.kind === 'sibling') return `${SIBLING_PREFIX}${reply.key}`
  if (reply.kind === 'scripted') return `${SCRIPTED_PREFIX}${reply.injectPostId}`
  if (reply.kind === 'postId') return PASTE_ID
  return NOT_A_REPLY
}

function personaOption(persona: StaffPersona) {
  return (
    <option key={persona.id} value={persona.id}>
      {`${persona.displayName} (@${persona.handle})`}
      {/* In the option itself: the closed field shows this text, never the group's label. */}
      {persona.heldByParticipant === true ? ' - PARTICIPANT' : ''}
      {persona.archived === true ? ' - Archived' : ''}
    </option>
  )
}

function InjectPostEditorImpl({
  idPrefix,
  index,
  count,
  burst,
  post,
  personas,
  personasUnavailable,
  replyOptions,
  siblingOptions,
  locked,
  errors,
  disabled: formDisabled,
  canMoveUp,
  canMoveDown,
  canRemove,
  onChange,
  onMoveUp,
  onMoveDown,
  onRemove,
}: InjectPostEditorProps) {
  const n = index + 1
  // A fired post is immutable: locked like a read-only form, but only for itself.
  const disabled = formDisabled || locked
  const name = (base: string): string => (burst ? `Post ${n} ${base.toLowerCase()}` : base)
  const points = countCodePoints(post.text)
  const chosen = personas.find(p => p.id === post.personaId)
  const personaKnown = chosen !== undefined
  const offered = personas.filter(p => p.archived !== true || p.id === post.personaId)

  const mediaErrors: Record<string, string> = {}
  for (const [key, message] of Object.entries(errors)) {
    if (key === 'media' || key.startsWith('media.')) mediaErrors[key] = message
  }

  const scriptedId = post.reply.kind === 'scripted' ? post.reply.injectPostId : undefined
  const scriptedKnown = scriptedId === undefined || replyOptions.some(o => o.value === scriptedId)

  // Changing the reply is the user's answer to any "cleared your reply" note: drop it.
  const setReply = (reply: DraftReply): void => onChange({ reply, replyNotice: undefined })

  const onReplyChange = (value: string): void => {
    if (value === NOT_A_REPLY) setReply({ kind: 'none' })
    else if (value === PASTE_ID) {
      setReply({ kind: 'postId', postId: post.reply.kind === 'postId' ? post.reply.postId : '' })
    } else if (value.startsWith(SIBLING_PREFIX)) {
      setReply({ kind: 'sibling', key: value.slice(SIBLING_PREFIX.length) })
    } else setReply({ kind: 'scripted', injectPostId: value.slice(SCRIPTED_PREFIX.length) })
  }

  return (
    <Box
      role="group"
      aria-label={burst ? `Post ${n} of ${count}` : 'Post'}
      data-testid="post-editor"
      sx={{
        display: 'flex',
        flexDirection: 'column',
        gap: 1.25,
        p: 1.25,
        border: `1px solid ${chrome.cardBorder}`,
        borderRadius: '8px',
        bgcolor: chrome.card,
        ...darkChromeFocusScope,
      }}
    >
      {burst ? (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
          <Box sx={{ flex: 1, fontSize: 12, fontWeight: 800, letterSpacing: '0.06em' }}>
            {`POST ${n} OF ${count}`}
            {locked ? (
              <Box component="span" data-testid="post-locked" sx={{ ml: 1, color: chrome.inkMuted }}>
                ALREADY FIRED: LOCKED
              </Box>
            ) : null}
          </Box>
          <RunSheetIconButton
            icon={faArrowUp}
            ariaLabel={`Move post ${n} up`}
            disabled={disabled || !canMoveUp}
            onClick={onMoveUp}
          />
          <RunSheetIconButton
            icon={faArrowDown}
            ariaLabel={`Move post ${n} down`}
            disabled={disabled || !canMoveDown}
            onClick={onMoveDown}
          />
          <RunSheetIconButton
            icon={faTrash}
            ariaLabel={`Remove post ${n}`}
            disabled={disabled || !canRemove}
            onClick={onRemove}
          />
        </Box>
      ) : null}

      <RunSheetField
        id={`${idPrefix}-persona`}
        label={name('Persona')}
        select
        required
        value={post.personaId}
        onChange={value => onChange({ personaId: value, participantConfirmed: false })}
        disabled={disabled}
        error={errors.personaId}
        hint={personasUnavailable ? 'Personas unavailable' : undefined}
      >
        <option value="">Choose a persona…</option>
        {/* An archived persona is not OFFERED (it cannot be picked), but the post's CURRENT one
            stays listed, marked in words, so the editor never silently re-saves another. */}
        {offered.filter(persona => persona.heldByParticipant !== true).map(personaOption)}
        {/* #1102: real people's accounts never sit among the cast. */}
        {offered.some(persona => persona.heldByParticipant === true) ? (
          <optgroup label="Participants' accounts (real people)">
            {offered.filter(persona => persona.heldByParticipant === true).map(personaOption)}
          </optgroup>
        ) : null}
        {post.personaId !== '' && !personaKnown ? (
          <option value={post.personaId}>{post.personaId}</option>
        ) : null}
      </RunSheetField>

      {chosen?.heldByParticipant === true && needsParticipantConfirm(post) ? (
        <ParticipantAccountConfirm
          displayName={chosen.displayName}
          checked={post.participantConfirmed === true}
          disabled={disabled}
          onChange={participantConfirmed => onChange({ participantConfirmed })}
        />
      ) : null}

      <RunSheetField
        id={`${idPrefix}-text`}
        label={name('Text')}
        required
        multiline
        rows={3}
        value={post.text}
        onChange={value => onChange({ text: value })}
        disabled={disabled}
        error={errors.text}
        hint={
          <span data-testid={`${idPrefix}-counter`}>{`${points}/${INJECT_LIMITS.textMax}`}</span>
        }
      />

      <InjectMediaField
        idPrefix={`${idPrefix}-media`}
        media={post.media}
        onChange={media => onChange({ media })}
        disabled={disabled}
        errors={mediaErrors}
      />

      <RunSheetField
        id={`${idPrefix}-reply`}
        label={name('Reply to')}
        select
        value={replySelectValue(post.reply)}
        onChange={onReplyChange}
        disabled={disabled}
        error={errors.replyTo}
      >
        <option value={NOT_A_REPLY}>Not a reply</option>
        {siblingOptions.map(option => (
          <option key={`sib-${option.value}`} value={`${SIBLING_PREFIX}${option.value}`}>
            {option.label}
          </option>
        ))}
        {replyOptions.map(option => (
          <option key={option.value} value={`${SCRIPTED_PREFIX}${option.value}`}>
            {option.label}
          </option>
        ))}
        {!scriptedKnown && scriptedId !== undefined ? (
          <option value={`${SCRIPTED_PREFIX}${scriptedId}`}>Scripted post (not in the earlier items)</option>
        ) : null}
        <option value={PASTE_ID}>An existing post (paste its id)…</option>
      </RunSheetField>
      {post.replyNotice ? (
        <Box
          role="status"
          data-testid={`${idPrefix}-reply-notice`}
          sx={{ fontSize: 12, color: chrome.ink }}
        >
          <FontAwesomeIcon icon={faCircleInfo} color={chrome.amber} aria-hidden="true" />{' '}
          {post.replyNotice}
        </Box>
      ) : null}
      {post.reply.kind === 'postId' ? (
        <RunSheetField
          id={`${idPrefix}-reply-post-id`}
          label={name('Reply to post id')}
          value={post.reply.postId}
          onChange={value => setReply({ kind: 'postId', postId: value })}
          disabled={disabled}
        />
      ) : null}

      <FormControlLabel
        sx={{ m: 0, color: chrome.ink, '& .MuiFormControlLabel-label': { fontSize: 12.5 } }}
        control={
          <Checkbox
            size="small"
            checked={post.baselineOn}
            disabled={disabled}
            onChange={event => onChange({ baselineOn: event.target.checked })}
            sx={{ color: chrome.inkMuted, '&.Mui-checked:not(.Mui-disabled)': { color: chrome.blue } }}
          />
        }
        label={name('Set engagement baseline')}
      />
      {post.baselineOn ? (
        <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 1 }}>
          <RunSheetField
            id={`${idPrefix}-baseline-like`}
            label="Likes"
            type="number"
            value={post.baselineLike}
            onChange={value => onChange({ baselineLike: value })}
            disabled={disabled}
            inputProps={{ min: 0, max: INJECT_LIMITS.baselineMax }}
          />
          <RunSheetField
            id={`${idPrefix}-baseline-repost`}
            label="Reposts"
            type="number"
            value={post.baselineRepost}
            onChange={value => onChange({ baselineRepost: value })}
            disabled={disabled}
            inputProps={{ min: 0, max: INJECT_LIMITS.baselineMax }}
          />
          <RunSheetField
            id={`${idPrefix}-baseline-reply`}
            label="Replies"
            type="number"
            value={post.baselineReply}
            onChange={value => onChange({ baselineReply: value })}
            disabled={disabled}
            inputProps={{ min: 0, max: INJECT_LIMITS.baselineMax }}
          />
          {errors.engagementBaseline ? (
            <Box sx={{ gridColumn: '1 / -1', fontSize: 12, color: chrome.amber }}>
              {errors.engagementBaseline}
            </Box>
          ) : null}
        </Box>
      ) : null}
    </Box>
  )
}

// ---------------------------------------------------------------------------
// Re-render only the post that changed
// ---------------------------------------------------------------------------

type Errors = Readonly<Record<string, string>>

function sameRecord(a: Errors, b: Errors): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key => a[key] === b[key])
}

function sameOptions(a: readonly ReplyOption[], b: readonly ReplyOption[]): boolean {
  return (
    a.length === b.length &&
    a.every((o, i) => o.value === b[i]?.value && o.label === b[i]?.label)
  )
}

/**
 * A burst can have 20 posts, each with a dozen MUI controls; without this, every keystroke in
 * one post re-renders all 20. The draft is updated immutably (an untouched post keeps its object
 * identity), so comparing the data props is enough. The three callbacks are deliberately
 * IGNORED: the editor builds them from `index` alone over a functional `setDraft`, so a
 * callback is interchangeable with its predecessor whenever `index` is unchanged.
 */
function samePostEditorProps(a: InjectPostEditorProps, b: InjectPostEditorProps): boolean {
  return (
    a.idPrefix === b.idPrefix &&
    a.index === b.index &&
    a.count === b.count &&
    a.burst === b.burst &&
    a.post === b.post &&
    a.personas === b.personas &&
    a.personasUnavailable === b.personasUnavailable &&
    a.locked === b.locked &&
    a.disabled === b.disabled &&
    a.canMoveUp === b.canMoveUp &&
    a.canMoveDown === b.canMoveDown &&
    a.canRemove === b.canRemove &&
    sameOptions(a.replyOptions, b.replyOptions) &&
    sameOptions(a.siblingOptions, b.siblingOptions) &&
    sameRecord(a.errors, b.errors)
  )
}

export const InjectPostEditor = memo(InjectPostEditorImpl, samePostEditorProps)
