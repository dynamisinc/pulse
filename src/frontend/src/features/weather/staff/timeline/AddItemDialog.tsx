/**
 * features/weather/staff/timeline/AddItemDialog.tsx
 * ---------------------------------------------------------------------------
 * The timeline's "Add item at…" (weather story 12): pick a kind and a SCENARIO time, then go to
 * Channel content with a new draft (`newDraftLink.ts`). Nothing is created or scheduled here: the
 * time is only what that draft's first Schedule dialog will offer. The zone of the group it was
 * opened from rides along so the draft can start on it. STAFF world (COBRA).
 *
 * The field starts ten minutes ahead of the panel's scenario "now" (empty if the clock has not
 * started). A time already past is allowed but said so: Schedule will not offer it, unless the
 * clock only mirrors the wall clock, when it keeps it and the server decides.
 */

import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo, faPlus } from '@fortawesome/free-solid-svg-icons'
import { isWallMirroringExerciseClock } from '@/core/clock'
import { useExerciseContext } from '@/core/exerciseContext'
import { ContentDialog } from '@/features/controller/content/ContentDialog'
import { KIND_LABELS } from '@/features/controller/content/contentVocabulary'
import {
  newDraftHref,
  offeredNewDraftKinds,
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
  /** The zone group's slug; absent for the "No zone" group and the empty list. */
  readonly zone?: string
  readonly onClose: () => void
}

function startingValue(now: Date | null, timeZone: string): string {
  if (now === null) return ''
  const ahead = new Date(Math.ceil((now.getTime() + 10 * 60_000) / 60_000) * 60_000)
  return instantToZonedLocal(ahead, timeZone)
}

export function AddItemDialog({ now, zone, onClose }: AddItemDialogProps) {
  const { timeZone } = useExerciseContext()
  const navigate = useNavigate()
  // Not empty: the panel offers this dialog only when there is a kind to open.
  const kinds = offeredNewDraftKinds()
  const [kind, setKind] = useState<NewDraftLinkKind>(() => kinds[0] ?? 'weather_product')
  const [local, setLocal] = useState(() => startingValue(now, timeZone))
  const instant = local === '' ? null : zonedLocalToInstant(local, timeZone)
  const past = instant !== null && now !== null && instant.getTime() < now.getTime()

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
        if (instant !== null) navigate(newDraftHref({ kind, at: instant.toISOString(), zone }))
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
        onChange={value => setKind(kinds.find(k => k === value) ?? kind)}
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
            <span>
              {isWallMirroringExerciseClock()
                ? 'This time has already passed. Schedule may refuse it.'
                : 'That time has already passed. Schedule will offer its usual time instead.'}
            </span>
          </>
        ) : null}
      </Box>
    </ContentDialog>
  )
}
