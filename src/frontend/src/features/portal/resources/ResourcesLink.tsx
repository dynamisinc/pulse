/**
 * features/portal/resources/ResourcesLink.tsx
 * ---------------------------------------------------------------------------
 * The portal's quiet entry to the shelf (D2-007): a hairline link under the
 * modules, and the same link in the portal footer. Never a module. Renders
 * nothing unless `PortalDto.hasResources` is exactly `true`. A disabled portal
 * renders no portal page, so no link either.
 *
 * World: participant. No COBRA, no MUI.
 */

import { Link } from 'react-router-dom'
import { RESOURCES_PATH } from './paths'
import styles from './resources.module.css'

export interface ResourcesLinkProps {
  /** `PortalDto.hasResources`. */
  readonly hasResources: boolean
  /** `hairline` (default): inside `PortalLayout`'s `after` slot. `footer`: in the page footer. */
  readonly placement?: 'hairline' | 'footer'
}

export function ResourcesLink({ hasResources, placement = 'hairline' }: ResourcesLinkProps) {
  if (hasResources !== true) return null
  return (
    <div className={placement === 'footer' ? styles.entryFooter : styles.entryHairline}>
      <Link to={RESOURCES_PATH} className={styles.entryLink}>
        Exercise materials
      </Link>
    </div>
  )
}
