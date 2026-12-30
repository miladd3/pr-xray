// The review as plain HTML, for places that don't run scripts, such as a phone's file preview. The UI replaces it when
// scripts run. Pure text in, text out.
import type { ChangedFile, Review } from '../shared/types.ts'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

const STYLE = `.plain{max-width:720px;margin:0 auto;padding:16px;font-size:16px;line-height:1.5;overflow-wrap:anywhere}
.plain h1{font-size:22px}.plain h2{margin-top:28px;font-size:18px}.plain h3{margin:0;font-size:15px}
.plain article{padding:12px 0;border-top:1px solid #8886}.plain p{margin:6px 0;white-space:pre-line}
.plain summary{padding:8px 0;cursor:pointer}.plain small{opacity:.75}
.plain pre{margin:4px 0;padding:6px 8px;background:#8882;font-size:13px;white-space:pre-wrap}`

const stats = (f: ChangedFile) => `<small>${f.status}${f.additions || f.deletions ? `, +${f.additions} −${f.deletions}` : ''}</small>`

const LOOK = { full: '', outline: 'Quick look only: the AI saw an outline of this file.', none: 'The AI did not look at this file.' }

function fileHtml(f: ChangedFile): string {
  const notes = (f.notes?.notes ?? []).map((n) => `<li><b>${esc(n.title)}</b>${n.likely ? ' <small>(likely)</small>' : ''}<p>${esc(n.text)}</p>${
    n.evidence ? `<pre>${esc(n.evidence)}</pre>` : ''}</li>`).join('')
  return `<article><h3>${esc(f.path)}</h3>${stats(f)}
${f.aiReason ? `<p>⚑ ${esc(f.aiReason)}</p>` : ''}${f.why || f.summary ? `<p>${esc(f.why || f.summary!)}</p>` : ''}${
    f.look && LOOK[f.look] ? `<p><small>${LOOK[f.look]}</small></p>` : ''}${notes ? `<ul>${notes}</ul>` : ''}</article>`
}

export function reviewHtml(r: Review): string {
  const important = r.files.filter((f) => f.class === 'important')
  const boring = r.files.filter((f) => f.class === 'boring' && !f.leftOut)
  const groups = new Map<string, ChangedFile[]>()
  for (const f of r.files) if (f.class === 'boring' && f.leftOut) groups.set(f.leftOut.label, [...groups.get(f.leftOut.label) ?? [], f])
  return `<style>${STYLE}</style><div class="plain">
<h1>${esc(r.ref.title || r.commits.at(-1)?.subject || r.ref.head)}</h1>
<p><small>${esc(r.ref.headLabel ?? r.ref.head)} into ${esc(r.ref.baseLabel ?? r.ref.base)}, ${r.files.length} files. This is the short version. To see the code, open this file in a browser.</small></p>
${r.overview ? `<p>${esc(r.overview.overall)}</p>` : ''}
<h2>Important (${important.length})</h2>
${important.map(fileHtml).join('\n') || '<p>Nothing important in this change.</p>'}
<h2>Boring (${r.files.length - important.length})</h2>
${r.overview ? `<p>${esc(r.overview.boringSummary)}</p>` : ''}
${boring.length ? `<details><summary>${boring.length} files, one by one</summary>${boring.map(fileHtml).join('\n')}</details>` : ''}
${[...groups].map(([label, files]) => `<details><summary>${files.length} ${esc(label)}. <small>${esc(files[0].leftOut!.note)}</small></summary><ul>${
    files.map((f) => `<li>${esc(f.path)} ${stats(f)}</li>`).join('')}</ul></details>`).join('\n')}
</div>`
}
