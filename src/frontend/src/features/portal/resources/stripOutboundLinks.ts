/**
 * features/portal/resources/stripOutboundLinks.ts
 * ---------------------------------------------------------------------------
 * The shelf has NO external links (FC-9.3; story 15 "nothing links out").
 * `SanitizedBody` keeps https / mailto / tel links for the channels that allow
 * them, so the shelf unwraps every link that is not an in-sim (host-relative)
 * path before handing the body to it: the text stays, the link goes. The write
 * path (story 04) already strips them; this is defense in depth.
 *
 * Built on the foundation's sanitizer (which marks in-sim links) and an inert
 * `DOMParser` document: nothing here runs script or writes to the page. The
 * result is still rendered only by `SanitizedBody`.
 *
 * World: participant. No UI.
 */

import { sanitizeBodyHtml } from '@/features/channels/primitives'

/** `bodyHtml` with every non-in-sim link replaced by its own text. */
export function stripOutboundLinks(bodyHtml: string): string {
  const parsed = new DOMParser().parseFromString(sanitizeBodyHtml(bodyHtml), 'text/html')
  for (const link of parsed.body.querySelectorAll('a:not([data-insim-link])')) {
    for (const note of link.querySelectorAll('[data-new-tab-note]')) note.remove()
    link.replaceWith(...link.childNodes)
  }
  // XMLSerializer, not `innerHTML`: raw-HTML properties stay confined to `SanitizedBody` (FC-9 r6).
  const serializer = new XMLSerializer()
  return Array.from(parsed.body.childNodes, node => serializer.serializeToString(node)).join('')
}
