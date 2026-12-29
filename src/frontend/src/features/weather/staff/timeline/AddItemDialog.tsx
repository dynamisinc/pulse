/**
 * features/weather/staff/timeline/AddItemDialog.tsx
 * ---------------------------------------------------------------------------
 * The timeline's "Add item at…" (weather story 12): pick a kind and a SCENARIO time, then go to
 * Channel content with a new draft (`newDraftLink.ts`). Nothing is created or scheduled here: the
 * time is only what that draft's first Schedule dialog will offer. STAFF world (COBRA).
 *
 * The field starts ten minutes ahead of the panel's scenario "now" (empty if the clock has not
 * started). A time already past is allowed but said so, because Schedule will not offer it.
 */

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faPlus } from '@fortawesome/free-solid-svg-icons'
import { useExerciseContext } from '@/core/exerciseContext'
import { ContentDialog } from '@/features/controller/content/ContentDialog'
import {
  KIND_LABELS,
  isContentKindOffered,
} from '@/features/controller/content/contentVocabulary'
import { hasContentKindEditor } from '@/features/controller/content/kindEditors'
import {
  NEW_DRAFT_LINK_KINDS,
  newDraftHref,
  type NewDraftLinkKind,
} from '@/features/controller/content/newDraftLink'
import { instantToZonedLocal, zonedLocalToInstant } from '@/features/controller/content/zonedTime'
import { NativeSelect } from '../components/NativeSelect'
import { ScenarioTimeField } from '../components/ScenarioTimeField'
// Registers the weather editors: the content route that usually does is lazy and may not be loaded.
import '../register'

export interface AddItemDialogProps {
  /** The panel's scenario "now", or `null` when the clock has not started. */
  readonly now: Date | null
  readonly onClose: () => void
}

function startingValue(now: Date | null, timeZone: string): string {
  if (now === null) return ''
  const ahead = new Date(Math.ceil((now.getTime() + 10 * 60_000) / 60_000) * 60_000)
  return instantToZonedLocal(ahead, timeZone)
}

export function AddItemDialog({ now, onClose }: AddItemDialogProps) {
  const { timeZone } = useExerciseContext()
  const navigate = useNavigate()
  const [kind, setKind] = useState<NewDraftLinkKind>('weather_product')
  const [local, setLocal] = useState(() => startingValue(now, timeZone))
  const instant = local === '' ? null : zonedLocalToInstant(local, timeZone)
  const past = instant !== null && now !== null && instant.getTime() < now.getTime()
  // The same test `readNewDraftLink` applies on arrival.
  const kinds = NEW_DRAFT_LINK_KINDS.filter(
    value => isContentKindOffered(value) && hasContentKindEditor(value),
  )

  return (
    <ContentDialog
      testId="add-item-dialog"
      title="Add item at…"
      icon={faPlus}
      confirmLabel="Open draft"
      confirmDisabled={instant === null}
      busy={false}
      errors={[]}
      onConfirm={() => {
        if (instant !== null) navigate(newDraftHref({ kind, at: instant.toISOString() }))
      }}
      onCancel={onClose}
    >
      <Box sx={{ fontSize: 14 }}>
        Opens a new draft in Channel content. Nothing is scheduled until you choose Schedule there.
      </Box>
      <NativeSelect
        label="Kind"
        value={kind}
        options={kinds.map(value => ({ value, label: KIND_LABELS[value] }))}
        onChange={value => setKind(NEW_DRAFT_LINK_KINDS.find(k => k === value) ?? kind)}
        testId="add-item-kind"
      />
      <ScenarioTimeField
        label="Publish at"
        value={local}
        timeZone={timeZone}
        readOnly={false}
        testId="add-item-time"
        // The panel's now, never a wall-mirroring clock's; none before the clock starts.
        now={now}
        onChange={setLocal}
      />
      {/* Always mounted, so the text is announced when it appears. */}
      <Box role="status" data-testid="add-item-past" sx={{ display: 'flex', gap: 1, fontSize: 13 }}>
        {past ? (
          <>
            <FontAwesomeIcon icon={faCircleInfo} aria-hidden="true" style={{ marginTop: 3 }} />
            <span>That time has already passed. Schedule will offer its usual time instead.</span>
          </>
        ) : null}
      </Box>
    </ContentDialog>
  )
}
