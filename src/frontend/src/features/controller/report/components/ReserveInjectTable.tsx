/**
 * features/controller/report/components/ReserveInjectTable.tsx
 * ---------------------------------------------------------------------------
 * "Reserve injects" (#681): the back-pocket injects, each "Reserve (fired)" or "Reserve (unused)".
 * An unused one is a choice, not a miss, so it is listed here in a plain style and nowhere counted
 * as late or unfinished. Nothing prints when the exercise had none.
 */

import { formatStamp, injectName } from '../services/reportFormat'
import type { ReportReserveInject } from '../types/report'
import styles from './report.module.css'

export const RESERVE_METHOD_NOTE =
  'Reserve injects had no planned time. Controllers fired them only if play needed them, so an unused one was not missed.'

export interface ReserveInjectTableProps {
  readonly rows: readonly ReportReserveInject[]
  readonly spansMultipleDays?: boolean
}

export function ReserveInjectTable({ rows, spansMultipleDays = false }: ReserveInjectTableProps) {
  if (rows.length === 0) return null
  return (
    <section className={styles.section} aria-labelledby="report-reserve-h">
      <h2 id="report-reserve-h" className={styles.heading}>
        Reserve injects <small>Extra injects held back in case play slowed down</small>
      </h2>
      <div
        className={styles.tablewrap}
        role="group"
        aria-label="Reserve injects table"
        tabIndex={0} // Scrolls sideways on a narrow screen, so the keyboard must reach it
      >
        <table className={styles.table}>
          <thead>
            <tr>
              <th scope="col">Inject</th>
              <th scope="col">Status</th>
              <th scope="col">Fired</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={`${index}-${row.ref}`}>
                <td>{injectName(row.ref, row.title)}</td>
                <td>{row.firedAt === null ? 'Reserve (unused)' : 'Reserve (fired)'}</td>
                <td className={styles.tcell}>
                  {row.firedAt === null ? '—' : formatStamp(row.firedAt, spansMultipleDays)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.method}>{RESERVE_METHOD_NOTE}</p>
    </section>
  )
}
