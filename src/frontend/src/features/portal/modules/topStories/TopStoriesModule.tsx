/**
 * features/portal/modules/topStories/TopStoriesModule.tsx
 * ---------------------------------------------------------------------------
 * The portal's lead module (exercise-portal story 09, #773; PRT-004, PRT-006,
 * PRT-030/031, COR-053, NFR-001/002/008; D2-001, D2-008): a hero story and up
 * to six cards, each linking to the article on its outlet, with the outlet's
 * name as the source chip. Data and the hold-new-stories rule: `useTopStories`.
 *
 * The platform adds NO label of its own (FC-9.5): kicker, headline and dek are
 * drawn exactly as authored, and normalcy and incident render alike (XC-002).
 * Times only through `ScenarioDateline`. The lead's picture carries the
 * EXERCISE chip; `ContentMedia` adds the exercise bands when required.
 *
 * The "N new stories" button is fixed (out of flow, so it never moves a story)
 * and comes first in DOM order. World: participant. CSS module over the portal
 * skin variables; no COBRA, no MUI.
 */

import { useLayoutEffect, useRef } from 'react'
import {
  ContentMedia,
  ScenarioDateline,
  type ChannelContentSummaryDto,
  type UseContentListOptions,
} from '@/features/channels'
import { ModuleFrame, ModuleLink, type PortalModuleProps } from '../../layout'
import { storyStill } from './storyStill'
import { useTopStories } from './useTopStories'
import styles from './TopStoriesModule.module.css'

export interface TopStoriesModuleProps extends PortalModuleProps {
  /** Test seam: an injected stream connection (stable references). */
  readonly stream?: UseContentListOptions['stream']
}

interface StoryProps {
  readonly moduleId: PortalModuleProps['moduleId']
  readonly story: ChannelContentSummaryDto
}

const authored = (text: string | null): text is string => text !== null && text.trim() !== ''

function Headline({ moduleId, story }: StoryProps) {
  return (
    <ModuleLink
      moduleId={moduleId}
      to={story.permalink}
      clickTarget={{ contentId: story.id }}
      className={styles.link}
    >
      {story.headline}
    </ModuleLink>
  )
}

function Dateline({ story }: { readonly story: ChannelContentSummaryDto }) {
  return (
    <p className={styles.meta}>
      <ScenarioDateline
        scenarioTime={story.publishedScenarioTime}
        updatedScenarioTime={story.updatedScenarioTime}
        format="relative"
      />
    </p>
  )
}

/**
 * Calls `onLost` if the element is removed while it, or something in it, holds focus.
 * A layout cleanup runs before the node leaves the DOM, while focus is still there.
 */
function useFocusLost<T extends HTMLElement>(onLost: () => void) {
  const ref = useRef<T>(null)
  const lost = useRef(onLost)
  useLayoutEffect(() => {
    lost.current = onLost
  })
  useLayoutEffect(() => {
    const node = ref.current
    return () => {
      if (node?.contains(document.activeElement)) lost.current()
    }
  }, [])
  return ref
}

/** The "N new stories" button. */
function NewStoriesPill({ count, onActivate, onFocusLost }: {
  readonly count: number
  readonly onActivate: () => void
  readonly onFocusLost: () => void
}) {
  const ref = useFocusLost<HTMLButtonElement>(onFocusLost)
  return (
    <button
      ref={ref}
      type="button"
      className={styles.newStories}
      onClick={onActivate}
      data-testid="top-stories-new"
    >
      {`${count} new ${count === 1 ? 'story' : 'stories'}`}
    </button>
  )
}

function StoryCard({ moduleId, story, onFocusLost }: StoryProps & {
  readonly onFocusLost: () => void
}) {
  const ref = useFocusLost<HTMLLIElement>(onFocusLost)
  const still = storyStill(story.hero)
  return (
    <li ref={ref} className={styles.card} data-testid="top-stories-card">
      {still && <ContentMedia media={still} showCaption={false} />}
      <p className={styles.source}>{story.outlet.name}</p>
      <h3 className={styles.cardHeadline}>
        <Headline moduleId={moduleId} story={story} />
      </h3>
      <Dateline story={story} />
    </li>
  )
}

export function TopStoriesModule({ moduleId, trackClick, stream }: TopStoriesModuleProps) {
  const leadHeadingRef = useRef<HTMLHeadingElement>(null)
  // Why focus must move to the lead; honoured once the new lead has rendered.
  const focusLead = useRef<'activated' | 'pill-lost' | 'card-lost' | null>(null)
  const { status, stories, lead, cards, pendingCount, canShowNewStories, showNewStories } =
    useTopStories({ stream })
  useLayoutEffect(() => {
    const reason = focusLead.current
    // After activation, wait for the pill to go: the new lead renders with it gone.
    if (reason === null || (reason === 'activated' && canShowNewStories)) return
    focusLead.current = null
    if (leadHeadingRef.current) {
      // Only a pill that went on its own scrolls the lead into view. A card leaves a
      // reader who is held where they are; scrolling them to the top would apply the hold.
      leadHeadingRef.current.focus({ preventScroll: reason !== 'pill-lost' })
      return
    }
    // No lead (the list is being read again): the module's heading, which the frame owns.
    const heading = document.querySelector<HTMLElement>(
      `[data-portal-module="${CSS.escape(moduleId)}"] h2`,
    )
    heading?.setAttribute('tabindex', '-1')
    heading?.focus()
  }, [moduleId, status, stories, canShowNewStories])
  const leadStill = lead ? storyStill(lead.hero) : null

  return (
    <ModuleFrame
      moduleId={moduleId}
      title="Top Stories"
      status={status}
      announce={{ arrivals: pendingCount }}
    >
      {canShowNewStories && (
        <NewStoriesPill
          count={pendingCount}
          onActivate={() => {
            trackClick()
            focusLead.current = 'activated'
            showNewStories()
          }}
          onFocusLost={() => { focusLead.current ??= 'pill-lost' }}
        />
      )}

      {lead && (
        // Not keyed by story: the heading stays put, so focus survives a merge.
        <article className={styles.lead} data-testid="top-stories-lead">
          {leadStill && <ContentMedia media={leadStill} watermark showCaption={false} />}
          {authored(lead.kicker) && <p className={styles.kicker}>{lead.kicker}</p>}
          <h3 ref={leadHeadingRef} tabIndex={-1} className={styles.leadHeadline}>
            <Headline moduleId={moduleId} story={lead} />
          </h3>
          {authored(lead.dek) && <p className={styles.dek}>{lead.dek}</p>}
          <p className={styles.source}>{lead.outlet.name}</p>
          <Dateline story={lead} />
        </article>
      )}

      {cards.length > 0 && (
        <ul className={styles.grid}>
          {cards.map(story => (
            <StoryCard
              key={story.id}
              moduleId={moduleId}
              story={story}
              onFocusLost={() => { focusLead.current ??= 'card-lost' }}
            />
          ))}
        </ul>
      )}
    </ModuleFrame>
  )
}
