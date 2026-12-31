import postgres from 'postgres'

export type Sql = postgres.Sql
/** A connection or a transaction. */
export type Db = postgres.ISql

export const connect = (url: string, options: postgres.Options<{}> = {}): Sql =>
  postgres(url, { max: 10, onnotice: () => {}, ...options })
