/**
 * features/press/wire/DraftReleases.tsx
 * ---------------------------------------------------------------------------
 * "Your drafts" on the wire (press fault F3): the author's way back to a release they started
 * but never sent. Before this, a draft that was never submitted could only be reached by its
 * address once the composer was closed. Shown only to someone "New release" shows for
 * (`useDraftReleases` is `hidden` for everyone else, who never asks for the list). The page
 * owns the hook and passes its state in, so it can also SAY a failure (below).
 *
 * Each row: the org's letterhead, the headline (or "Untitled draft") linking back into the
 * composer, and when it was last saved, in SCENARIO time (COR-053) through the channel's
 * `ScenarioDateline`. A release already shown as returned is left out (`excludeIds`), and the
 * wire's organization filter applies (`outletId`). Loading, failure (with a retry) and "no
 * drafts" are shown in words. A failure is also SPOKEN, but not from here: the page passes
 * `DRAFTS_FAILED_SAID` to the release list's region, the press page's one polite region
 * (NFR-001, #1043), which takes it back once it no longer holds. "Try again" moves focus to
 * the section heading before its button goes, so focus never drops to the page; success is
 * not spoken (the list's region only says a failure, as for the wire itself).
 *
 * The newest `DRAFTS_SHOWN` show; a "Show all drafts (N)" disclosure button (aria-expanded,
 * aria-controls) shows the rest, and "Show fewer drafts" folds them again. It stays mounted
 * across the toggle, so focus stays on it.
 *
 * World: participant. Press skin (CSS Module over skin variables), FontAwesome, no COBRA, no MUI.
 */

import { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faFilePen } from '@fortawesome/free-solid-svg-icons'
import { ScenarioDateline } from '@/features/channels'
import { composePath } from '../pages/composePath'
import { Letterhead } from '../shared/Letterhead'
import styles from '../shared/press.module.css'
import { DRAFTS_FAILED_SAID, type DraftReleasesState } from './useDraftReleases'

export const UNTITLED_DRAFT = 'Untitled draft'

/** The drafts shown before "Show all drafts". */
export const DRAFTS_SHOWN = 5

export interface DraftReleasesProps {
  /** `useDraftReleases()`, read by the page. */
  readonly drafts: DraftReleasesState
  /** The wire's organization filter: only that newsroom's drafts. */
  readonly outletId?: string
  /** Releases already listed elsewhere on the page (returned), never repeated here. */
  readonly excludeIds?: ReadonlySet<string>
}

export function DraftReleases({ drafts: state, outletId, excludeIds }: DraftReleasesProps) {
  const headingId = useId()
  const listId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const [expanded, setExpanded] = useState(false)
  const { status, drafts, orgs, refetch } = state
  if (status === 'hidden') return null

  const rows = drafts.flatMap(release => {
    if (excludeIds?.has(release.id)) return []
    const org = orgs.find(o => o.personaId === release.orgPersonaId)
    if (org === undefined) return []
    if (outletId !== undefined && org.outletId !== outletId) return []
    return [{ release, org }]
  })
  const capped = rows.length > DRAFTS_SHOWN
  const visible = capped && !expanded ? rows.slice(0, DRAFTS_SHOWN) : rows

  const retry = () => {
    // The button unmounts while the list is read again: keep focus in the section.
    headingRef.current?.focus()
    void refetch()
  }

  return (
    <section
      className={styles.drafts}
      aria-labelledby={headingId}
      aria-busy={status === 'loading'}
      data-testid="press-drafts"
    >
      <h2 id={headingId} ref={headingRef} tabIndex={-1} className={styles.draftsTitle}>
        <FontAwesomeIcon icon={faFilePen} aria-hidden="true" />{' '}
        Your drafts
      </h2>
      {status === 'loading'
        ? <p className={styles.meta}>Finding your drafts</p>
        : null}
      {status === 'error'
        ? (
          <div data-testid="press-drafts-error">
            <p className={styles.meta}>{DRAFTS_FAILED_SAID}</p>
            <button type="button" className={styles.button} onClick={retry}>
              Try again
              <span className={styles.srOnly}> to load your drafts</span>
            </button>
          </div>
        )
        : null}
      {status === 'ready' && rows.length === 0
        ? (
          <p className={styles.meta} data-testid="press-drafts-empty">
            No drafts. A release you start stays here until you send it.
          </p>
        )
        : null}
      {status === 'ready' && rows.length > 0
        ? (
          <ul id={listId} className={styles.list}>
            {visible.map(({ release, org }) => {
              const saved = release.savedScenarioTime ?? release.updatedScenarioTime
              const headline = release.headline.trim()
              return (
                <li key={release.id}>
                  <article className={`${styles.row} ${styles.heldRow}`} data-testid="draft-row">
                    <Letterhead name={org.name} logo={org.letterhead.logo} compact />
                    <h3 className={styles.rowHeadline}>
                      <Link to={composePath(release.id)}>
                        {headline === '' ? UNTITLED_DRAFT : headline}
                      </Link>
                    </h3>
                    {saved === null
                      ? null
                      : (
                        <p className={styles.meta}>
                          Saved <ScenarioDateline scenarioTime={saved} />
                        </p>
                      )}
                  </article>
                </li>
              )
            })}
          </ul>
        )
        : null}
      {status === 'ready' && capped
        ? (
          <button
            type="button"
            className={styles.button}
            aria-expanded={expanded}
            aria-controls={listId}
            onClick={() => setExpanded(open => !open)}
          >
            {expanded ? 'Show fewer drafts' : `Show all drafts (${rows.length})`}
          </button>
        )
        : null}
    </section>
  )
}
