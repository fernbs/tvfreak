import { setupNavigation } from './lib/navigation'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { Toaster } from 'sonner'
import './index.css'
import App from './App.tsx'
import { getAccentColor, applyAccentColor } from './lib/settings'

applyAccentColor(getAccentColor(), false)
setupNavigation()

// Safari's desktop user agent can hide the device name. A phone-sized
// touch screen still needs the compact menu when requesting a desktop site.
const phone = /iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.maxTouchPoints > 1 && Math.min(screen.width, screen.height) < 540)
document.documentElement.toggleAttribute('data-phone', phone && !document.documentElement.hasAttribute('data-tv'))

// Only shrink for the keyboard. Normal viewport changes belong to CSS dvh.
function fitKeyboard() {
  const view = window.visualViewport
  const editing = document.activeElement?.matches('input,textarea,[contenteditable=true]')
  const root = document.documentElement
  if (editing && view && view.scale === 1 && view.height < window.innerHeight - 100) {
    root.style.setProperty('--keyboard-height', view.height + 'px')
  } else {
    root.style.removeProperty('--keyboard-height')
  }
}
window.visualViewport?.addEventListener('resize', fitKeyboard)
document.addEventListener('focusin', fitKeyboard)
document.addEventListener('focusout', fitKeyboard)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    // updateViaCache: 'none' bypasses the browser's HTTP cache when checking
    // for a new SW script, so GitHub Pages' max-age doesn't block updates.
    // reg.update() forces an immediate SW update check on every page load,
    // bypassing the browser's once-per-day throttle (critical on iOS PWA).
    navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then(reg => { reg.update().catch(() => {}) })
      .catch(() => {})
  })

  // When a new SW activates and claims control, reload so the new JS bundle loads.
  // The guard prevents double-reloads if the event fires more than once.
  const hadController = Boolean(navigator.serviceWorker.controller)
  let reloading = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || !hadController) return
    reloading = true
    window.location.reload()
  })
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <Toaster
      position="top-center"
      toastOptions={{
        style: {
          background: '#1C1C1E',
          border: '1px solid rgba(255,255,255,0.1)',
          color: '#F5F5F7',
          boxShadow: '0 8px 32px rgba(0,0,0,0.7)',
        },
      }}
    />
  </StrictMode>,
)
