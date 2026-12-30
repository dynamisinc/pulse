/**
 * features/controller/content/NoOutletNotice.tsx
 * ---------------------------------------------------------------------------
 * Shown in place of a dead end: content needs an outlet, and an exercise that turned a channel on
 * without one gives participants an empty channel and staff an empty "Outlet" list. One click adds
 * the standard outlet(s) for the channel (`POST /api/outlets/defaults`, controllers only). STAFF.
 *
 * `outletName`: the one standard outlet a kind needs although the channel may have others (the
 * release's Wire Room, which every newsroom hangs under). The words then name it.
 */
import { useState } from 'react'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleExclamation, faPlus } from '@fortawesome/free-solid-svg-icons'
import { ContentButton } from './ContentButton'
import { ContentApiError } from './types'
import { useContentActions } from './useContentData'

export interface NoOutletNoticeProps {
  readonly channel: string
  readonly canAdd: boolean
  readonly onAdded: (outletId: string) => void
  /** The missing standard outlet by name, when one specific outlet is needed. */
  readonly outletName?: string
}

export function NoOutletNotice({ channel, canAdd, onAdded, outletName }: NoOutletNoticeProps) {
  const actions = useContentActions()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const add = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const first = (await actions.addDefaultOutlets(channel))[0]
      if (first) onAdded(first.id)
      else setError('Nothing was added: the standard outlets for this channel were removed earlier.')
    } catch (failure) {
      setError(failure instanceof ContentApiError
        ? failure.messages.join(' ')
        : 'The outlet could not be added. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Box
      data-testid="no-outlet-notice"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: '6px', p: 1.25, display: 'flex', gap: 1.5, alignItems: 'center', flexWrap: 'wrap', fontSize: 13 }}
    >
      <FontAwesomeIcon icon={faCircleExclamation} aria-hidden="true" />
      <Box sx={{ flex: '1 1 280px' }}>
        {outletName === undefined ? (
          <>
            <strong>No {channel} outlet yet.</strong>{' '}
            {canAdd
              ? `Everything on this channel is published by an outlet, and participants have nothing to open
                until there is one.`
              : 'Ask a controller to add one here before you publish to this channel.'}
          </>
        ) : (
          <>
            <strong>{outletName} is missing.</strong>{' '}
            {canAdd
              ? `This channel's outlets are set up under it, so nothing can be published here until it
                exists.`
              : 'Ask a controller to add it here before you publish to this channel.'}
          </>
        )}
        {error !== null ? <Box role="alert" sx={{ mt: 0.5 }}>{error}</Box> : null}
      </Box>
      {canAdd ? (
        <ContentButton
          kind="primary"
          icon={faPlus}
          label={busy
            ? 'Adding…'
            : outletName === undefined ? `Add the standard ${channel} outlet` : `Add ${outletName}`}
          disabled={busy}
          testId="add-default-outlet"
          onClick={() => void add()}
        />
      ) : null}
    </Box>
  )
}
