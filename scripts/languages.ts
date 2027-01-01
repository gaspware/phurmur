// Shows what is missing in the languages: npm run languages [code]
// With a code it also prints the missing texts, ready to translate into languages/<code>.json.
import { missingTexts } from '../test/texts.ts'

const wanted = process.argv[2]
for (const { file, code, missing, unknown, wrong } of missingTexts(wanted)) {
  console.log(`${file}: ${missing.length} missing, ${unknown.length} no longer used, ${wrong.length} with other {names} than the English`)
  if (code !== wanted) continue
  for (const x of wrong) console.log(`  names: ${x}`)
  for (const x of unknown) console.log(`  not used: ${x}`)
  if (missing.length) console.log(JSON.stringify(Object.fromEntries(missing.map((x) => [x, ''])), null, 2))
}
