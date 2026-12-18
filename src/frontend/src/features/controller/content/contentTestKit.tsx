/**
 * features/controller/content/contentTestKit.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY helpers for the "Channel content" suites (never imported by product code): the seeded
 * ids of the in-memory server (`contentMock`), a TEST editor that exercises the whole editor props
 * contract, and `renderEditorView`, which mounts the real `ContentEditorView` under the console's
 * provider stack. The mock is the real behaviour (versions, 409s, state machine), so a suite drives
 * the actual shell against it and asserts on the "server" afterwards via `contentMockControls`.
 */

/* eslint-disable react-refresh/only-export-components -- test-only helper, never fast-refreshed. */
import { vi } from 'vitest'
import { screen } from '@testing-library/react'
import type { ChannelContentStaffDto, ContentKind } from '@/features/channels/contract'
import { renderRunSheet } from '../runSheet/runSheetTestHarness'
import { ContentEditorView } from './ContentEditorView'
import { contentMock, contentMockControls } from './contentMock'
import type { ContentKindEditorProps } from './kindEditors'
import type { StaffOutletDto } from './types'

export const DRAFT_ID = 'f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b01'
export const SCHEDULED_ID = 'f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b02'
export const ENGINE_ID = 'f5b1a3c2-6d7e-4f80-9a1b-2c3d4e5f6b03'

export function serverItem(id: string): ChannelContentStaffDto {
  const found = contentMockControls.snapshot().find(item => item.id === id)
  if (!found) throw new Error(`no seeded item ${id}`)
  return found
}

/**
 * The first seeded item in `status` (the contract fixtures supply the published / retracted ones).
 */
export function firstWithStatus(status: ChannelContentStaffDto['status']): ChannelContentStaffDto {
  const found = contentMockControls.snapshot().find(item => item.status === status && item.kind === 'article')
    ?? contentMockControls.snapshot().find(item => item.status === status)
  if (!found) throw new Error(`no seeded ${status} item`)
  return found
}

/**
 * A TEST editor that shows the props contract as data attributes and offers buttons that change
 * the draft the way a real editor would (including `onChange` followed by `onSave` in ONE handler).
 */
export function TestEditor(props: ContentKindEditorProps) {
  const { draft, onChange, onPayloadChange, onSave, mode, readOnly } = props
  const { saveState, draftEpoch, outlet, validation } = props
  return (
    <div
      data-testid="test-editor"
      data-mode={mode}
      data-readonly={String(readOnly)}
      data-epoch={draftEpoch}
      data-save-state={saveState}
      data-outlet={outlet?.name ?? ''}
    >
      <label>
        Test headline
        <input
          value={draft.headline}
          readOnly={readOnly}
          onChange={event => onChange({ headline: event.target.value })}
        />
      </label>
      <button
        type="button"
        data-testid="ed-change-and-save"
        onClick={() => {
          onChange({ headline: 'Changed and saved in one handler' })
          void onSave()
        }}
      >
        change and save
      </button>
      <button
        type="button"
        data-testid="ed-late"
        onClick={() => onChange({ headline: 'three' })}
      >
        late edit
      </button>
      <button type="button" data-testid="ed-payload" onClick={() => onPayloadChange({ editedBy: 'test' })}>
        payload
      </button>
      <ul data-testid="ed-validation">
        {validation.messages.map(message => <li key={message}>{message}</li>)}
      </ul>
    </div>
  )
}

export async function outletsOf(kindChannel: 'news' | 'press' | 'weather' = 'news'): Promise<StaffOutletDto[]> {
  return (await contentMock.outlets()).filter(outlet => outlet.channelId === kindChannel)
}

export interface RenderViewOptions {
  readonly item: ChannelContentStaffDto | null
  readonly kind?: ContentKind
  readonly canControl?: boolean
  readonly outlets?: StaffOutletDto[]
}

/** Mounts the real editor view and waits for it. */
export async function renderEditorView(options: RenderViewOptions) {
  const onBack = vi.fn()
  const onNotice = vi.fn()
  const outlets = options.outlets ?? await outletsOf()
  const result = renderRunSheet(
    <ContentEditorView
      kind={options.kind ?? options.item?.kind ?? 'article'}
      initialItem={options.item}
      outlets={outlets}
      canControl={options.canControl ?? true}
      onBack={onBack}
      onNotice={onNotice}
    />,
  )
  await screen.findByTestId('content-editor-view')
  return { ...result, onBack, onNotice }
}
