/**
 * features/planner/components/MissingOutletNote.tsx
 * ---------------------------------------------------------------------------
 * News and Weather are published by an outlet. A planner can tick the channel while the exercise has
 * none, and participants then open an empty channel; nothing else on this page would say so. The
 * note names the channel and who fixes it, and where. STAFF world. Silent while the outlets load or
 * when they cannot be read: it is a hint, never a reason to block a save.
 */
import { useQuery } from '@tanstack/react-query'
import { Box } from '@mui/material'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons'
import { useCanWriteChannelContent } from '@/features/controller/access/useCanControl'
import { getContentService } from '@/features/controller/content/contentService'

const NEEDS_OUTLET: ReadonlyMap<string, { label: string; action: string }> = new Map([
  ['news', { label: 'News', action: 'New article' }],
  ['weather', { label: 'Weather', action: 'New weather product' }],
])

export function MissingOutletNote({ enabledChannelIds }: {
  readonly enabledChannelIds: readonly string[]
}) {
  const canAdd = useCanWriteChannelContent()
  const { data } = useQuery({
    queryKey: ['planner', 'channel-outlets'],
    queryFn: () => getContentService().outlets(),
    staleTime: 0,
    retry: false,
  })
  if (data === undefined) return null
  const missing = enabledChannelIds.flatMap(id => {
    const channel = NEEDS_OUTLET.get(id)
    return channel && !data.some(outlet => outlet.channelId === id && outlet.enabled) ? [channel] : []
  })
  return (
    <Box role="status" data-testid="missing-outlet-note">
      {missing.map(({ label, action }) => (
        <Box key={label} sx={{ display: 'flex', gap: 1, mt: 1.5, fontSize: 14, maxWidth: 720 }}>
          <Box component="span" sx={{ mt: '2px' }}>
            <FontAwesomeIcon icon={faTriangleExclamation} aria-hidden="true" />
          </Box>
          <span>
            <strong>{label} has no outlet yet,</strong> so participants would find nothing there.
            {canAdd ? ' Add one: open ' : ' A controller can add one: '}
            Channel content, <strong>{action}</strong>, then Add the standard
            outlet.
          </span>
        </Box>
      ))}
    </Box>
  )
}
