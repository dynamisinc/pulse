/**
 * features/press/composer/revise/ReleaseOwnerTools.tsx
 * ---------------------------------------------------------------------------
 * What the release page adds for the publishing org (press-room story 11): the update link and
 * the version list, and, on arrival from a confirmed update, a polite "Release updated"
 * announcement (the live region is mounted empty first, so it is read). The arrival flag is
 * then dropped from the history entry, so back, forward or reload does not announce it again.
 *
 * World: participant. No COBRA, no MUI.
 */

import { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import type { ChannelContentDto } from '@/features/channels'
import { PreviousVersions } from './PreviousVersions'
import { isReleaseUpdatedState } from './revisePath'
import { UpdateReleaseLink } from './UpdateReleaseLink'
import styles from './revise.module.css'

export function ReleaseOwnerTools({ item }: { readonly item: ChannelContentDto }) {
  const { state, pathname, search, hash } = useLocation()
  const navigate = useNavigate()
  const updated = isReleaseUpdatedState(state)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (!updated) return
    setMessage('Release updated.')
    void navigate({ pathname, search, hash }, { replace: true, state: null })
  }, [updated, navigate, pathname, search, hash])

  return (
    <div className={styles.tools}>
      <p role="status" aria-live="polite" className={styles.srOnly} data-testid="revise-announcer">
        {message}
      </p>
      <UpdateReleaseLink releaseId={item.id} outletId={item.outlet.id} headline={item.headline} />
      <PreviousVersions
        releaseId={item.id}
        outletId={item.outlet.id}
        publishedScenarioTime={item.publishedScenarioTime}
        revisions={item.revisions}
      />
    </div>
  )
}
