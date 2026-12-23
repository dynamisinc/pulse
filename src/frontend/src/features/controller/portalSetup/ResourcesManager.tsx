/**
 * features/controller/portalSetup/ResourcesManager.tsx
 * ---------------------------------------------------------------------------
 * The Resources shelf (PRT-022): add, edit, reorder (Move up / Move down), hide / show and delete
 * (soft, after a confirmation), within the 25 limit (exercise-portal story 16). STAFF world.
 *
 * While the add / edit form is open the row actions are off: reordering or hiding would change a
 * row's version under the form. Buttons stay enabled while a command runs so focus is never
 * dropped; a second press is ignored.
 */

import { useLayoutEffect, useRef, useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import {
  faArrowDown,
  faArrowUp,
  faCircleCheck,
  faCircleExclamation,
  faEye,
  faEyeSlash,
  faPenToSquare,
  faPlus,
  faRotateRight,
  faTrash,
} from '@fortawesome/free-solid-svg-icons'
import { PORTAL_LIMITS } from '@/features/portal/contract'
import { ContentButton } from '../content/ContentButton'
import { ContentDialog } from '../content/ContentDialog'
import { ResourceEditor } from './ResourceEditor'
import { deleteResource, reorderResources, updateResource } from './portalSetupService'
import { draftOf, fieldErrors, toWrite } from './resourceModel'
import { moved } from './settingsModel'
import { PortalSetupError, messageOf, type StaffResource } from './types'
import { usePortalResources } from './usePortalSetup'

type Open = { readonly resource: StaffResource | null; readonly session: number } | null

/** Where focus goes next. With `from`, not before the rows differ from that order. */
interface FocusPlan {
  readonly targets: readonly string[]
  readonly from?: string
}

const orderOf = (list: readonly StaffResource[]) => list.map(row => row.id).join()

export function ResourcesManager() {
  const { query, updateList, reload } = usePortalResources()
  const rows = [...(query.data ?? [])].sort((a, b) => a.sortOrder - b.sortOrder)
  const [open, setOpen] = useState<Open>(null)
  const [deleting, setDeleting] = useState<StaffResource | null>(null)
  const [deleteErrors, setDeleteErrors] = useState<readonly string[]>([])
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [announce, setAnnounce] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const busy = useRef(false)
  // Which editor is on screen, so a save that answers late cannot close a different one.
  const sessions = useRef(0)
  const currentSession = useRef<number | null>(null)
  const root = useRef<HTMLElement>(null)
  const focusAfter = useRef<FocusPlan | null>(null)

  // Focus lands on the first of the wanted controls that is there and usable. A new list reaches
  // the screen a render or more after the command answers, and re-inserting a row drops its focus,
  // so a plan made against an order waits for that order to change.
  useLayoutEffect(() => {
    const plan = focusAfter.current
    if (!plan || open !== null || deleting !== null) return
    if (plan.from !== undefined && plan.from === orderOf(rows)) return
    for (const testId of plan.targets) {
      const target = root.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
      if (target && !target.matches(':disabled')) {
        focusAfter.current = null
        target.focus()
        return
      }
    }
  })

  const full = rows.length >= PORTAL_LIMITS.maxResources

  /** One row command; on failure the list is re-read so the next try has fresh versions. */
  const run = async (command: () => Promise<void>, done: string): Promise<void> => {
    if (busy.current) return
    busy.current = true
    setProblem(null)
    setAnnounce('')
    try {
      await command()
      setAnnounce(done)
    } catch (error) {
      focusAfter.current = null
      const kind = error instanceof PortalSetupError ? error.kind : 'failed'
      if (kind === 'invalid' && fieldErrors(messageOf(error)).media !== undefined) {
        setProblem(`${messageOf(error)} Use Edit on that resource to remove or replace the `
          + 'attachment.')
      } else if (kind === 'conflict' || kind === 'notFound' || kind === 'invalid') {
        setProblem(`${messageOf(error)} The list has been reloaded; try again.`)
      } else {
        setProblem(messageOf(error))
      }
    } finally {
      void reload().catch(() => undefined)
      busy.current = false
    }
  }

  const move = (index: number, delta: -1 | 1): void => {
    const row = rows[index]
    const next = moved(rows, index, delta)
    if (!row || next === rows || busy.current) return
    const way = delta === -1 ? 'up' : 'down'
    const other = delta === -1 ? 'down' : 'up'
    focusAfter.current = {
      targets: [`resource-${way}-${row.id}`, `resource-${other}-${row.id}`],
      from: orderOf(rows),
    }
    void run(
      async () => {
        const reordered = await reorderResources(next.map(r => r.id))
        await updateList(() => reordered)
      },
      `Moved ${row.title} to position ${index + delta + 1} of ${rows.length}.`,
    )
  }

  const toggle = (row: StaffResource): void => {
    void run(
      async () => {
        const saved = await updateResource(
          row.id, toWrite({ ...draftOf(row), visible: !row.visible }, row.version))
        await updateList(list => list.map(r => (r.id === saved.id ? saved : r)))
      },
      `${row.title} is now ${row.visible ? 'hidden from' : 'visible to'} participants.`,
    )
  }

  const confirmDelete = async (row: StaffResource): Promise<void> => {
    if (busy.current) {
      setDeleteErrors(['Another change is still saving. Try again in a moment.'])
      return
    }
    busy.current = true
    setDeleteBusy(true)
    setDeleteErrors([])
    /** The row is gone: drop it, close the dialog and move to its neighbour. */
    const remove = async (): Promise<void> => {
      const index = rows.findIndex(r => r.id === row.id)
      const neighbour = rows[index + 1] ?? rows[index - 1]
      focusAfter.current = {
        targets: neighbour ? [`resource-edit-${neighbour.id}`] : ['resource-add'],
        from: orderOf(rows),
      }
      await updateList(list => list.filter(r => r.id !== row.id))
      setDeleting(null)
      void reload().catch(() => undefined)
    }
    try {
      await deleteResource(row.id)
      await remove()
      setProblem(null)
      setAnnounce(`Deleted ${row.title}.`)
    } catch (error) {
      if (error instanceof PortalSetupError && error.kind === 'notFound') {
        await remove()
        setAnnounce('')
        setProblem(`${row.title} was already deleted. The list has been reloaded.`)
      } else {
        setDeleteErrors([messageOf(error)])
      }
    } finally {
      busy.current = false
      setDeleteBusy(false)
    }
  }

  const openEditor = (resource: StaffResource | null): void => {
    setAnnounce('')
    setProblem(null)
    sessions.current += 1
    currentSession.current = sessions.current
    setOpen({ resource, session: sessions.current })
  }

  const saved = (session: number, row: StaffResource, created: boolean): void => {
    const from = orderOf(rows)
    void updateList(list => (list.some(r => r.id === row.id)
      ? list.map(r => (r.id === row.id ? row : r))
      : [...list, row])).then(reload).catch(() => undefined)
    setProblem(null)
    setAnnounce(`Saved ${row.title}.`)
    // Cancelled, or another resource opened, while this save ran: leave that editor alone.
    if (currentSession.current !== session) return
    // A new row is not on screen yet, so wait for the list to change.
    close(`resource-edit-${row.id}`, created ? from : undefined)
  }

  const close = (focusId: string, from?: string): void => {
    currentSession.current = null
    focusAfter.current = {
      targets: [focusId, 'resource-add'],
      ...(from !== undefined ? { from } : {}),
    }
    setOpen(null)
  }

  return (
    <Box
      component="section"
      ref={root}
      aria-labelledby="portal-resources-heading"
      sx={{ display: 'flex', flexDirection: 'column', gap: 1.5 }}
    >
      <Box sx={{ display: 'flex', alignItems: 'center', gap: 1.5, flexWrap: 'wrap' }}>
        <Box component="h2" id="portal-resources-heading" sx={{ m: 0, fontSize: 16, fontWeight: 800 }}>
          Resources
        </Box>
        <Box component="span" data-testid="resource-count" sx={{ fontSize: 13 }}>
          {query.data ? `${rows.length} of ${PORTAL_LIMITS.maxResources}` : ''}
        </Box>
        <ContentButton
          kind="primary"
          label="Add resource"
          icon={faPlus}
          testId="resource-add"
          disabled={!query.data || full || open !== null}
          {...(full ? { describedBy: 'resource-full' } : {})}
          onClick={() => openEditor(null)}
        />
      </Box>
      <Box sx={{ fontSize: 12, color: 'text.secondary' }}>
        Exercise materials for participants, kept apart from the news. Changes here save one
        resource at a time.
      </Box>
      {full ? (
        <Box id="resource-full" sx={{ fontSize: 13, fontWeight: 700 }}>
          {`The shelf is full (${PORTAL_LIMITS.maxResources} resources). Delete one to add another.`}
        </Box>
      ) : null}
      <Box role="status" data-testid="resources-announce" sx={{ fontSize: 13 }}>{announce}</Box>
      {problem !== null ? (
        <Box role="alert" data-testid="resources-problem" sx={{ display: 'flex', gap: 0.75, alignItems: 'center', fontSize: 14, fontWeight: 700 }}>
          <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
          {problem}
        </Box>
      ) : null}

      {query.isError && !query.data ? (
        <Box role="alert" sx={{ fontSize: 14, fontWeight: 700 }}>
          The resources could not be loaded. {messageOf(query.error)}
          <Box sx={{ mt: 1 }}>
            <ContentButton label="Try again" icon={faRotateRight} onClick={() => void query.refetch()} />
          </Box>
        </Box>
      ) : null}
      {query.isPending ? <Box sx={{ fontSize: 14 }}>Loading resources…</Box> : null}
      {query.data && rows.length === 0 ? (
        <Box sx={{ fontSize: 14, color: 'text.secondary' }}>There are no resources yet.</Box>
      ) : null}

      {open !== null ? (
        <ResourceEditor
          key={open.session}
          resource={open.resource}
          reload={reload}
          onSaved={(row, created) => saved(open.session, row, created)}
          onCancel={() => close(open.resource ? `resource-edit-${open.resource.id}` : 'resource-add')}
        />
      ) : null}

      <Box
        component="ol"
        aria-label="Resources in shelf order"
        sx={{ listStyle: 'none', m: 0, p: 0, display: 'flex', flexDirection: 'column', gap: 0.75 }}
      >
        {rows.map((row, index) => (
          <Box
            component="li"
            key={row.id}
            data-testid={`resource-row-${row.id}`}
            sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1, border: 1, borderColor: 'divider', borderRadius: 1, px: 1.5, py: 1 }}
          >
            <Box sx={{ flex: 1, minWidth: 220 }}>
              <Box component="strong" sx={{ display: 'block', fontSize: 14 }}>{row.title}</Box>
              {row.summary ? (
                <Box component="span" sx={{ display: 'block', fontSize: 12, color: 'text.secondary' }}>
                  {row.summary}
                </Box>
              ) : null}
            </Box>
            <Box
              component="span"
              sx={{ display: 'inline-flex', alignItems: 'center', gap: 0.5, fontSize: 12, fontWeight: 700 }}
            >
              <FontAwesomeIcon icon={row.visible ? faCircleCheck : faEyeSlash} aria-hidden="true" />
              {row.visible ? 'Visible' : 'Hidden'}
            </Box>
            <ContentButton
              label="Edit"
              ariaLabel={`Edit: ${row.title}`}
              icon={faPenToSquare}
              disabled={open !== null}
              testId={`resource-edit-${row.id}`}
              onClick={() => {
                // A running command is about to change versions; the button stays focusable.
                if (!busy.current) openEditor(row)
              }}
            />
            <ContentButton
              label="Move up"
              ariaLabel={`Move up: ${row.title}`}
              icon={faArrowUp}
              disabled={open !== null || index === 0}
              testId={`resource-up-${row.id}`}
              onClick={() => move(index, -1)}
            />
            <ContentButton
              label="Move down"
              ariaLabel={`Move down: ${row.title}`}
              icon={faArrowDown}
              disabled={open !== null || index === rows.length - 1}
              testId={`resource-down-${row.id}`}
              onClick={() => move(index, 1)}
            />
            <ContentButton
              label={row.visible ? 'Hide' : 'Show'}
              ariaLabel={`${row.visible ? 'Hide' : 'Show'}: ${row.title}`}
              icon={row.visible ? faEyeSlash : faEye}
              disabled={open !== null}
              testId={`resource-toggle-${row.id}`}
              onClick={() => toggle(row)}
            />
            <ContentButton
              kind="danger"
              label="Delete"
              ariaLabel={`Delete: ${row.title}`}
              icon={faTrash}
              disabled={open !== null}
              testId={`resource-delete-${row.id}`}
              onClick={() => {
                setDeleteErrors([])
                setDeleting(row)
              }}
            />
          </Box>
        ))}
      </Box>

      {deleting !== null ? (
        <ContentDialog
          testId="resource-delete-dialog"
          title="Delete resource?"
          icon={faTrash}
          confirmLabel="Delete resource"
          confirmIcon={faTrash}
          destructive
          busy={deleteBusy}
          errors={deleteErrors}
          onConfirm={() => void confirmDelete(deleting)}
          onCancel={() => setDeleting(null)}
          maxWidth="xs"
        >
          <Box sx={{ fontSize: 14 }}>
            {`"${deleting.title}" will leave the shelf and participants will no longer see it. `}
            It is kept in the exercise record, but it cannot be restored from this screen.
          </Box>
        </ContentDialog>
      ) : null}
    </Box>
  )
}
