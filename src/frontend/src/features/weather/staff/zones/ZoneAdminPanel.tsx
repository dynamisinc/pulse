/**
 * features/weather/staff/zones/ZoneAdminPanel.tsx
 * ---------------------------------------------------------------------------
 * THE WEATHER ZONE ADMIN (weather-source story 13, WX-004). STAFF world: COBRA controls
 * (`ContentButton`, `CobraTextField`), FontAwesome icons, MUI 9 `sx`-only. Mounted inside the
 * controller console by `ZoneAdminDialog` (opened from the editors' "add a zone first" prompt) and,
 * when the orchestrator adds the registry entry, by `WeatherZoneAdminRoute`.
 *
 * What it does: lists the exercise's zones in display order (name, slug, kind, default marker as
 * icon AND text), and for a CONTROLLER adds, edits, reorders (Move up / Move down buttons, never
 * drag), makes a zone the default and deletes. A read-only role sees the list only (the controls
 * are absent, not disabled; the server is the authority, this mirrors it).
 *
 * Feedback: every outcome is spoken (polite `role="status"` for success, `role="alert"` for a
 * problem). A 409 says someone else changed the zone and offers "Reload zones". Delete is one
 * explicit confirmation that says what happens to existing products and forecasts. Nothing here
 * sends an exercise id; writes invalidate the weather read root so the editors' picker updates.
 */

import { useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faCircleExclamation,
  faMapLocationDot,
  faPenToSquare,
  faPlus,
  faRotateRight,
  faStar,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { useCanControl } from '@/features/controller/access/useCanControl'
import { ContentButton } from '@/features/controller/content/ContentButton'
import { ContentDialog } from '@/features/controller/content/ContentDialog'
import { ZoneFormDialog } from './ZoneFormDialog'
import { ZoneAdminError } from './zoneAdminService'
import { useZoneAdmin, useZoneAdminList } from './useZoneAdmin'
import { ZONE_KIND_LABELS, moved, type WeatherZoneStaff } from './zoneAdminTypes'

export const ZONE_ADMIN_EMPTY =
  'There are no weather zones yet. Weather products and forecasts need at least one zone, so add one before you author weather.'

type Dialog = { kind: 'form'; zone: WeatherZoneStaff | null } | { kind: 'delete'; zone: WeatherZoneStaff } | null

export function ZoneAdminPanel() {
  const canMutate = useCanControl()
  const list = useZoneAdminList()
  const admin = useZoneAdmin()
  const [dialog, setDialog] = useState<Dialog>(null)
  const [announce, setAnnounce] = useState('')
  const [problem, setProblem] = useState<{ message: string; conflict: boolean } | null>(null)
  const [deleteErrors, setDeleteErrors] = useState<readonly string[]>([])
  const [deleting, setDeleting] = useState(false)

  const zones = list.data?.zones ?? []

  const fail = (error: unknown): void => {
    const failure = error instanceof ZoneAdminError ? error : null
    setAnnounce('')
    setProblem({
      message: failure?.message ?? 'The change could not be saved. Try again.',
      conflict: failure?.kind === 'conflict' || failure?.kind === 'not-found',
    })
  }

  const act = async (work: () => Promise<void>, done: string): Promise<void> => {
    setProblem(null)
    try {
      await work()
      setAnnounce(done)
    } catch (error) {
      fail(error)
    }
  }

  const move = (index: number, delta: -1 | 1): void => {
    const zone = zones[index]
    if (!zone) return
    const next = moved(zones, index, delta)
    const position = next.indexOf(zone) + 1
    void act(
      () => admin.reorder(next),
      `Moved ${zone.name} to position ${position} of ${zones.length}.`,
    )
  }

  const confirmDelete = async (zone: WeatherZoneStaff): Promise<void> => {
    setDeleting(true)
    setDeleteErrors([])
    try {
      await admin.remove(zone)
      setDialog(null)
      setProblem(null)
      setAnnounce(`Deleted ${zone.name}.`)
    } catch (error) {
      if (error instanceof ZoneAdminError && (error.kind === 'conflict' || error.kind === 'not-found')) {
        setDialog(null)
        fail(error)
      } else {
        setDeleteErrors([error instanceof ZoneAdminError ? error.message : 'The zone could not be deleted.'])
      }
    } finally {
      setDeleting(false)
    }
  }

  return (
    <Box
      component="section"
      aria-label="Weather zones"
      data-testid="zone-admin"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5, fontSize: 14 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
        <Box component="h2" sx={{ m: 0, fontSize: 16, fontWeight: 700, flex: 1 }}>Weather zones</Box>
        {canMutate ? (
          <ContentButton
            label="Add zone"
            icon={faPlus}
            kind="primary"
            testId="zone-add"
            onClick={() => setDialog({ kind: 'form', zone: null })}
          />
        ) : null}
      </Box>
      {!canMutate ? (
        <Box data-testid="zone-admin-readonly" sx={{ fontSize: 13, color: 'text.secondary' }}>
          You can see the zones but only a controller can change them.
        </Box>
      ) : null}

      <Box role="status" aria-live="polite" data-testid="zone-admin-status" sx={{ fontSize: 13, minHeight: announce ? undefined : 0 }}>
        {announce}
      </Box>
      {problem ? (
        <Box
          role="alert"
          data-testid="zone-admin-problem"
          sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
        >
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          <span>Problem: {problem.message}</span>
          {problem.conflict ? (
            <ContentButton
              label="Reload zones"
              icon={faRotateRight}
              testId="zone-reload"
              onClick={() => {
                setProblem(null)
                void list.refetch()
              }}
            />
          ) : null}
        </Box>
      ) : null}

      {list.isPending ? <Box role="status">Loading zones</Box> : null}
      {list.isError ? (
        <Box role="alert" sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          The zones could not be loaded.
          <ContentButton label="Retry" icon={faRotateRight} onClick={() => void list.refetch()} />
        </Box>
      ) : null}

      {list.data && zones.length === 0 ? (
        <Box data-testid="zone-admin-empty" sx={{ display: 'flex', gap: 1, alignItems: 'center' }}>
          <FontAwesomeIcon icon={faMapLocationDot} aria-hidden="true" />
          {ZONE_ADMIN_EMPTY}
        </Box>
      ) : null}

      {zones.length > 0 ? (
        <Box component="ol" aria-label="Zones in display order" sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          {zones.map((zone, index) => (
            <Box
              component="li"
              key={zone.id}
              data-testid={`zone-row-${zone.slug}`}
              sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '4px', p: 1.25, display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap' }}
            >
              <Box sx={{ flex: '1 1 220px', minWidth: 0 }}>
                <Box sx={{ display: 'flex', gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
                  <strong>{zone.name}</strong>
                  {zone.isDefault ? (
                    <Box component="span" data-testid={`zone-default-${zone.slug}`} sx={{ display: 'inline-flex', gap: 0.5, alignItems: 'center', fontSize: 12, fontWeight: 700 }}>
                      <FontAwesomeIcon icon={faStar} aria-hidden="true" />
                      Default zone
                    </Box>
                  ) : null}
                </Box>
                <Box sx={{ fontSize: 12, color: 'text.secondary' }}>
                  Kind: {ZONE_KIND_LABELS[zone.kind]}. Slug: <code>{zone.slug}</code>. Position {index + 1} of {zones.length}.
                </Box>
                {zone.description ? <Box sx={{ fontSize: 12, mt: 0.25 }}>{zone.description}</Box> : null}
              </Box>
              {canMutate ? (
                <Box role="group" aria-label={`Actions for ${zone.name}`} sx={{ display: 'flex', gap: 0.75, flexWrap: 'wrap' }}>
                  <ContentButton
                    label="Move up"
                    ariaLabel={`Move up, ${zone.name}`}
                    icon={faArrowUp}
                    disabled={index === 0 || admin.busy}
                    testId={`zone-up-${zone.slug}`}
                    onClick={() => move(index, -1)}
                  />
                  <ContentButton
                    label="Move down"
                    ariaLabel={`Move down, ${zone.name}`}
                    icon={faArrowDown}
                    disabled={index === zones.length - 1 || admin.busy}
                    testId={`zone-down-${zone.slug}`}
                    onClick={() => move(index, 1)}
                  />
                  <ContentButton
                    label="Edit"
                    ariaLabel={`Edit, ${zone.name}`}
                    icon={faPenToSquare}
                    disabled={admin.busy}
                    testId={`zone-edit-${zone.slug}`}
                    onClick={() => setDialog({ kind: 'form', zone })}
                  />
                  {!zone.isDefault ? (
                    <ContentButton
                      label="Make default"
                      ariaLabel={`Make default, ${zone.name}`}
                      icon={faStar}
                      disabled={admin.busy}
                      testId={`zone-default-btn-${zone.slug}`}
                      onClick={() => void act(() => admin.makeDefault(zone), `${zone.name} is now the default zone.`)}
                    />
                  ) : null}
                  <ContentButton
                    label="Delete"
                    ariaLabel={`Delete, ${zone.name}`}
                    icon={faTrash}
                    kind="danger"
                    disabled={admin.busy}
                    testId={`zone-delete-${zone.slug}`}
                    onClick={() => {
                      setDeleteErrors([])
                      setDialog({ kind: 'delete', zone })
                    }}
                  />
                </Box>
              ) : null}
            </Box>
          ))}
        </Box>
      ) : null}

      {dialog?.kind === 'form' ? (
        <ZoneFormDialog
          zone={dialog.zone}
          onClose={() => setDialog(null)}
          onConflict={message => {
            setDialog(null)
            fail(new ZoneAdminError('conflict', message))
          }}
          onSubmit={async values => {
            const edited = dialog.zone
            if (edited) {
              await admin.edit(edited, {
                name: values.name.trim(),
                kind: values.kind,
                description: values.description.trim() === '' ? null : values.description.trim(),
              })
            } else {
              await admin.create({
                slug: values.slug.trim(),
                name: values.name.trim(),
                kind: values.kind,
                description: values.description.trim() === '' ? null : values.description.trim(),
              })
            }
            setProblem(null)
            setAnnounce(edited ? `Saved ${values.name.trim()}.` : `Added ${values.name.trim()}.`)
            setDialog(null)
          }}
        />
      ) : null}

      {dialog?.kind === 'delete' ? (
        <ContentDialog
          testId="zone-delete"
          title={`Delete ${dialog.zone.name}?`}
          icon={faTrash}
          confirmLabel="Delete zone"
          confirmIcon={faTrash}
          destructive
          busy={deleting}
          errors={deleteErrors}
          onConfirm={() => void confirmDelete(dialog.zone)}
          onCancel={() => setDialog(null)}
        >
          <Box data-testid="zone-delete-consequence" sx={{ fontSize: 14 }}>
            {dialog.zone.usageCount === undefined
              ? 'The number of products and forecasts that use this zone is not available here. '
              : `${dialog.zone.usageCount} published ${dialog.zone.usageCount === 1 ? 'item uses' : 'items use'} this zone. `}
            After you delete it, participants can no longer pick this zone, and you can no longer choose it
            in the editors. Products and forecasts already written keep the zone name.
            {dialog.zone.isDefault && zones.length > 1
              ? ' This is the default zone: the first remaining zone becomes the default.'
              : ''}
          </Box>
        </ContentDialog>
      ) : null}
    </Box>
  )
}
