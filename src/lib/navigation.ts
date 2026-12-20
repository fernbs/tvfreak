const controls = 'button:not(:disabled),a[href],input,select,textarea,[tabindex="0"]'

function focusable(root: Element) {
  return [...root.querySelectorAll<HTMLElement>(controls)].filter(el =>
    el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
}

// Navigate the rendered layout, including horizontal shelves and open sheets.
export function setupNavigation() {
  const tv = /TVFREAK-TV|Android TV|SmartTV/i.test(navigator.userAgent) ||
    new URLSearchParams(location.search).get('tv') === '1'
  document.documentElement.toggleAttribute('data-tv', tv)
  let dialog: HTMLElement | null = null
  const previous = new Map<HTMLElement, HTMLElement>()
  const top = () => Array.from(document.querySelectorAll<HTMLElement>('[aria-modal="true"]')).at(-1) ?? null
  const activeTab = () => document.querySelector<HTMLElement>('nav [aria-current]')
  const observer = new MutationObserver(() => {
    const next = top()
    if (next === dialog) {
      if (tv && !next && document.activeElement === document.body) activeTab()?.focus()
      return
    }
    let restore: HTMLElement | undefined
    if (dialog && !dialog.isConnected) {
      restore = previous.get(dialog)
      previous.delete(dialog)
    }
    if (next && !previous.has(next)) {
      previous.set(next,restore ?? document.activeElement as HTMLElement)
      focusable(next)[0]?.focus({ preventScroll:true })
    } else if (restore?.isConnected && restore !== document.body) restore.focus({ preventScroll:true })
    else if (next) focusable(next)[0]?.focus()
    else if (tv) activeTab()?.focus()
    dialog = next
  })
  observer.observe(document.getElementById('root')!, {childList:true,subtree:true})

  document.addEventListener('keydown', e => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return
    const root = top()
    const active = document.activeElement as HTMLElement
    if (e.key === 'Escape' || e.key === 'BrowserBack') {
      const close = root?.querySelector<HTMLElement>('[data-dismiss],button[aria-label="Close"]')
      if (close) { e.preventDefault(); e.stopImmediatePropagation(); close.click() }
      return
    }
    if (e.key === 'Tab' && root) {
      const list = focusable(root)
      const idx = list.indexOf(active)
      if (idx === -1 || (e.shiftKey ? idx === 0 : idx === list.length - 1)) {
        e.preventDefault()
        list[e.shiftKey ? list.length - 1 : 0]?.focus()
      }
      return
    }
    if (!tv || !e.key.startsWith('Arrow') || active.matches('select,textarea') ||
      (active.matches('input') && ['ArrowLeft','ArrowRight'].includes(e.key))) return
    if (active.closest('.resume-carousel:has(.resume-controls)') && ['ArrowLeft','ArrowRight'].includes(e.key)) return
    e.preventDefault()
    const horizontal = ['ArrowLeft','ArrowRight'].includes(e.key)
    const sign = ['ArrowLeft','ArrowUp'].includes(e.key) ? -1 : 1
    const from = active.getBoundingClientRect()
    let best: HTMLElement | undefined
    let min = Infinity
    for (const target of focusable(root ?? document.body)) {
      if (target === active) continue
      const rect = target.getBoundingClientRect()
      const dx = rect.x + rect.width/2 - from.x - from.width/2
      const dy = rect.y + rect.height/2 - from.y - from.height/2
      const ahead = sign * (horizontal ? dx : dy)
      if (ahead < 4) continue
      const offset = Math.abs(horizontal ? dy : dx)
      const crossGap = Math.max(0,offset - (horizontal ? rect.height+from.height : rect.width+from.width)/2)
      if (horizontal && crossGap > 0) continue
      const score = ahead + offset * .4 + crossGap * 4
      if (score < min) { min = score; best = target }
    }
    if (best) {
      best.focus({preventScroll:true})
      best.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  },true)
}
