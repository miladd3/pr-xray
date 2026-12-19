// Records docs/demo.mp4 and docs/demo.gif from the real app. Encodes with Swift on macOS, or with ffmpeg when FFMPEG
// points at one (e.g. on Linux). Guide: README.md in this folder.
//   node scripts/demo-video/record.mjs                  full render, writes docs/demo.mp4 and docs/demo.gif
//   node scripts/demo-video/record.mjs --stills 8,13,22 only these seconds, writes .demo/video/grid.png
//   add --keep to leave the frames in .demo/video/frames, e.g. to try other GIF settings
//   add --fresh to ask the AI again instead of reusing .demo/video/answers.json
import http from 'node:http'
import fs from 'node:fs'
import { join } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'

const HERE = import.meta.dirname
const ROOT = join(HERE, '../..')
const WORK = join(ROOT, '.demo/video')
const SHOP = join(ROOT, '.demo/shop')
const FONTS = join(ROOT, 'skills/pr-xray/app/web/assets')
const CHROME = process.env.CHROME ?? (process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'google-chrome')
const FFMPEG = process.env.FFMPEG
const FPS = 60
const PORT = { app: 4399, stage: 4488, chrome: 9444 }
const QUESTION = { flow: 'What runs when checkout is submitted?', ask: 'Is this change risky? Two sentences.' }

const args = process.argv.slice(2)
const stills = args.includes('--stills') ? args[args.indexOf('--stills') + 1].split(',').map(Number) : null
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const children = []
process.on('exit', () => children.forEach((c) => c.kill()))
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(1))

fs.mkdirSync(WORK, { recursive: true })
execFileSync('bash', [join(ROOT, 'scripts/make-demo.sh')], { stdio: 'inherit' })
const diff = execFileSync('git', ['-C', SHOP, 'diff', 'main..factory/retry-charges'])

// 1. The real app, with its own data folder so the user's reviews are untouched.
const app = spawn('node', [join(ROOT, 'skills/pr-xray/app/pr-xray.mjs'), 'main..factory/retry-charges', '--repo', SHOP, '--no-open', '--port', String(PORT.app)],
  { env: { ...process.env, XDG_CACHE_HOME: join(WORK, 'cache') } })
children.push(app)
const [UP, KEY] = await new Promise((resolve, reject) => {
  let log = ''
  const read = (d) => { log += d; const m = log.match(/(http:\/\/127\.0\.0\.1:\d+)\/review\/(\w+)/); if (m) resolve([m[1], m[2]]) }
  app.stdout.on('data', read); app.stderr.on('data', read)
  app.on('exit', () => reject(new Error('pr-xray did not start:\n' + log)))
})
const api = async (path, body) => {
  const r = await fetch(`${UP}/api/reviews/${KEY}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`)
  return r.json()
}

// 2. Real AI answers, kept so every later render shows the same text.
console.log('Waiting for summaries and notes…')
let review
for (let i = 0; ; i++) {
  const r = (review = await api(''))
  if (r.ai.backend !== 'claude' && r.ai.backend !== 'codex') throw new Error('Needs a logged-in claude or codex CLI.')
  if (r.aiStatus === 'done' && r.notesStatus === 'done') break
  if (i > 150) throw new Error(`AI not done after 5 minutes: ${r.aiStatus}, ${r.notesStatus}`)
  await sleep(2000)
}
const answersFile = join(WORK, 'answers.json')
if (args.includes('--fresh') || !fs.existsSync(answersFile)) {
  console.log('Asking the AI the questions in the video…')
  const [flow, ask] = await Promise.all([
    api('/flows', { question: QUESTION.flow }),
    // The change the video points at: the session one, which the commit message never mentions.
    api('/ask', { file: 'src/auth/session.ts', symbol: review.files.find((f) => f.path === 'src/auth/session.ts').notes?.notes[0]?.title ?? 'Change at line 14', blocks: ['B1'], question: QUESTION.ask }),
  ])
  fs.writeFileSync(answersFile, JSON.stringify({ flow, ask }, null, 2))
}
const { flow, ask } = JSON.parse(fs.readFileSync(answersFile, 'utf8'))

// 3. Stage page + app on one origin. Saved answers replace the slow AI calls.
let asked = false
const TYPES = { html: 'text/html', js: 'text/javascript', txt: 'text/plain', woff2: 'font/woff2' }
http.createServer(async (req, res) => {
  const json = (b) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(b)) }
  if (req.url.startsWith('/s/')) {
    const f = req.url.slice(3).replace(/[^\w.-]/g, '')
    res.setHeader('content-type', TYPES[f.split('.').pop()] ?? 'text/plain')
    if (f === 'diff.txt') return res.end(diff)
    const file = join(f.endsWith('.woff2') ? FONTS : HERE, f)
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end() }
    return res.end(f === 'stage.js' ? `const KEY='${KEY}';` + fs.readFileSync(file) : fs.readFileSync(file))
  }
  if (req.url.endsWith('/flows')) return req.method === 'POST' ? setTimeout(() => json(flow), 250) : json([])
  if (req.url.endsWith('/threads')) return json(asked ? [ask] : [])
  if (req.url.endsWith('/ask')) { asked = true; return setTimeout(() => json(ask), 500) }
  if (req.method !== 'GET') { res.statusCode = 405; return res.end() }
  const r = await fetch(UP + req.url)
  res.statusCode = r.status
  res.setHeader('content-type', r.headers.get('content-type') ?? '')
  res.end(Buffer.from(await r.arrayBuffer()))
}).listen(PORT.stage, '127.0.0.1')

// 4. Headless Chrome, driven over its debugging socket.
children.push(spawn(CHROME, ['--headless=new', `--remote-debugging-port=${PORT.chrome}`, `--user-data-dir=${join(WORK, 'chrome')}`, '--no-first-run',
  '--hide-scrollbars', '--force-color-profile=srgb',
  // A mouse, not a touch screen, in every frame: headless Chrome on Linux reports no hover, and the media emulation
  // below doesn't reach the app's frame.
  '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4', '--window-size=1920,1080', 'about:blank'], { stdio: 'ignore' }))
let tab
for (let i = 0; i < 60 && !tab; i++) {
  await sleep(250)
  tab = await fetch(`http://127.0.0.1:${PORT.chrome}/json`).then((r) => r.json()).then((l) => l.find((x) => x.type === 'page')).catch(() => null)
}
if (!tab) throw new Error('Chrome did not start. Set CHROME to its path.')
const ws = new WebSocket(tab.webSocketDebuggerUrl)
await new Promise((r) => (ws.onopen = r))
const pending = new Map()
const errors = []
let id = 0
ws.onmessage = (m) => {
  const d = JSON.parse(m.data)
  if (d.id) { pending.get(d.id)(d); pending.delete(d.id) }
  else if (d.method === 'Runtime.exceptionThrown' || (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error'))
    errors.push(d.params.args?.map((a) => a.value).join(' ') ?? d.params.exceptionDetails.exception?.description)
}
const cdp = (method, params = {}) => new Promise((r) => { pending.set(++id, r); ws.send(JSON.stringify({ id, method, params })) })
const run = async (expression) => {
  const { result } = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression)
  return result.result.value
}
await cdp('Runtime.enable')
await cdp('Page.enable')
await cdp('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })
await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }, { name: 'hover', value: 'hover' }] })
await cdp('Page.navigate', { url: `http://127.0.0.1:${PORT.stage}/s/stage.html` })
await sleep(1200)
await run('init()')

// 5. One screenshot per frame. Stills step through at 20 fps, so the app still goes through every click.
const out = join(WORK, stills ? 'stills' : 'frames')
fs.rmSync(out, { recursive: true, force: true })
fs.mkdirSync(out)
const fps = stills ? 20 : FPS
const total = Math.round((await run('DUR')) * fps)
const gifRange = await run('GIF')
let saved = 0
for (let f = 0; f < total; f++) {
  const t = f / fps
  await run(`seek(${t})`)
  if (stills && !stills.some((s) => Math.abs(s - t) < 0.5 / fps)) { await sleep(20); continue }
  const shot = await cdp('Page.captureScreenshot', { format: 'png', optimizeForSpeed: true })
  fs.writeFileSync(join(out, String(saved++).padStart(5, '0') + '.png'), Buffer.from(shot.result.data, 'base64'))
  if (!stills && f % 300 === 0) console.log(`frame ${f} of ${total}`)
}
if (errors.length) {
  console.error('\nThe timeline broke, so nothing was written to docs/. "ACT <seconds>" is the failing step in stage.js:\n' + errors.join('\n'))
  process.exit(1)
}

// 6. Encode: with ffmpeg when FFMPEG is set, else with macOS's own frameworks.
const ff = (...a) => execFileSync(FFMPEG, ['-y', '-v', 'error', ...a], { stdio: 'inherit' })
if (FFMPEG && stills) {
  const n = fs.readdirSync(out).length
  ff('-i', join(out, '%05d.png'), '-vf', `scale=480:-1,tile=4x${Math.ceil(n / 4)}`, '-frames:v', '1', join(WORK, 'grid.png'))
  console.log('Wrote ' + join(WORK, 'grid.png'))
} else if (FFMPEG) {
  // Same settings as encode.swift: H.264 at about 2 Mbit/s; a GIF of every 6th frame, 800 px wide, only the app part.
  ff('-framerate', String(FPS), '-i', join(out, '%05d.png'), '-c:v', 'libx264', '-preset', 'slow', '-b:v', '2000k', '-maxrate', '2600k', '-bufsize', '4000k',
    '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-movflags', '+faststart', join(WORK, 'demo.mp4'))
  const [from, to] = gifRange
  ff('-start_number', String(Math.round(from * FPS)), '-framerate', String(FPS), '-i', join(out, '%05d.png'), '-frames:v', String(Math.round((to - from) * FPS)),
    '-vf', `select='not(mod(n\\,6))',setpts=N/(${FPS / 6}*TB),scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle`,
    '-r', String(FPS / 6), join(WORK, 'demo.gif'))
}
const tool = (name) => { execFileSync('swiftc', ['-O', join(HERE, name + '.swift'), '-o', join(WORK, name)], { stdio: ['ignore', 'ignore', 'inherit'] }); return join(WORK, name) }
if (FFMPEG) { /* done above */ } else if (stills) {
  execFileSync(tool('grid'), [out, join(WORK, 'grid.png')])
  console.log('Wrote ' + join(WORK, 'grid.png'))
} else {
  const enc = tool('encode')
  // mp4: fps, bitrate. gif: source fps, keep every nth frame, width, how much colour change to ignore, start and end second.
  execFileSync(enc, ['mp4', out, join(WORK, 'demo.mp4'), String(FPS), '2000000'], { stdio: 'inherit' })
  execFileSync(enc, ['gif', out, join(WORK, 'demo.gif'), String(FPS), '6', '800', '9', ...gifRange.map(String)], { stdio: 'inherit' })
}
if (!stills) {
  for (const f of ['demo.mp4', 'demo.gif']) {
    fs.copyFileSync(join(WORK, f), join(ROOT, 'docs', f))
    console.log(`Wrote docs/${f}: ${(fs.statSync(join(WORK, f)).size / 1e6).toFixed(1)} MB`)
  }
  if (!args.includes('--keep')) fs.rmSync(out, { recursive: true, force: true })
}
process.exit(0)
