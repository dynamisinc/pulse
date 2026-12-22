/** Story 09 (NFR-004): an unsafe attachment URL never becomes a link. */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MOCK_RELEASE_DOCUMENT_MEDIA } from '../mocks'
import { AttachmentBlock } from './AttachmentBlock'

const file = { mediaId: MOCK_RELEASE_DOCUMENT_MEDIA.id, fileName: 'plan.pdf', sizeBytes: 2048 }

describe('AttachmentBlock', () => {
  it.each(['javascript:alert(1)', 'http://files.example/plan.pdf', 'data:application/pdf,x'])(
    'shows "PDF not available" and no link for %s',
    url => {
      const { container } = render(
        <AttachmentBlock document={file} media={[{ ...MOCK_RELEASE_DOCUMENT_MEDIA, url }]} />,
      )
      expect(screen.getByText('PDF not available')).toBeTruthy()
      expect(container.querySelector('a')).toBeNull()
      expect(screen.queryByText('(opens in a new tab)')).toBeNull()
    },
  )
})
