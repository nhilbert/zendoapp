import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * Text contrast of the colour tokens in index.css, both themes: 4.5:1 (WCAG 1.4.3, NF-6) for each text
 * colour on the surfaces it is used on. Tinted surfaces are mixed the way the page does it.
 */
type Rgb = [number, number, number]
const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8')
const [light, dark] = [...css.matchAll(/:root \{([\s\S]*?)\n\s*\}/g)].map((block) => new Map([...block[1].matchAll(/--([\w-]+):\s*(#[0-9a-f]{6})/g)].map((m) => [m[1], m[2]])))

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as Rgb
const linear = (c: Rgb) => c.map((x) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)) as Rgb
const luminance = (c: Rgb) => {
  const [r, g, b] = linear(c)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}
/** `top` at this opacity over `under`, as the browser composes `bg-x/60` and tints with transparent. */
const over = (top: Rgb, alpha: number, under: Rgb) => top.map((x, i) => x * alpha + under[i] * (1 - alpha)) as Rgb

/** color-mix(in oklab, a share, b), as `.pc-text` uses it. */
const mixOklab = (a: Rgb, share: number, b: Rgb): Rgb => {
  const lab = (c: Rgb) => {
    const [r, g, bl] = linear(c)
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl)
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
  }
  const [x, y] = [lab(a), lab(b)]
  const [L, A, B] = x.map((v, i) => v * share + y[i] * (1 - share))
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3
  const out = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s]
  return out.map((v) => Math.min(1, Math.max(0, v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))) as Rgb
}

for (const [name, tokens] of [['light', light], ['dark', dark]] as const) {
  describe(`${name} theme`, () => {
    const c = (token: string) => rgb(tokens.get(token)!)
    const surfaces: Record<string, Rgb> = {
      paper: c('paper'),
      surface: c('surface'),
      'surface-2': c('surface-2'),
      'accent-soft': c('accent-soft'),
      'accent-soft/30 on surface (today in Week)': over(c('accent-soft'), 0.3, c('surface')),
    }
    const projects = [...tokens.keys()].filter((k) => k.startsWith('c-'))
    for (const k of projects) for (const under of ['paper', 'surface']) surfaces[`${k} tint on ${under}`] = over(c(k), 0.13, c(under))
    const everywhere = Object.keys(surfaces)
    const used: Record<string, string[]> = {
      ink: everywhere,
      'ink-2': everywhere,
      'ink-3': everywhere,
      accent: ['paper', 'surface', 'surface-2', 'accent-soft', 'accent-soft/30 on surface (today in Week)'],
      amber: ['paper', 'surface', 'surface-2', 'amber-soft', 'accent-soft/30 on surface (today in Week)'],
      rose: ['paper', 'surface', 'surface-2', 'rose-soft', 'accent-soft/30 on surface (today in Week)'],
      'accent-ink': ['accent'],
    }
    it.each(Object.entries(used))('%s is readable on every surface it is used on', (token, on) => {
      const low = on.map((s) => [s, Math.round(contrast(c(token), surfaces[s] ?? c(s)) * 100) / 100] as const).filter(([, ratio]) => ratio < 4.5)
      expect(low).toEqual([])
    })

    it('a project colour as text is readable on the page', () => {
      const share = Number(/\.pc-text \{\s*color: color-mix\(in oklab, var\(--pc\) (\d+)%, var\(--ink\)\)/.exec(css)?.[1]) / 100
      const low = projects.map((k) => [k, Math.round(contrast(mixOklab(c(k), share, c('ink')), c('paper')) * 100) / 100] as const).filter(([, ratio]) => !(ratio >= 4.5))
      expect(low).toEqual([])
    })

    it('the three text greys stay apart', () => {
      const [ink, ink2, ink3] = ['ink', 'ink-2', 'ink-3'].map((k) => contrast(c(k), c('paper')))
      expect(ink / ink2).toBeGreaterThan(1.3)
      expect(ink2 / ink3).toBeGreaterThan(1.3)
    })
  })
}

it('text is not dimmed with opacity where it stays readable content', () => {
  expect(css).toMatch(/::placeholder \{\s*color: var\(--ink-3\);\s*opacity: 1;/)
  expect(css).toMatch(/\.quiet \{\s*--ink: var\(--ink-3\);\s*--ink-2: var\(--ink-3\);/)
})
