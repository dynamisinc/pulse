/**
 * features/deviceCheck/DeviceCheckPage.tsx
 * ---------------------------------------------------------------------------
 * `/check`: will this device and network work with Pulse? (exercise-isolation story 09, COR-009.)
 * People open it days before an exercise, with no sign-in. What fails comes with what to do and
 * the addresses their IT team has to allow.
 *
 * WORLD: PRE-AUTH, out of fiction, like the join pages whose neutral skin it shares. No COBRA, no
 * exercise name: it says nothing about any exercise. Every result is an icon AND words (NFR-001).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import type { IconDefinition } from '@fortawesome/fontawesome-svg-core'
import {
  faCircleCheck,
  faCircleNotch,
  faCircleQuestion,
  faCircleXmark,
  faTowerBroadcast,
  faTriangleExclamation,
} from '@fortawesome/free-solid-svg-icons'
import styles from '@/features/login/pages/JoinPage.module.css'
import guestStyles from '@/features/login/pages/GuestJoinPage.module.css'
import { copyToClipboard } from '@/features/participantAdmin/shared/copyToClipboard'
import {
  CHECK_IDS,
  runDeviceCheck,
  type CheckedHosts,
  type CheckId,
  type CheckOutcome,
  type CheckResults,
} from './deviceCheckService'
import own from './DeviceCheckPage.module.css'

const NAME: Readonly<Record<CheckId, string>> = {
  server: 'Signing in',
  live: 'Live updates',
  pictures: 'Pictures',
  storage: 'Staying signed in',
}

const DETAIL: Readonly<Record<CheckId, Readonly<Record<CheckOutcome, string>>>> = {
  server: {
    ok: 'This device can reach Pulse.',
    limited: 'This device can reach Pulse.',
    failed: 'This network is blocking Pulse, so you could not sign in.',
    unknown: 'This could not be checked.',
  },
  live: {
    ok: 'New posts will appear on their own.',
    limited: 'New posts will still appear on their own, but this network makes them slower.',
    failed: 'New posts may not appear until you reload the page.',
    unknown: 'This could not be checked.',
  },
  pictures: {
    ok: 'Pictures and video will load.',
    limited: 'Pictures and video will load.',
    failed: 'This network is blocking pictures and video. The words will still load.',
    unknown: 'This could not be checked.',
  },
  storage: {
    ok: 'This browser will keep you signed in.',
    limited: 'This browser will keep you signed in.',
    failed: 'This browser will not keep you signed in. Turn off private browsing, or try another browser.',
    unknown: 'This could not be checked.',
  },
}

const LOOK: Readonly<Record<CheckOutcome, { icon: IconDefinition; words: string }>> = {
  ok: { icon: faCircleCheck, words: 'Works' },
  limited: { icon: faTriangleExclamation, words: 'Works, but slower' },
  failed: { icon: faCircleXmark, words: 'Does not work' },
  unknown: { icon: faCircleQuestion, words: 'Not checked' },
}

/** The three checks a network can fail; storage is the browser's own. */
const NETWORK: readonly CheckId[] = ['server', 'live', 'pictures']

function verdict(results: CheckResults): { good: boolean; text: string } {
  const outcomes = Object.values(results)
  if (outcomes.includes('failed')) {
    return {
      good: false,
      text: results.server === 'failed'
        ? 'Pulse will not work on this device and network yet.'
        : 'Part of Pulse will not work on this device and network yet.',
    }
  }
  return outcomes.some(outcome => outcome !== 'ok')
    ? { good: true, text: 'This device is ready, with the note below.' }
    : { good: true, text: 'This device is ready for Pulse.' }
}

/** Plain text a visitor can paste into a request to their IT team. */
function reportFor(results: CheckResults, hosts: CheckedHosts): string {
  return [
    'Pulse device check',
    ...CHECK_IDS.map(id => `${NAME[id]}: ${LOOK[results[id] ?? 'unknown'].words}`),
    '',
    'Please allow these addresses over HTTPS (port 443), including WebSocket (wss) connections:',
    ...addressesOf(hosts),
    '',
    `Browser: ${navigator.userAgent}`,
    `Checked: ${new Date().toString()}`,
  ].join('\n')
}

const addressesOf = (hosts: CheckedHosts): string[] =>
  [...new Set([hosts.app, hosts.server, hosts.pictures].filter(host => host !== undefined))]

export function DeviceCheckPage() {
  const [results, setResults] = useState<CheckResults>({})
  const [hosts, setHosts] = useState<CheckedHosts | null>(null)
  const [copied, setCopied] = useState<boolean | null>(null)
  // Each run has its own number, so a late answer of an older run changes nothing.
  const run = useRef(0)

  const start = useCallback(() => {
    const mine = ++run.current
    setResults({})
    setHosts(null)
    setCopied(null)
    void runDeviceCheck((id, outcome) => {
      if (run.current === mine) setResults(known => ({ ...known, [id]: outcome }))
    }).then(checked => {
      if (run.current === mine) setHosts(checked)
    })
  }, [])

  useEffect(() => {
    document.title = 'Pulse device check'
    start()
    const runs = run
    return () => {
      runs.current++
    }
  }, [start])

  const summary = hosts === null ? null : verdict(results)
  const networkProblem = NETWORK.some(id => results[id] === 'failed' || results[id] === 'limited')

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <div className={styles.brandRow}>
          <FontAwesomeIcon icon={faTowerBroadcast} aria-hidden className={styles.brandIcon} />
          <span className={styles.brandLabel}>Pulse</span>
        </div>
        <h1 className={styles.heading}>Check this device</h1>
        <p className={styles.message}>
          Open this page on the device and network you will use on the day.
        </p>

        <div
          role="status"
          className={`${styles.region} ${summary?.good === false ? styles.alert : styles.status}`}
        >
          <FontAwesomeIcon
            icon={summary === null
              ? faCircleNotch
              : summary.good ? faCircleCheck : faTriangleExclamation}
            aria-hidden
            className={`${styles.regionIcon} ${summary === null ? styles.spinner : ''}`}
          />
          <p className={styles.message}>
            {summary?.text ?? 'Checking. This can take up to half a minute.'}
          </p>
        </div>

        <ul className={own.list}>
          {CHECK_IDS.map(id => {
            const outcome = results[id]
            return (
              <li key={id} className={own.item}>
                <FontAwesomeIcon
                  icon={outcome === undefined ? faCircleNotch : LOOK[outcome].icon}
                  aria-hidden
                  className={`${own.icon} ${outcome === undefined ? styles.spinner : own[outcome]}`}
                />
                <div>
                  <p className={own.name}>
                    {`${NAME[id]}: ${outcome === undefined ? 'checking' : LOOK[outcome].words}`}
                  </p>
                  {outcome === undefined
                    ? null
                    : <p className={own.detail}>{DETAIL[id][outcome]}</p>}
                </div>
              </li>
            )
          })}
        </ul>

        {hosts !== null ? (
          <>
            {networkProblem ? (
              <>
                <h2 className={own.subheading}>What to do</h2>
                <p className={styles.message}>
                  Try another network, such as a phone hotspot. To fix this network, send your IT
                  team these results. They need to allow HTTPS and WebSocket (wss) connections on
                  port 443 to:
                </p>
                <ul className={own.addresses}>
                  {addressesOf(hosts).map(host => <li key={host}>{host}</li>)}
                </ul>
              </>
            ) : null}
            <button
              type="button"
              className={styles.action}
              onClick={() => void copyToClipboard(reportFor(results, hosts)).then(setCopied)}
            >
              Copy results
            </button>
            <p role="status" className={styles.message}>
              {copied === null
                ? ''
                : copied ? 'Copied. Paste it into an email.' : 'Copying did not work. Take a screenshot instead.'}
            </p>
            <button type="button" className={guestStyles.quietAction} onClick={start}>
              Check again
            </button>
          </>
        ) : null}
      </div>
    </main>
  )
}
