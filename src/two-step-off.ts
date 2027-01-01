import { loadConfig } from './config.ts'
import { connect } from './db/client.ts'
import { findAccount } from './members/queries.ts'
import { removeWay } from './members/two-step.ts'

// For an admin who lost their phone and the recovery codes: node dist/two-step-off.js <username>

const sql = connect(loadConfig(process.env).databaseUrl)
const account = process.argv[2] ? await findAccount(sql, { name: process.argv[2] }) : null
if (account) await removeWay(sql, account.id, 'all')
console.log(account ? `Two-step sign-in is off for ${account.username}. They can sign in with their password.` : 'Give the username of a member, such as: node dist/two-step-off.js ada')
await sql.end()
process.exitCode = account ? 0 : 1
