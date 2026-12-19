// Small view settings kept in this browser. Storage can be blocked (e.g. in a saved copy), so failures are ignored.
const name = (key: string) => `pr-xray:${key}`

export function loadFlag(key: string): boolean {
  try { return localStorage.getItem(name(key)) === '1' } catch { return false }
}

export function saveFlag(key: string, on: boolean) {
  try { localStorage.setItem(name(key), on ? '1' : '0') } catch { /* not kept */ }
}
