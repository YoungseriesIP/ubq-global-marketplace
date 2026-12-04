import { useSyncExternalStore } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'
export type Theme = 'light' | 'dark'

export const THEME_KEY = 'ubq_theme'

/** Which theme to show: an explicit choice wins, otherwise follow the device. */
export function resolveTheme(pref: ThemePreference, systemDark: boolean): Theme {
  if (pref === 'dark') return 'dark'
  if (pref === 'light') return 'light'
  return systemDark ? 'dark' : 'light'
}

export function parsePreference(raw: string | null): ThemePreference {
  return raw === 'dark' || raw === 'light' || raw === 'system' ? raw : 'system'
}

// One shared store, so the top-bar toggle and the dashboard setting always agree.
const listeners = new Set<() => void>()
let preference: ThemePreference = 'system'
let systemDark = false
let started = false

function applyTheme() {
  const theme = resolveTheme(preference, systemDark)
  document.documentElement.setAttribute('data-theme', theme)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#0b1220' : '#ffffff')
}

function emit() {
  applyTheme()
  listeners.forEach((l) => l())
}

function start() {
  if (started || typeof window === 'undefined') return
  started = true
  try { preference = parsePreference(localStorage.getItem(THEME_KEY)) } catch { preference = 'system' }
  const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  systemDark = !!mq?.matches
  mq?.addEventListener('change', (e) => { systemDark = e.matches; emit() })
  window.addEventListener('storage', (e) => { if (e.key === THEME_KEY) { preference = parsePreference(e.newValue); emit() } })
  applyTheme()
}

function subscribe(cb: () => void) {
  start()
  listeners.add(cb)
  return () => { listeners.delete(cb) }
}

export function setThemePreference(p: ThemePreference) {
  start()
  preference = p
  try { localStorage.setItem(THEME_KEY, p) } catch { /* private mode: the choice lasts for this visit only */ }
  emit()
}

const getPreference = () => { start(); return preference }
const getSystemDark = () => { start(); return systemDark }

/** Reads and changes the colour theme. The choice is remembered on this device. */
export function useTheme() {
  const pref: ThemePreference = useSyncExternalStore<ThemePreference>(subscribe, getPreference, (): ThemePreference => 'system')
  const sysDark = useSyncExternalStore(subscribe, getSystemDark, () => false)
  const theme = resolveTheme(pref, sysDark)
  return {
    theme,
    preference: pref,
    setPreference: setThemePreference,
    toggle: () => setThemePreference(theme === 'dark' ? 'light' : 'dark'),
  }
}
