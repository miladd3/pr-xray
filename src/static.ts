// `--static out.html`: one self-contained file with the review, summaries and labels baked in.
// The UI reads the baked responses instead of calling the server; Ask, Flow and review marks are disabled.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import * as review from './server/review.ts'
import type { ReviewRef } from './shared/types.ts'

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
  if (r.aiStatus === 'pending' || r.labelsStatus === 'pending') progress('waiting for AI summaries and labels…')
  await review.settled(r.key)
  r = review.getReview(r.key)
  const k = r.key
  const responses: Record<string, unknown> = {}
  responses[`/reviews/${k}`] = { ...r, readOnly: true }
  responses[`/reviews/${k}/threads`] = review.listThreads(k)
  responses[`/reviews/${k}/flows`] = review.listFlows(k)
  for (const f of r.files) {
    const view = await review.fileView(k, f.path)
    responses[`/reviews/${k}/file?${new URLSearchParams({ path: f.path })}`] = view
    for (const sym of view.knownSymbols) {
      responses[`/reviews/${k}/hover?${new URLSearchParams({ file: f.path, symbol: sym })}`] = await review.hover(k, f.path, sym, false)
    }
  }
  const payload = JSON.stringify({ key: k, responses }).replace(/</g, '\\u003c')
  const html = inlineUi(dist).replace('<head>', `<head>\n<script>window.__PR_XRAY_STATIC__=${payload}</script>`)
  writeFileSync(out, html)
  return { review: r, bytes: Buffer.byteLength(html) }
}
