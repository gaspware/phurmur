import { t } from '../core/i18n.ts'

export const colourNames = ['background', 'panel', 'text', 'quiet', 'line', 'link'] as const
export type Colours = Record<(typeof colourNames)[number], string>
export type Look = {
  mode: 'auto' | 'light' | 'dark'
  accent: string
  header: 'accent' | 'panel'
  text: string
  heading: string
  size: 'small' | 'normal' | 'large'
  corners: 'none' | 'small' | 'medium' | 'large'
  spacing: 'compact' | 'normal' | 'roomy'
  width: 'narrow' | 'normal' | 'wide'
  /** How lists of sections and topics are shown. */
  sections: 'list' | 'cards' | 'compact' | 'grouped'
  topics: 'list' | 'cards' | 'compact'
  light: Colours
  dark: Colours
}

/** The same as in public/style.css, which is what the admin pages always use. */
export const plainLook: Look = {
  mode: 'auto', accent: '#0b6b6b', header: 'panel', text: 'system', heading: 'system',
  size: 'normal', corners: 'medium', spacing: 'normal', width: 'normal', sections: 'list', topics: 'list',
  light: { background: '#f5f6f6', panel: '#ffffff', text: '#1d2426', quiet: '#586367', line: '#dfe4e4', link: '#0a6464' },
  dark: { background: '#121617', panel: '#1b2122', text: '#e4e9e9', quiet: '#a0acae', line: '#303839', link: '#74cfc6' },
}

/** Fonts that computers already have, so nothing is downloaded. A theme can bring its own. */
export const fonts: Record<string, string> = {
  system: 'system-ui, sans-serif',
  humanist: 'Seravek, "Gill Sans Nova", Ubuntu, Calibri, "DejaVu Sans", source-sans-pro, sans-serif',
  geometric: 'Avenir, Montserrat, Corbel, "URW Gothic", source-sans-pro, sans-serif',
  rounded: 'ui-rounded, "Hiragino Maru Gothic ProN", Quicksand, Comfortaa, Manjari, "Arial Rounded MT Bold", Calibri, sans-serif',
  serif: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif',
  oldstyle: '"Iowan Old Style", "Palatino Linotype", "URW Palladio L", P052, serif',
  mono: 'ui-monospace, "Cascadia Code", "Source Code Pro", Menlo, Consolas, "DejaVu Sans Mono", monospace',
}
export type Font = { name: string; files: { file: string; weight: string; style: 'normal' | 'italic' }[] }
export const fontId = (font: Font) => `theme-${font.name.toLowerCase().replaceAll(' ', '-')}`

export const choices = {
  mode: ['auto', 'light', 'dark'], header: ['accent', 'panel'], size: ['small', 'normal', 'large'],
  corners: ['none', 'small', 'medium', 'large'], spacing: ['compact', 'normal', 'roomy'], width: ['narrow', 'normal', 'wide'],
  sections: ['list', 'cards', 'compact', 'grouped'], topics: ['list', 'cards', 'compact'],
} as const
const sizes = { small: '.9375rem', normal: '1rem', large: '1.125rem' }
const corners = { none: '0', small: '.2rem', medium: '.65rem', large: '1.1rem' }
const spaces = { compact: '.7', normal: '1', roomy: '1.35' }
const widths = { narrow: '54rem', normal: '72rem', wide: '84rem' }

export const isColour = (value: unknown): value is string => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null

/** Only the valid parts of a look. What is missing comes from the theme or the plain look. */
export function readLook(input: unknown): Partial<Look> {
  const raw = isObject(input) ? input : {}
  const colours = (v: unknown) => Object.fromEntries(colourNames.filter((n) => isObject(v) && isColour(v[n])).map((n) => [n, (v as Colours)[n].toLowerCase()]))
  return {
    ...Object.fromEntries(Object.entries(choices).filter(([k, values]) => (values as readonly unknown[]).includes(raw[k])).map(([k]) => [k, raw[k]])),
    ...(isColour(raw.accent) ? { accent: raw.accent.toLowerCase() } : {}),
    ...Object.fromEntries(['text', 'heading'].filter((k) => /^[a-z0-9-]{1,60}$/.test(raw[k])).map((k) => [k, raw[k]])),
    light: colours(raw.light) as Colours,
    dark: colours(raw.dark) as Colours,
  }
}
export const joinLooks = (...looks: Partial<Look>[]): Look => looks.reduce<Look>((a, b) => ({
  ...a, ...b, light: { ...a.light, ...b.light }, dark: { ...a.dark, ...b.dark },
}), plainLook)

function luminance(colour: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const v = parseInt(colour.slice(i, i + 2), 16) / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string): number {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y) as [number, number]
  return (high + 0.05) / (low + 0.05)
}
/** Black or white, whichever is easier to read on the given #rrggbb colour. */
export const textOn = (colour: string) => (contrast(colour, '#000000') >= contrast(colour, '#ffffff') ? '#000000' : '#ffffff')

/** Colour pairs that many people can't read, as sentences for the admin. */
export function hardToRead(look: Look): string[] {
  const names = { text: t('Text'), quiet: t('Quiet text'), link: t('Links') }
  const modes = [['light', t('light mode')], ['dark', t('dark mode')]] as const
  return modes.filter(([mode]) => look.mode === 'auto' || look.mode === mode).flatMap(([mode, label]) =>
    (Object.keys(names) as (keyof typeof names)[])
      .filter((n) => Math.min(contrast(look[mode][n], look[mode].background), contrast(look[mode][n], look[mode].panel)) < 4.5)
      .map((n) => t('{what} is hard to read in {mode}. Choose a stronger colour.', { what: names[n], mode: label })))
}

/** The style tokens, documented in docs/THEMES.md. */
export function lookCss(look: Look, own: Font[] = [], base = ''): string {
  const faces = own.flatMap((f) => f.files.map((x) =>
    `@font-face{font-family:"${f.name}";src:url("${base}${x.file}") format("woff2");font-weight:${x.weight};font-style:${x.style};font-display:swap}`))
  const stack = (id: string) => {
    const mine = own.find((f) => fontId(f) === id)
    return mine ? `"${mine.name}", ${fonts.system}` : (fonts[id] ?? fonts.system)
  }
  const onAccent = textOn(look.accent)
  const both = (n: keyof Colours) => `light-dark(${look.light[n]},${look.dark[n]})`
  const tokens = {
    accent: look.accent, 'on-accent': onAccent,
    header: look.header === 'accent' ? look.accent : 'var(--ph-panel)', 'on-header': look.header === 'accent' ? onAccent : 'var(--ph-text)',
    background: both('background'), panel: both('panel'), text: both('text'), quiet: both('quiet'), line: both('line'), link: both('link'),
    font: stack(look.text), 'font-heading': stack(look.heading), size: sizes[look.size],
    radius: corners[look.corners], space: spaces[look.spacing], width: widths[look.width],
  }
  return `${faces.join('\n')}
:root{color-scheme:${look.mode === 'auto' ? 'light dark' : look.mode};${Object.entries(tokens).map(([k, v]) => `--ph-${k}:${v}`).join(';')}}
`
}
