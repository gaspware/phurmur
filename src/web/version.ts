import { readFileSync } from 'node:fs'

export const readFile = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
export const version = (JSON.parse(readFile('package.json')) as { version: string }).version
