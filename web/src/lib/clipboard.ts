// The only place that touches the clipboard (FRONTEND.md §4).
// Embedded browsers (e.g. VS Code's Simple Browser) may block the async Clipboard API, so fall back to a
// selected textarea and execCommand. Returns false when neither works: the caller shows the text to copy by hand.
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.className = 'clipboard-fallback'
    document.body.append(area)
    area.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    } finally {
      area.remove()
    }
  }
}
