/**
 * features/weather/staff/zones/ZoneFormDialog.tsx
 * ---------------------------------------------------------------------------
 * Add or edit one weather zone (weather-source story 13, WX-004). STAFF world: the controller
 * console's shared `ContentDialog` frame, COBRA fields, native kind select.
 *
 *  - ADD: name + kind (+ optional description). The slug is derived from the name as you type and
 *    can be edited until you edit it by hand; it is checked as an FC-1 slug.
 *  - EDIT: name, kind, description. The slug is shown but NOT editable: story 02's API refuses a
 *    slug change after create (products and forecasts reference it). The story's "editable until
 *    first use" is therefore "editable until created" (a recorded deviation).
 *
 * Client checks mirror the server's (`validateZoneForm`); a server refusal shows inline (role
 * "alert") with the dialog kept open. A stale-version 409 (or a 404: deleted by someone else)
 * on an EDIT is handed to `onConflict` (the panel closes
 * this dialog and offers the reload) and a taken slug on ADD stays inline.
 */

import { useState } from 'react'
import { Box } from '@mui/material'
import { faMapLocationDot, faPenToSquare } from '@fortawesome/free-solid-svg-icons'
import { CobraTextField } from '@/theme/styledComponents'
import { ContentDialog } from '@/features/controller/content/ContentDialog'
import { WEATHER_ZONE_KINDS, type WeatherZoneKind } from '../../contract'
import { NativeSelect } from '../components/NativeSelect'
import { ZoneAdminError } from './zoneAdminService'
import {
  ZONE_KIND_LABELS,
  ZONE_LIMITS,
  deriveZoneSlug,
  validateZoneForm,
  type WeatherZoneStaff,
  type ZoneFormValues,
} from './zoneAdminTypes'

export interface ZoneFormDialogProps {
  /** The zone being edited; null adds a new one. */
  readonly zone: WeatherZoneStaff | null
  readonly onSubmit: (values: ZoneFormValues & { kind: WeatherZoneKind }) => Promise<void>
  readonly onClose: () => void
  /** A 409 on an edit: the zone changed under you. */
  readonly onConflict: (message: string) => void
}

export function ZoneFormDialog({ zone, onSubmit, onClose, onConflict }: ZoneFormDialogProps) {
  const creating = zone === null
  const [values, setValues] = useState<ZoneFormValues>({
    name: zone?.name ?? '',
    kind: zone?.kind ?? '',
    description: zone?.description ?? '',
    slug: zone?.slug ?? '',
  })
  const [slugEdited, setSlugEdited] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [busy, setBusy] = useState(false)
  const [errors, setErrors] = useState<readonly string[]>([])
  const problems = attempted ? validateZoneForm(values, creating) : {}

  const confirm = async (): Promise<void> => {
    setAttempted(true)
    const found = validateZoneForm(values, creating)
    if (Object.keys(found).length > 0 || values.kind === '') return
    setBusy(true)
    setErrors([])
    try {
      await onSubmit({ ...values, kind: values.kind })
    } catch (error) {
      const failure = error instanceof ZoneAdminError ? error : null
      if ((failure?.kind === 'conflict' || failure?.kind === 'not-found') && !creating) {
        onConflict(failure.message)
        return
      }
      setErrors([failure?.message ?? 'The zone could not be saved. Try again.'])
      setBusy(false)
    }
  }

  return (
    <ContentDialog
      testId="zone-form"
      title={creating ? 'Add zone' : 'Edit zone'}
      icon={creating ? faMapLocationDot : faPenToSquare}
      confirmLabel={creating ? 'Add zone' : 'Save zone'}
      confirmIcon={creating ? faMapLocationDot : faPenToSquare}
      busy={busy}
      errors={errors}
      onConfirm={() => void confirm()}
      onCancel={onClose}
    >
      <CobraTextField
        size="small"
        fullWidth
        required
        label="Name"
        value={values.name}
        error={Boolean(problems.name)}
        helperText={problems.name ?? 'What participants see in the zone picker.'}
        onChange={event => {
          const name = event.target.value
          setValues(current => ({
            ...current,
            name,
            slug: creating && !slugEdited ? deriveZoneSlug(name) : current.slug,
          }))
        }}
        slotProps={{ htmlInput: { maxLength: ZONE_LIMITS.nameMax + 20, 'data-testid': 'zone-name' } }}
      />
      <NativeSelect
        label="Kind"
        required
        value={values.kind}
        placeholder="Choose a kind"
        options={WEATHER_ZONE_KINDS.map(kind => ({ value: kind, label: ZONE_KIND_LABELS[kind] }))}
        error={Boolean(problems.kind)}
        helperText={problems.kind}
        onChange={kind => setValues(current => ({ ...current, kind: kind as WeatherZoneKind | '' }))}
        testId="zone-kind"
      />
      {creating ? (
        <CobraTextField
          size="small"
          fullWidth
          required
          label="Slug"
          value={values.slug}
          error={Boolean(problems.slug)}
          helperText={problems.slug ?? 'Used in links and by products. It cannot be changed after the zone is added.'}
          onChange={event => {
            setSlugEdited(true)
            setValues(current => ({ ...current, slug: event.target.value }))
          }}
          slotProps={{ htmlInput: { 'data-testid': 'zone-slug' } }}
        />
      ) : (
        <Box sx={{ fontSize: 13 }} data-testid="zone-slug-fixed">
          Slug: <code>{values.slug}</code>. It cannot be changed, because products and
          forecasts refer to it.
        </Box>
      )}
      <CobraTextField
        size="small"
        fullWidth
        multiline
        minRows={2}
        label="Description (staff only)"
        value={values.description}
        error={Boolean(problems.description)}
        helperText={problems.description ?? 'Optional. Participants never see this.'}
        onChange={event => setValues(current => ({ ...current, description: event.target.value }))}
        slotProps={{ htmlInput: { 'data-testid': 'zone-description' } }}
      />
    </ContentDialog>
  )
}
