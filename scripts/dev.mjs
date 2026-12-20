// Dev loop: rebuilds on demand is overkill here; run the CLI from source with Node's TS support (Node ≥ 23)
// and Vite with hot reload for the UI. Usage: npm run dev -- <target> (inside a repo, or with --repo).
import { spawn } from 'node:child_process'

const args = process.argv.slice(2)
const procs = [
  spawn('node', ['src/cli/main.ts', '--no-open', '--port', '4317', ...args], {
    stdio: 'inherit', env: { ...process.env, PR_XRAY_WEB: '../../skills/pr-xray/app/web' },
  }),
  spawn('npx', ['vite', 'web', '--port', '5173'], { stdio: 'inherit' }),
]
const stop = () => procs.forEach((p) => p.kill())
process.on('SIGINT', stop)
process.on('SIGTERM', stop)
procs.forEach((p) => p.on('exit', stop))
