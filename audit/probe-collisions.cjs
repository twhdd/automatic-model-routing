// Targeted keyword-collision probes (not part of the benchmark score).
// Each probe isolates one regex in src/classifier.ts that can fire on an
// everyday word. `want` is the tier a careful engineer would pick.
// usage: node audit/probe-collisions.cjs <compiled-src-dir>
const path = require('path')
const { classify } = require(path.join(path.resolve(process.argv[2]), 'classifier.js'))

const PROBES = [
  ['concurrency: "parallel"', 'simple', 'Search the api/ and web/ folders in parallel and list files that import lodash.'],
  ['concurrency: "at the same time"', 'simple', 'Rename both variables at the same time: usr to user and cfg to config.'],
  ['concurrency: "atomic"', 'simple', 'Split the change into small atomic commits with clear messages.'],
  ['data-risk: "migrate" (tests)', 'moderate', 'Migrate the unit tests from jest to vitest.'],
  ['data-risk: "transactions" (UI)', 'moderate', 'Add a column showing the date to the transactions list page.'],
  ['data-risk: "rollback" (git)', 'simple', 'Write the git command to rollback the last local commit and explain it.'],
  ['architecture: "trade-offs"', 'moderate', 'Compare dayjs and date-fns and list the trade-offs.'],
  ['architecture: "scalable"', 'simple', 'Make the logo image scalable (use SVG instead of PNG).'],
  ['hard-debugging: "leak" (CSS)', 'moderate', 'The modal styles leak into the page header, scope them to the modal.'],
  ['hard-debugging: "root cause" (simple)', 'moderate', 'The build fails with a missing semicolon; find the root cause and fix it.'],
  ['security: "permissions" (chmod)', 'simple', 'Make scripts/deploy.sh executable (fix the file permissions).'],
  ['security: "password" (UI text)', 'simple', 'Change the placeholder of the password field to "Enter password".'],
  ['integration: "rest" (English)', 'simple', 'Rename the first variable and leave the rest of the file alone.'],
  ['database: "table" (HTML)', 'simple', 'Add a border to the HTML table on the pricing page.'],
  ['css-tweak: "background" (jobs)', 'moderate', 'Run the thumbnail generation in a background worker instead of the request.'],
  ['formatting: "format" (bug)', 'moderate', 'Fix the bug where ISO timestamps with a timezone offset fail to parse in the date format helper.'],
  ['rename: masks data risk', 'complex', 'Rename the email column in the production users table and migrate existing rows without downtime.'],
  ['typo: halves real risk', 'complex', 'Fix the typo in the isolation level that lets two transfers overdraw the same account.'],
  ['file-ref: "Next.js" counted as file', 'moderate', 'Upgrade Next.js, React.js and Vue.js examples in the docs site to the latest versions.'],
  ['many files, mechanical', 'simple', 'Update the import in a.ts, b.ts, c.ts, d.ts, e.ts and f.ts from ./old to ./new.'],
  ['long brief, simple task', 'simple', 'Find every place in the repository that reads the environment variable LOG_LEVEL. ' + 'For each one, report the file path, the line number, and the default value used if the variable is missing. '.repeat(12) + 'Do not modify any files.'],
]

let wrong = 0
for (const [name, want, text] of PROBES) {
  const c = classify(text)
  const ok = c.tier === want
  if (!ok) wrong++
  console.log(`${ok ? 'ok  ' : 'MISS'} want ${want.padEnd(8)} got ${c.tier.padEnd(8)} score ${String(c.score).padStart(5)}  ${name}\n      ${c.signals.join('; ')}`)
}
console.log(`\n${wrong}/${PROBES.length} probes misrouted`)
