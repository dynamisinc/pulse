/**
 * The help button of one control (#962), beside the control's own heading. It takes the heading's colour and
 * adds nothing to the height of its row. STAFF world only.
 */

import { useState } from 'react'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faCircleInfo } from '@fortawesome/free-solid-svg-icons'
import { useStaffNavigation } from '@/features/app-shell'
import { STAFF_COARSE_POINTER_MEDIA, STAFF_TOUCH_TARGET_PX } from '@/features/staffShell/staffShellTokens'
import { CobraIconButton } from '@/theme/styledComponents'
import { HelpPanel } from './HelpPanel'
import { CONTROL_HELP, type HelpControlId } from './helpContent'

const SIZE_PX = 24
/** Room given back above and below, so a heading row stays as tall as its text. */
const overlap = (size: number) => `${-(size - 14) / 2}px`

export function ControlHelpButton({ control, color }: { control: HelpControlId; color?: string }) {
  const navigation = useStaffNavigation()
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  if (!navigation) return null

  const help = CONTROL_HELP[control]
  return (
    <>
      <CobraIconButton
        label={`Help: ${help.title}`}
        aria-haspopup="dialog"
        aria-expanded={anchor !== null}
        onClick={event => setAnchor(event.currentTarget)}
        sx={{
          flex: 'none',
          width: SIZE_PX,
          height: SIZE_PX,
          my: overlap(SIZE_PX),
          p: 0,
          fontSize: 14,
          color: color ?? 'text.secondary',
          [STAFF_COARSE_POINTER_MEDIA]: {
            width: STAFF_TOUCH_TARGET_PX,
            height: STAFF_TOUCH_TARGET_PX,
            my: overlap(STAFF_TOUCH_TARGET_PX),
          },
        }}
      >
        <FontAwesomeIcon icon={faCircleInfo} />
      </CobraIconButton>
      <HelpPanel
        anchor={anchor}
        onClose={() => setAnchor(null)}
        title={help.title}
        help={help}
        role={navigation.role}
      />
    </>
  )
}
