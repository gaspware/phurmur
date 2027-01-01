import { join, resolve } from 'node:path'

export type Config = {
  /** Scheme and host people use, such as https://forum.example.com */
  origin: string
  databaseUrl: string
  port: number
  trustProxy: boolean
  /** Installed extensions and the key for stored secrets. */
  dataDir: string
  /** Where backups go. Best on another disk than the data. */
  backupDir: string
  /** Lets a new version change the database without a backup first. */
  skipBackup: boolean
  /** Starts without extensions, for when one of them breaks the forum. */
  safeMode: boolean
}

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const base = env.BASE_URL
  if (!base) throw new Error('BASE_URL is not set. Example: https://forum.example.com')
  const url = URL.canParse(base) ? new URL(base) : null
  if (!url || !/^https?:$/.test(url.protocol) || url.pathname !== '/') {
    throw new Error(`BASE_URL must be a web address without a path, but is "${base}"`)
  }
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set')
  const port = Number(env.PORT || 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT is not a valid port')
  const dataDir = resolve(env.DATA_DIR || 'data')
  return {
    origin: url.origin,
    databaseUrl: env.DATABASE_URL,
    port,
    trustProxy: env.TRUST_PROXY === 'true',
    dataDir,
    backupDir: resolve(env.BACKUP_DIR || join(dataDir, 'backups')),
    skipBackup: env.SKIP_BACKUP === 'true',
    safeMode: env.SAFE_MODE === 'true',
  }
}
