/**
 * features/weather/staff/staffTestKit.tsx
 * ---------------------------------------------------------------------------
 * TEST-ONLY (never imported by product code). `EditorHost` stands in for the shell's editor slot:
 * it owns a draft, hands the real `ContentKindEditorProps` contract to a weather editor and shows
 * the draft as JSON, so a test asserts on exactly what the shell would hold and send. It renders
 * under the console's provider stack (COBRA theme, exercise context, React Query) through the
 * same harness the news editor's suites use. Weather reads answer from the weather mock (zones).
 */

/* eslint-disable react-refresh/only-export-components -- test-only helper, never fast-refreshed. */
import { useState, type ComponentType } from 'react'
import { screen } from '@testing-library/react'
import type { ChannelContentStaffDto, ContentKind, ContentWriteRequest } from '@/features/channels/contract'
import { blankDraft } from '@/features/controller/content/draftModel'
import type {
  ContentEditableFields,
  ContentKindEditorProps,
} from '@/features/controller/content/kindEditors'
import type { StaffOutletDto } from '@/features/controller/content/types'
import { outletsOf } from '@/features/controller/content/contentTestKit'

export async function weatherOutlet(): Promise<StaffOutletDto> {
  const outlet = (await outletsOf('weather'))[0]
  if (!outlet) throw new Error('no weather outlet in the mock')
  return outlet
}

export function blank(
  kind: ContentKind,
  outlet: StaffOutletDto,
  over: Partial<ContentWriteRequest> = {},
) {
  return { ...blankDraft(kind, outlet.id), ...over }
}

export interface EditorHostProps {
  readonly Editor: ComponentType<ContentKindEditorProps>
  readonly kind: ContentKind
  readonly initial: ContentWriteRequest
  readonly outlet: StaffOutletDto | null
  readonly readOnly?: boolean
  readonly mode?: ContentKindEditorProps['mode']
  readonly validation?: readonly string[]
  readonly item?: ChannelContentStaffDto | null
  readonly replacement?: ContentWriteRequest
}

export function EditorHost(props: EditorHostProps) {
  const [draft, setDraft] = useState(props.initial)
  const [epoch, setEpoch] = useState(0)
  const patch = (change: Partial<ContentEditableFields>) => {
    setDraft(current => ({ ...current, ...change }))
  }
  return (
    <div>
      <props.Editor
        kind={props.kind}
        mode={props.mode ?? 'edit'}
        draft={draft}
        item={props.item ?? null}
        outlet={props.outlet}
        draftEpoch={epoch}
        onChange={patch}
        onPayloadChange={payload => patch({ payload })}
        onSave={() => Promise.resolve()}
        saveState="idle"
        validation={{ messages: props.validation ?? [] }}
        readOnly={props.readOnly ?? false}
        ownsDeliveryOptions={props.kind === 'weather_product'}
      />
      <button
        type="button"
        data-testid="host-replace"
        onClick={() => {
          setDraft(props.replacement ?? draft)
          setEpoch(value => value + 1)
        }}
      >
        replace
      </button>
      <pre data-testid="host-draft">{JSON.stringify(draft)}</pre>
    </div>
  )
}

/** The draft the host currently holds. */
export function heldDraft(): ContentWriteRequest {
  return JSON.parse(screen.getByTestId('host-draft').textContent ?? '{}') as ContentWriteRequest
}

/** The payload the host currently holds, as a plain record. */
export function heldPayload(): Record<string, unknown> {
  return heldDraft().payload as Record<string, unknown>
}
