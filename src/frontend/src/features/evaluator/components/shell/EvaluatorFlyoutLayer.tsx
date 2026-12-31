/**
 * features/evaluator/components/shell/EvaluatorFlyoutLayer.tsx
 * ---------------------------------------------------------------------------
 * Everything absolutely-positioned against the work-area frame: whichever
 * toolstrip flyout is open — driven by the shell's shared active-tool state
 * (`useToolstrip().activeToolId`, `@/features/staffShell/toolRegistry`), not
 * local evaluator state, since "one flyout open at a time" is a shell-owned
 * invariant (D7-011) — plus the annotation-capture popover, which can appear
 * over any view.
 */

import { useToolstrip } from '@/features/staffShell/toolRegistry'
import { EVALUATOR_TOOLS } from '../../evaluatorTools'
import { AnnotationCapture } from '../AnnotationCapture'
import { useEvaluatorState } from '../../contexts/EvaluatorStateContext'
import type { AnnotationCategory } from '../../types'
import type { NoteCategory } from '../../services/notesService'

/** The mock dashboard's annotation popover: browser state only, lost on reload. */
function MockAnnotationCapture() {
  const mock = useEvaluatorState()
  if (!mock.annotationPopoverOpen) return null
  return (
    <AnnotationCapture
      title="NEW ANNOTATION"
      anchorLabel={mock.annotationAnchor}
      category={mock.annotationCategory.toLowerCase() as NoteCategory}
      body={mock.annotationNote}
      onCategoryChange={category => (
        mock.setAnnotationCategory(category.toUpperCase() as AnnotationCategory)
      )}
      onBodyChange={mock.setAnnotationNote}
      onSave={mock.saveAnnotation}
      onCancel={mock.closeAnnotation}
    />
  )
}

export function EvaluatorFlyoutLayer() {
  const { activeToolId } = useToolstrip()
  const ActiveFlyout = EVALUATOR_TOOLS.find(tool => tool.id === activeToolId)?.Flyout

  return (
    <>
      {ActiveFlyout && <ActiveFlyout />}
      <MockAnnotationCapture />
    </>
  )
}
