// The CLI's settings: version, where the built UI is, and the server's defaults.
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

declare const __VERSION__: string
export const VERSION = typeof __VERSION__ === 'string' ? __VERSION__ : '0.0.0-dev'
/** The built UI: next to the bundled CLI, or PR_XRAY_WEB (relative to this file) when run from source. */
export const DIST = resolve(dirname(fileURLToPath(import.meta.url)), process.env.PR_XRAY_WEB ?? 'web')
export const DEFAULT_PORT = 4317
/** A background server stops after this long without a request from the page (PR_XRAY_IDLE_MINUTES, 0 = never). */
export const IDLE_MINUTES = Number(process.env.PR_XRAY_IDLE_MINUTES ?? 120)
export const CLEAN_DAYS = 30
export const HOST = '127.0.0.1'
