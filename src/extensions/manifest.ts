import { API_VERSION } from './api.ts'

export const capabilities = {
  'content.write': 'Write topics and replies',
  pages: 'Add pages and buttons that do something',
  spaces: 'Make sections of its own, and decide who can see and lead them',
  database: 'Keep its own data, and use the forum’s database directly',
  jobs: 'Work in the background',
  http: 'Contact other services',
  mail: 'Send email to members',
  notifications: 'Send notifications inside the forum',
} as const
export type Capability = keyof typeof capabilities

export type SettingField = {
  key: string
  label: string
  type: 'text' | 'textarea' | 'number' | 'checkbox' | 'select' | 'secret' | 'sections'
  options?: string[]
  default?: string | number | boolean
  help?: string
}

export type Manifest = {
  id: string
  name: string
  version: string
  description: string
  api: number
  entry: string
  capabilities: Capability[]
  hosts: string[]
  settings: SettingField[]
  styles: string[]
  scripts: string[]
}

const file = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*$/

/** Reads phurmur.json. Throws with a message meant for whoever wrote or installs the extension. */
export function parseManifest(text: string): Manifest {
  const fail = (message: string): never => {
    throw new Error(`phurmur.json: ${message}`)
  }
  let raw: Record<string, unknown>
  try {
    raw = JSON.parse(text)
  } catch {
    return fail('is not valid JSON')
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('must be an object')
  const str = (key: string, pattern: RegExp, fallback?: string): string => {
    const value = raw[key] ?? fallback
    return typeof value === 'string' && pattern.test(value) ? value : fail(`"${key}" is missing or not valid`)
  }
  const list = (key: string, ok: (value: string) => boolean): string[] => {
    const value = raw[key] ?? []
    if (!Array.isArray(value)) return fail(`"${key}" must be a list`)
    for (const v of value) if (typeof v !== 'string' || !ok(v)) fail(`"${key}" can't contain ${JSON.stringify(v)}`)
    return value as string[]
  }

  const api = raw.api
  if (typeof api !== 'number' || !Number.isInteger(api) || api < 1) return fail('"api" must be a whole number')
  if (api > API_VERSION) return fail(`needs extension API ${api}, but this Phurmur has ${API_VERSION}. Upgrade Phurmur first`)

  const types = ['text', 'textarea', 'number', 'checkbox', 'select', 'secret', 'sections']
  const settings = (raw.settings ?? []) as SettingField[]
  if (!Array.isArray(settings)) return fail('"settings" must be a list')
  for (const s of settings) {
    if (!/^[a-z][A-Za-z0-9]{0,40}$/.test(s?.key) || typeof s.label !== 'string' || !types.includes(s.type)) {
      fail('each setting needs a key, a label and a known type')
    }
    if (s.type === 'select' && !(Array.isArray(s.options) && s.options.length && s.options.every((o) => typeof o === 'string'))) {
      fail(`setting "${s.key}" needs options`)
    }
  }

  const manifest: Manifest = {
    id: str('id', /^[a-z][a-z0-9-]{1,30}$/),
    name: str('name', /^.{1,60}$/),
    version: str('version', /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/),
    description: str('description', /^.{0,300}$/, ''),
    api,
    entry: str('entry', file, 'index.js'),
    capabilities: list('capabilities', (v) => v in capabilities) as Capability[],
    hosts: list('hosts', (v) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(v) && !/^[\d.]+$/.test(v)),
    settings,
    styles: list('styles', (v) => file.test(v) && v.endsWith('.css')),
    scripts: list('scripts', (v) => file.test(v) && v.endsWith('.js')),
  }
  if (manifest.hosts.length && !manifest.capabilities.includes('http')) return fail('"hosts" needs the "http" capability')
  return manifest
}
