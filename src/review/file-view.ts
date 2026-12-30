// One file of a review as the code view shows it: its content at head, with the added and removed lines.
import * as git from '../git/git.ts'
import { languageOf } from '../diff/symbols.ts'
import { httpError, state } from './state.ts'
import type { FileView } from '../shared/types.ts'

export async function fileView(key: string, path: string): Promise<FileView> {
  const st = state(key)
  const f = st.files.find((x) => x.path === path) ??
    (st.index.files.has(path) ? { path, status: 'unchanged' as const, language: languageOf(path) } : undefined)
  if (!f) throw httpError(404, `file not found at head: ${path}`)
  if ('leftOut' in f && f.leftOut?.kind === 'binary') {
    const [before, after] = await Promise.all([git.sizeAt(st.ref.repo, st.baseSha, f.oldPath ?? path), git.sizeAt(st.ref.repo, st.headSha, path)])
    return { path, language: 'text', content: '', addedLines: [], removed: [], blocks: [], binary: { before, after } }
  }
  if (f.status === 'deleted') {
    const old = (await git.fileAt(st.ref.repo, st.baseSha, path)) ?? ''
    return { path, language: f.language, content: '', addedLines: [], removed: [{ beforeLine: 1, lines: old.split('\n') }], blocks: [] }
  }
  const content = st.index.files.get(path) ?? (await git.fileAt(st.ref.repo, st.headSha, path)) ?? ''
  const { addedLines, removed } = f.status === 'unchanged'
    ? { addedLines: [], removed: [] }
    : await git.lineChanges(st.ref.repo, st.baseSha, st.headSha, path, 'oldPath' in f ? f.oldPath : undefined, 'generated' in f && !!f.generated)
  const blocks = (st.blocks.get(path) ?? []).map(({ id, startLine, endLine }) => ({ id, startLine, endLine }))
  return { path, language: f.language, content, addedLines, removed, blocks }
}
