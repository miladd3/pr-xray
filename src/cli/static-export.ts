// `--static out.html`: one self-contained file with the review, summaries and notes baked in.
// It is readable without scripts (static-page.ts), e.g. in a phone's file preview. With scripts, the UI takes over: it
// reads the baked responses instead of calling the server; Ask and review marks are disabled.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { reviewHtml } from './static-page.ts'
import * as review from '../review/state.ts'
import { mapFew } from '../git/git.ts'
import { fileView } from '../review/file-view.ts'
import type { ReviewRef } from '../shared/types.ts'

const MIME: Record<string, string> = { woff2: 'font/woff2', woff: 'font/woff', svg: 'image/svg+xml', png: 'image/png' }

/** Inline the built UI's JS, CSS and fonts into index.html. */
function inlineUi(dist: string): string {
  let html = readFileSync(join(dist, 'index.html'), 'utf8')
  const asset = (p: string) => join(dist, p.replace(/^\//, ''))
  html = html.replace(/<link rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (_, href: string) => {
    const css = readFileSync(asset(href), 'utf8').replace(/url\((\/assets\/[^)]+)\)/g, (_m, u: string) => {
      const ext = u.split('.').pop()!
      return `url(data:${MIME[ext] ?? 'application/octet-stream'};base64,${readFileSync(asset(u)).toString('base64')})`
    })
    return `<style>${css}</style>`
  })
  html = html.replace(/<link rel="modulepreload"[^>]*>/g, '')
  html = html.replace(/<script type="module" crossorigin src="([^"]+)"><\/script>/g, (_, src: string) => {
    const js = readFileSync(asset(src), 'utf8').replace(/<\/script/gi, '<\\/script')
    return `<script type="module">${js}</script>`
  })
  return html
}

export async function writeStatic(ref: ReviewRef, dist: string, out: string, progress: (msg: string) => void) {
  let r = await review.openReview(ref)
  if (r.aiStatus === 'pending' || r.notesStatus === 'pending') progress('waiting for AI summaries and notes…')
  await review.settled(r.key)
  r = review.getReview(r.key)
  const k = r.key
  const responses: Record<string, unknown> = {}
  responses[`/reviews/${k}`] = { ...r, readOnly: true }
  responses[`/reviews/${k}/threads`] = review.listThreads(k)
  const views = await mapFew(r.files, (f) => fileView(k, f.path))
  r.files.forEach((f, i) => { responses[`/reviews/${k}/file?${new URLSearchParams({ path: f.path })}`] = views[i] })
  // Compressed: a large change is megabytes of code. The page unpacks it (web/src/lib/http.ts).
  const payload = gzipSync(JSON.stringify({ key: k, responses }), { level: 9 }).toString('base64')
  // Function replacements: the text may hold "$&", which a replacement string would expand.
  const html = inlineUi(dist)
    .replace('<head>', () => `<head>\n<script type="application/gzip" id="pr-xray-static" data-key="${k}">${payload}</script>`)
    .replace('<div id="app"></div>', () => `<div id="app">${reviewHtml(r)}</div>`)
  writeFileSync(out, html)
  return { review: r, bytes: Buffer.byteLength(html) }
}
