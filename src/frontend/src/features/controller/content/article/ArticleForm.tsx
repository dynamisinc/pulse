/**
 * features/controller/content/article/ArticleForm.tsx
 * ---------------------------------------------------------------------------
 * The ARTICLE kind editor's FORM (news-network story 17, #734; NWS-020). `ArticleEditor.tsx` (the
 * registered component) loads THIS file lazily, so Tiptap and ProseMirror (via `BodyEditor`) are a
 * separate chunk that only a controller opening an article ever downloads. STAFF world:
 * COBRA components + FontAwesome; no participant skin in the form chrome.
 *
 * WHAT THE SHELL ALREADY OWNS (not repeated here): the outlet select, featured rank, background
 * tag, save state and autosave, version conflicts, the Engine-draft flag and banner, lifecycle
 * buttons, the Revise / Publish / Schedule dialogs and the participant preview.
 *
 * FIELD -> WRITE BODY MAPPING (server names; the payload is E4-C1, `ArticlePayload.cs`)
 *   kicker                  draft.kicker            (null when empty)
 *   headline                draft.headline
 *   dek                     draft.dek               (null when empty)
 *   byline name             draft.bylineName        (null when empty); `bylinePersonaId` is kept
 *   as is
 *                           and shown as a note with a "Clear persona link" button (no persona
 *                           picker yet)
 *   category                draft.category          (one of the OUTLET's categories, null for none)
 *   dateline place / agency draft.payload.dateline  { place, agency? } | null
 *   slug code               draft.payload.slugCode  (absent when empty)
 *   breaking banner text    draft.payload.breaking  { text } | null (empty = none)
 *   hero media              draft.heroMediaId + draft.media[] role 'hero'   (MediaInserter)
 *   inline figures          draft.media[] role 'inline' + body <figure>     (MediaInserter)
 *   body                    draft.bodyHtml                                  (BodyEditor)
 * `payload.storyType` (staff-only, story 18) is never shown but is kept when present.
 *
 * `draftEpoch` (see `kindEditors.ts`): the whole form is mounted with `key={draftEpoch}`, so a
 * wholesale replacement of the draft re-initialises everything the editor keeps itself (the Tiptap
 * document, the dateline boxes, an open library picker) and an ordinary edit never does.
 *
 * READ-ONLY: text fields become read-only inputs, the category select is disabled, and every
 * mutating control (toolbar, upload, remove, clear persona) is absent.
 *
 * VALIDATION: the server's refusals arrive as a flat list with no field keys; they are shown
 * together at the top of the form (text plus icon, `role="alert"`).
 */

import { useCallback, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faCircleInfo, faXmark } from '@fortawesome/free-solid-svg-icons'
import type { Editor } from '@tiptap/react'
import { CobraTextField } from '@/theme/styledComponents'
import type { ContentKindEditorProps } from '../kindEditors'
import { ContentButton } from '../ContentButton'
import { REVISE_CHOICES } from '../contentVocabulary'
import {
  BREAKING_MAX,
  DATELINE_AGENCY_MAX,
  DATELINE_PLACE_MAX,
  PLAIN_TEXT_HINT,
  SLUG_CODE_MAX,
  plainText,
  readPayload,
  writePayload,
  type ArticlePayloadParts,
} from './articleModel'
import { BodyEditor } from './BodyEditor'
import { BreakingField } from './BreakingField'
import { MediaInserter } from './MediaInserter'

const orNull = (value: string): string | null => (value === '' ? null : value)

function ArticleForm(props: ContentKindEditorProps) {
  const { draft, item, outlet, mode, onChange, onPayloadChange, readOnly, validation } = props
  const parts = readPayload(draft.payload)
  // The dateline boxes are local: an agency typed before its place must not be lost, although the
  // payload only carries a dateline once it has a place.
  const [place, setPlace] = useState(parts.place)
  const [agency, setAgency] = useState(parts.agency)
  const [bodyEditor, setBodyEditor] = useState<Editor | null>(null)
  const [initialBody] = useState(draft.bodyHtml)

  const commit = (change: Partial<ArticlePayloadParts>) => {
    const current = readPayload(draft.payload)
    onPayloadChange(writePayload(draft.payload, { ...current, place, agency, ...change }))
  }

  const onBodyChange = useCallback(
    (html: string) => onChange({ bodyHtml: html }),
    [onChange],
  )

  const categories = outlet?.categories ?? []
  const category = draft.category ?? ''
  const strayCategory = category !== '' && !categories.includes(category)
  const published = mode === 'revise' || item?.status === 'published'
  const readOnlyInput = { readOnly }

  return (
    <Box
      data-testid="article-editor"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      {validation.messages.length > 0 ? (
        <Box
          role="alert"
          data-testid="article-validation"
          sx={{ border: '1px solid', borderColor: 'error.main', borderRadius: '4px', p: 1, fontSize: 13 }}
        >
          <Box sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontWeight: 700 }}>
            <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
            The server did not accept this article
          </Box>
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {validation.messages.map(message => <li key={message}>{message}</li>)}
          </Box>
        </Box>
      ) : null}

      {published ? (
        <Box
          data-testid="article-revision-help"
          sx={{
            display: 'flex',
            gap: 1,
            alignItems: 'flex-start',
            fontSize: 13,
            color: 'text.secondary',
          }}
        >
          <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
          <Box>
            <strong>Revising a published article.</strong> When you publish your changes you
            choose what participants see, in the Revise dialog:
            <Box component="ul" sx={{ m: 0, pl: 3 }}>
              {REVISE_CHOICES.map(choice => (
                <li key={choice.kind}><strong>{choice.label}</strong>: {choice.effect}</li>
              ))}
            </Box>
            A visible correction is a credibility lever: it lets the exercise test how people react
            to an admitted error, while a quiet rewrite can be noticed as a stealth edit.
          </Box>
        </Box>
      ) : null}

      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 1.5 }}>
        <CobraTextField
          size="small"
          label="Kicker"
          value={draft.kicker ?? ''}
          onChange={event => onChange({ kicker: orNull(event.target.value) })}
          helperText="The short label above the headline."
          slotProps={{ htmlInput: readOnlyInput }}
        />
        <CobraTextField
          size="small"
          label="Byline name"
          value={draft.bylineName ?? ''}
          onChange={event => onChange({ bylineName: orNull(event.target.value) })}
          helperText={draft.bylinePersonaId !== null ? undefined : 'Leave empty for no byline.'}
          slotProps={{ htmlInput: readOnlyInput }}
        />
      </Box>

      {draft.bylinePersonaId !== null ? (
        <Box
          data-testid="article-byline-persona"
          sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
        >
          <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" />
          The byline is linked to a persona, so participants see that persona. The name above
          is used only if the link is cleared.
          {!readOnly ? (
            <ContentButton
              label="Clear persona link"
              icon={faXmark}
              onClick={() => onChange({ bylinePersonaId: null })}
            />
          ) : null}
        </Box>
      ) : null}

      <CobraTextField
        size="small"
        fullWidth
        required
        label="Headline"
        value={draft.headline}
        onChange={event => onChange({ headline: event.target.value })}
        slotProps={{ htmlInput: readOnlyInput }}
      />

      <CobraTextField
        size="small"
        fullWidth
        multiline
        minRows={2}
        label="Dek"
        value={draft.dek ?? ''}
        onChange={event => onChange({ dek: orNull(event.target.value) })}
        helperText="The one or two sentence summary under the headline."
        slotProps={{ htmlInput: readOnlyInput }}
      />

      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 1.5 }}>
        <CobraTextField
          select
          size="small"
          label="Category"
          value={category}
          disabled={readOnly || (categories.length === 0 && !strayCategory)}
          onChange={event => onChange({ category: orNull(event.target.value) })}
          helperText={categories.length === 0
            ? 'This outlet has no categories.'
            : strayCategory ? 'This category is not one of the outlet\'s categories.' : undefined}
          slotProps={{
            select: { native: true },
            // An empty-string native select draws its label over the text unless it is shrunk.
            inputLabel: { shrink: true },
          }}
        >
          <option value="">None</option>
          {strayCategory ? <option value={category}>{category}</option> : null}
          {categories.map(name => <option key={name} value={name}>{name}</option>)}
        </CobraTextField>
        <CobraTextField
          size="small"
          label="Slug code"
          value={parts.slugCode}
          onChange={event => commit({ slugCode: plainText(event.target.value, SLUG_CODE_MAX) })}
          helperText={`${PLAIN_TEXT_HINT} The desk slug some outlets print.`}
          slotProps={{ htmlInput: { ...readOnlyInput, maxLength: SLUG_CODE_MAX } }}
        />
      </Box>

      <Box
        component="fieldset"
        sx={{ border: 0, p: 0, m: 0, minWidth: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 1.5 }}
      >
        <Box component="legend" sx={{ fontSize: 13, fontWeight: 700, mb: 0.5, p: 0 }}>
          Dateline (optional; shown by outlets whose style prints one)
        </Box>
        <CobraTextField
          size="small"
          label="Dateline place"
          value={place}
          onChange={event => {
            const next = plainText(event.target.value, DATELINE_PLACE_MAX)
            setPlace(next)
            commit({ place: next })
          }}
          helperText={PLAIN_TEXT_HINT}
          slotProps={{ htmlInput: { ...readOnlyInput, maxLength: DATELINE_PLACE_MAX } }}
        />
        <CobraTextField
          size="small"
          label="Dateline agency"
          value={agency}
          onChange={event => {
            const next = plainText(event.target.value, DATELINE_AGENCY_MAX)
            setAgency(next)
            commit({ agency: next })
          }}
          error={place.trim() === '' && agency.trim() !== ''}
          helperText={place.trim() === '' && agency.trim() !== ''
            ? (
              <Box component="span" sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center' }}>
                <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
                Add a place, or clear the agency: an agency alone is not saved.
              </Box>
            )
            : 'For wire outlets, e.g. an agency name.'}
          slotProps={{ htmlInput: { ...readOnlyInput, maxLength: DATELINE_AGENCY_MAX } }}
        />
      </Box>

      <BreakingField
        value={parts.breaking}
        readOnly={readOnly}
        onChange={text => commit({ breaking: plainText(text, BREAKING_MAX) })}
      />

      <MediaInserter
        draft={draft}
        item={item}
        editor={bodyEditor}
        readOnly={readOnly}
        onChange={onChange}
      />

      <BodyEditor
        html={initialBody}
        readOnly={readOnly}
        onHtmlChange={onBodyChange}
        onEditorReady={setBodyEditor}
      />
    </Box>
  )
}

/** The lazy chunk's entry: the form, mounted per `draftEpoch`. */
export default function ArticleFormRoot(props: ContentKindEditorProps) {
  return <ArticleForm key={props.draftEpoch} {...props} />
}
