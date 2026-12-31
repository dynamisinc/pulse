/**
 * features/evaluator/components/timeline/NoteCapture.tsx
 * ---------------------------------------------------------------------------
 * The live timeline's capture popover (evaluator-tools story 02): the draft and the one write an
 * evaluator has (COR-013), around `AnnotationCapture`. The draft lives here, not in the explorer,
 * so typing does not re-render the list. A failed save keeps the text. STAFF world (COBRA).
 */

import { useRef, useState, type RefObject } from 'react'
import { useMutation } from '@tanstack/react-query'
import {
  createNote,
  DEFAULT_NOTE_CATEGORY,
  isLostResponse,
  noteErrorMessage,
  type NoteAnchorKind,
  type NoteCategory,
} from '../../services/notesService'
import { AnnotationCapture } from '../AnnotationCapture'

export interface NoteTarget {
  anchorKind: NoteAnchorKind
  anchorPostId?: string
  label: string
}

export interface NoteCaptureProps {
  target: NoteTarget
  fieldRef: RefObject<HTMLTextAreaElement | null>
  onCancel: () => void
  onSaved: (id: string) => void
  /** As a save starts: the note rows already on the timeline. */
  onSaveStart: () => ReadonlySet<string>
  /** A save got no answer, or a gateway's: re-read the timeline, in case it was saved. */
  onUnconfirmed: (notesBefore: ReadonlySet<string>) => void
}

export function NoteCapture({
  target,
  fieldRef,
  onCancel,
  onSaved,
  onSaveStart,
  onUnconfirmed,
}: NoteCaptureProps) {
  const [category, setCategory] = useState<NoteCategory>(DEFAULT_NOTE_CATEGORY)
  const [body, setBody] = useState('')
  // Set before React re-renders, so two fast Enters send one request.
  const sending = useRef(false)
  const save = useMutation({
    mutationFn: createNote,
    // Offline it must fail, not pause on "Saving…" with Cancel and Esc ignored.
    networkMode: 'always',
    onMutate: () => onSaveStart(),
    onSuccess: onSaved,
    onError: (error, _draft, notesBefore) => {
      if (isLostResponse(error) && notesBefore) onUnconfirmed(notesBefore)
    },
    onSettled: () => { sending.current = false },
  })

  return (
    <AnnotationCapture
      title="NEW NOTE"
      anchorLabel={target.label}
      category={category}
      body={body}
      onCategoryChange={setCategory}
      onBodyChange={setBody}
      fieldRef={fieldRef}
      saving={save.isPending}
      error={save.isError ? noteErrorMessage(save.error, target.anchorKind) : null}
      footnote="Notes cannot be edited or deleted"
      onCancel={onCancel}
      onSave={() => {
        if (sending.current) return
        sending.current = true
        save.mutate({
          category,
          body,
          anchorKind: target.anchorKind,
          ...(target.anchorPostId !== undefined ? { anchorPostId: target.anchorPostId } : {}),
        })
      }}
    />
  )
}
