/**
 * features/personaLibrary/components/PersonaLibraryLink.tsx
 * ---------------------------------------------------------------------------
 * A "Persona library" link button for other staff surfaces (the planner's Settings -> Personas
 * section). STAFF world: a COBRA link button + FontAwesome. Inside a router it navigates
 * client-side (no reload); outside one (an isolated component test) it falls back to a plain
 * `href`, so mounting a host panel never requires a Router.
 */

import { useInRouterContext, useNavigate } from 'react-router-dom'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faIdCard } from '@fortawesome/free-solid-svg-icons'
import { CobraLinkButton } from '@/theme/styledComponents'
import { PERSONA_LIBRARY_PATH } from '../paths'

function RoutedLink({ label }: { readonly label: string }) {
  const navigate = useNavigate()
  return (
    <CobraLinkButton
      data-testid="persona-library-link"
      href={PERSONA_LIBRARY_PATH}
      onClick={event => {
        // Plain left-click: stay in the SPA. Modified clicks keep the browser's own behaviour.
        const modified = event.metaKey || event.ctrlKey || event.shiftKey || event.altKey
        if (event.button !== 0 || modified) return
        event.preventDefault()
        navigate(PERSONA_LIBRARY_PATH)
      }}
      startIcon={<FontAwesomeIcon icon={faIdCard} />}
    >
      {label}
    </CobraLinkButton>
  )
}

export function PersonaLibraryLink({ label = 'Open the persona library' }: { readonly label?: string }) {
  const inRouter = useInRouterContext()
  return inRouter ? (
    <RoutedLink label={label} />
  ) : (
    <CobraLinkButton
      data-testid="persona-library-link"
      href={PERSONA_LIBRARY_PATH}
      startIcon={<FontAwesomeIcon icon={faIdCard} />}
    >
      {label}
    </CobraLinkButton>
  )
}
