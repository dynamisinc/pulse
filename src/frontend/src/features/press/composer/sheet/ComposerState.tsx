/**
 * features/press/composer/sheet/ComposerState.tsx
 * ---------------------------------------------------------------------------
 * The in-fiction STATES around the composer (press-room story 07): loading, the read-only state
 * for a person who is not a press officer, a release that cannot be opened, and a load failure
 * with a retry. All of them sit on the same `wire-room` paper as the sheet, speak in the wire's
 * voice, and never show a raw error, a status code or platform words. The composer itself is
 * never rendered for a non-PIO (the data layer answers "no orgs"; the container shows
 * `kind="readOnly"`).
 *
 * ONE POLITE REGION (NFR-001): `PageAnnouncer` says the state's title and explanation (not the
 * loading one) and takes the desk's arrivals. It stays mounted while the containers move between
 * states. The visible panel is not a live region.
 *
 * World: participant. Skin scope + CSS Module, no COBRA, no MUI.
 */

import { OutletSkinScope } from '@/features/channels/skin'
import { PageAnnouncer } from '../../shared/PageAnnouncer'
import styles from './sheet.module.css'

export type ComposerStateKind = 'loading' | 'readOnly' | 'ended' | 'notFound' | 'error'

export interface ComposerStateProps {
  readonly kind: ComposerStateKind
  readonly onRetry?: () => void
}

interface StateCopy {
  readonly title: string
  readonly text: string
}

const COPY: Readonly<Record<ComposerStateKind, StateCopy>> = {
  loading: { title: 'Opening the release sheet', text: 'One moment.' },
  readOnly: {
    title: 'Releases are written by press officers',
    text: 'Your account is not set up to release statements for an organization. You can read what has been released on the wire.',
  },
  ended: {
    title: 'The exercise has ended',
    text: 'The exercise has ended. Releases can no longer be sent or changed.',
  },
  notFound: {
    title: 'That release is not available',
    text: 'It may have been removed, or it belongs to an organization you do not release for.',
  },
  error: {
    title: 'The release sheet did not open',
    text: 'Check the connection and try again.',
  },
}

const WIRE_ROOM_OUTLET = { slug: 'wire-room', skinKey: 'wire-room', skinOverrides: null } as const

export function ComposerState({ kind, onRetry }: ComposerStateProps) {
  const copy = COPY[kind]
  // The ended explanation already opens with its title.
  const said = copy.text.startsWith(copy.title) ? copy.text : `${copy.title}. ${copy.text}`
  return (
    <OutletSkinScope outlet={WIRE_ROOM_OUTLET}>
      <div className={styles.ground}>
        <PageAnnouncer say={kind === 'loading' ? '' : said} />
        <section className={styles.state} data-testid={`composer-state-${kind}`}>
          <h1 className={styles.stateTitle}>{copy.title}</h1>
          <p className={styles.stateText}>{copy.text}</p>
          {kind === 'error' && onRetry !== undefined
            ? <button type="button" className={`${styles.pill} ${styles.retryRow}`} onClick={onRetry}>Try again</button>
            : null}
        </section>
      </div>
    </OutletSkinScope>
  )
}
