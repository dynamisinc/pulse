/**
 * features/controller/content/article/ArticleEditor.tsx
 * ---------------------------------------------------------------------------
 * The component registered for the `article` kind (news-network story 17). STAFF world.
 *
 * WHY IT IS A STUB. The staff route registry imports surfaces statically, and this file is reached
 * from `/staff/content` -> `editors.ts` -> `registerArticleEditor.ts`, so it is in the app's main
 * bundle. Tiptap and ProseMirror are large and a participant's phone must never download them: the
 * real form (`ArticleForm.tsx`, which pulls in `BodyEditor` and `bodySchema`) is loaded with
 * `React.lazy` the first time an article opens. Registration and readiness (`articleModel`,
 * `registerArticleEditor`) import no Tiptap. The fallback is an accessible status line.
 */

import { Suspense, lazy } from 'react'
import { Box } from '@mui/material'
import type { ContentKindEditorProps } from '../kindEditors'

const ArticleForm = lazy(() => import('./ArticleForm'))

export function ArticleEditor(props: ContentKindEditorProps) {
  return (
    <Suspense
      fallback={(
        <Box role="status" data-testid="article-editor-loading" sx={{ fontSize: 14, p: 1 }}>
          Loading editor
        </Box>
      )}
    >
      <ArticleForm {...props} />
    </Suspense>
  )
}
