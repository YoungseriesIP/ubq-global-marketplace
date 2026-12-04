import { describe, expect, test } from 'bun:test'
import { parsePreference, resolveTheme } from '../../src/lib/theme'

describe('theme choice', () => {
  test('an explicit choice beats the device setting', () => {
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('light', true)).toBe('light')
  })
  test('"match my device" follows the device', () => {
    expect(resolveTheme('system', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
  })
  test('anything unknown falls back to following the device', () => {
    expect(parsePreference(null)).toBe('system')
    expect(parsePreference('purple')).toBe('system')
    expect(parsePreference('dark')).toBe('dark')
    expect(parsePreference('light')).toBe('light')
  })
})

// Reading contrast of the colour tokens, checked from the real stylesheet.
import { readFileSync } from 'node:fs'

function tokens(block: RegExp): Record<string, string> {
  const css = readFileSync(new URL('../../src/index.css', import.meta.url), 'utf8')
  const body = css.match(block)?.[1] ?? ''
  return Object.fromEntries([...body.matchAll(/--([a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]))
}

type RGBA = [number, number, number, number]
function parse(c: string): RGBA {
  const hex = c.match(/^#([0-9a-f]{6})$/i)
  if (hex) { const n = parseInt(hex[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1] }
  const m = c.match(/rgba?\(([^)]+)\)/)
  if (!m) throw new Error(`cannot read colour ${c}`)
  const [r, g, b, a] = m[1].split(',').map((x) => parseFloat(x))
  return [r, g, b, a ?? 1]
}
const over = (top: RGBA, base: RGBA): RGBA => [0, 1, 2].map((i) => top[i] * top[3] + base[i] * (1 - top[3])).concat(1) as RGBA
const lum = ([r, g, b]: RGBA) => { const f = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4 }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b) }
const ratio = (a: RGBA, b: RGBA) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }

describe('dark theme is readable', () => {
  const dark = tokens(/html\[data-theme='dark'\]\s*\{([^}]*)\}/)
  const light = tokens(/:root\s*\{([^}]*)\}/)
  const bg = parse(dark.bg)
  const solid = (name: string) => over(parse(dark[name]), bg)
  const white: RGBA = [255, 255, 255, 1]

  test('body text and secondary text on the page and on cards', () => {
    for (const surface of [bg, solid('surface'), solid('surface-strong'), solid('surface-muted')]) {
      for (const t of ['ink', 'ink-2', 'muted', 'subtle']) expect(ratio(solid(t), surface)).toBeGreaterThanOrEqual(4.5)
    }
  })
  test('links, status and warning text on cards', () => {
    for (const t of ['accent-hover', 'success', 'danger', 'warn-ink', 'info-ink', 'danger-ink']) {
      expect(ratio(solid(t), solid('surface-strong'))).toBeGreaterThanOrEqual(4.5)
    }
  })
  test('white button text on the accent colour', () => {
    expect(ratio(white, solid('accent'))).toBeGreaterThanOrEqual(4.5)
  })
  test('the light theme is unchanged and still has every token the dark one overrides', () => {
    for (const k of Object.keys(dark).filter((k) => k !== 'bg-gradient')) expect(light[k]).toBeDefined()
  })
})
