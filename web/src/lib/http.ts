// The only place that knows how requests are made (FRONTEND.md §4).
// In a `--static` export there is no server: GETs are answered from responses baked into the page.
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message)
  }
}

interface StaticData { key: string; responses: Record<string, unknown> }
const baked = (window as { __PR_XRAY_STATIC__?: StaticData }).__PR_XRAY_STATIC__

/** Review key of a static export, or undefined when talking to a live server. */
export const staticKey = baked?.key

export const READ_ONLY_MESSAGE = 'This is a saved copy of the review. Ask, Flow and review marks need the live pr-xray server.'

function fromBaked<T>(method: string, path: string): T {
  if (method !== 'GET') throw new HttpError(405, READ_ONLY_MESSAGE)
  const url = new URL(path, 'http://x')
  url.searchParams.delete('generate') // labels can't be generated in a saved copy
  const k = url.pathname + (url.searchParams.size ? `?${url.searchParams}` : '')
  if (k in baked!.responses) return baked!.responses[k] as T
  if (url.pathname.endsWith('/hover')) return null as T
  throw new HttpError(404, 'Not included in this saved copy.')
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (baked) return fromBaked<T>(method, path)
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  const data = text ? JSON.parse(text) : null
  if (!res.ok) throw new HttpError(res.status, data?.error ?? text)
  return data as T
}

export const getJson = <T>(path: string) => request<T>('GET', path)
export const postJson = <T>(path: string, body: unknown = {}) => request<T>('POST', path, body)
export const patchJson = <T>(path: string, body: unknown) => request<T>('PATCH', path, body)

export function query(params: Record<string, string | number | boolean | undefined>): string {
  const q = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined) q.set(k, String(v))
  return q.toString()
}
