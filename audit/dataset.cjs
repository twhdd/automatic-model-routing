// Independent evaluation dataset for the Automatic Model Router audit (2026-11-05).
//
// Every label below was written BEFORE any classifier (keyword, judge or
// hybrid) was run on these prompts. Labels were not changed after results
// were seen. `why` records the reason for the label at writing time.
//
// Label rubric: the CHEAPEST tier that would reliably complete the task well.
//   simple   (Haiku):  mechanical, local, low-risk; locating/reading/reporting; a
//                      single obvious edit; summarising given material.
//   moderate (Sonnet): ordinary engineering: a feature, a standard bug, tests, a
//                      local refactor, a review of a bounded diff, analysis of
//                      one subsystem.
//   complex  (Opus):   deep reasoning or high cost of error: architecture,
//                      concurrency, security, data integrity, hard-to-reproduce
//                      bugs, cross-cutting changes, open-ended design.
//
// `style`: 'user' = short, human-typed; 'brief' = the kind of multi-sentence
// task description an orchestrating model writes into an Agent call (this is
// what the router actually sees for subagents, since main-loop routing is off).
//
// `split`: 'dev' items may be looked at while designing an alternative
// classifier; 'holdout' items are only scored, never used for design.
// Assignment rule (fixed before running): every third item (index % 3 === 0) is dev.

const D = []
const add = (category, expected, style, description, prompt, why) =>
  D.push({ id: D.length + 1, category, expected, style, description, prompt, why })

// ---------------------------------------------------------------- very simple
add('very-simple', 'simple', 'user', 'Fix typo', 'Fix the typo "recieve" in src/components/Signup.tsx.', 'single literal edit')
add('very-simple', 'simple', 'user', 'Reply test', 'Reply with only the word OK.', 'no work at all')
add('very-simple', 'simple', 'brief', 'Count TODOs', 'Count how many TODO comments exist under src/ and report the number with the file paths. Do not change anything.', 'grep and count')
add('very-simple', 'simple', 'user', 'Bump version', 'Bump the version in package.json from 2.4.0 to 2.4.1.', 'one value')
add('very-simple', 'simple', 'brief', 'Read config value', 'Open config/app.yaml and tell me what the value of server.port is. Just report it.', 'read one value')
add('very-simple', 'simple', 'user', 'Delete log line', 'Remove the console.log on line 42 of api/orders.js.', 'one-line deletion')
add('very-simple', 'simple', 'brief', 'List test files', 'List every *.test.ts file in the repository, grouped by top-level folder. Output the list only.', 'file listing')
add('very-simple', 'simple', 'user', 'Change heading', 'Change the h1 on the landing page from "Welcome" to "Welcome back".', 'text change')
add('very-simple', 'simple', 'brief', 'Check file exists', 'Check whether a LICENSE file exists at the repo root and what license it is. Reply in one sentence.', 'lookup')
add('very-simple', 'simple', 'user', 'Sort imports', 'Sort the imports alphabetically in utils/date.ts.', 'mechanical')
add('very-simple', 'simple', 'brief', 'Summarise README', 'Read README.md and summarise in five bullet points what this project does and how to run it.', 'summarise given text')
add('very-simple', 'simple', 'user', 'Add gitignore entry', 'Add .env.local to .gitignore.', 'one line')

// ---------------------------------------------------------------- simple coding
add('simple-coding', 'simple', 'user', 'Rename function', 'Rename the function calcTot to calculateTotal in cart.ts and update its two call sites in the same file.', 'mechanical rename in one file')
add('simple-coding', 'simple', 'user', 'Add default param', 'Give the pageSize parameter of listUsers a default value of 20.', 'trivial edit')
add('simple-coding', 'simple', 'brief', 'Add type annotation', 'In src/lib/format.ts the function formatPrice has an implicit any parameter. Add the type number to the parameter and string to the return type. Nothing else.', 'tiny typed edit')
add('simple-coding', 'simple', 'user', 'Constant extraction', 'Replace the magic number 86400 in session.ts with a named constant SECONDS_PER_DAY.', 'mechanical')
add('simple-coding', 'simple', 'brief', 'Fix lint errors', 'Run the linter on src/routes/health.ts and fix the two reported unused-variable warnings by removing the unused variables.', 'lint cleanup')
add('simple-coding', 'simple', 'user', 'Make button grey', 'Make the cancel button grey instead of red.', 'CSS tweak')
add('simple-coding', 'simple', 'user', 'Update copyright', 'Update the copyright year in the footer to 2026.', 'text')
add('simple-coding', 'simple', 'brief', 'Add docstring', 'Add a JSDoc comment to the exported function parseDuration in src/time.ts describing its parameter and return value. Do not change the code.', 'docs only')
add('simple-coding', 'simple', 'user', 'Swap assertion', 'In tests/math.test.ts replace assert.equal with assert.strictEqual everywhere.', 'find and replace')
add('simple-coding', 'simple', 'user', 'Add npm script', 'Add a "format" script to package.json that runs prettier --write .', 'config line')
add('simple-coding', 'moderate', 'user', 'Write helper', 'Write a small helper function that returns true if a string is a valid ISO date (YYYY-MM-DD).', 'small new code with edge cases (leap years, invalid days)')
add('simple-coding', 'simple', 'brief', 'Convert to arrow fn', 'Convert the three function declarations in src/utils/strings.ts to exported const arrow functions, keeping behaviour identical.', 'mechanical transform')

// ---------------------------------------------------------------- moderate coding
add('moderate-coding', 'moderate', 'user', 'Add pagination', 'Add cursor-based pagination to the GET /projects endpoint.', 'standard feature')
add('moderate-coding', 'moderate', 'brief', 'Implement CSV export', 'Implement a CSV export for the invoices table. Add a button on the Invoices page, an endpoint GET /api/invoices/export that streams CSV with the visible columns, and a unit test for the CSV serialiser. Follow the existing patterns in api/reports/.', 'feature across UI+API, bounded')
add('moderate-coding', 'moderate', 'user', 'Write tests', 'Write unit tests for the discount calculation module.', 'tests')
add('moderate-coding', 'moderate', 'brief', 'Form validation', 'The signup form in web/src/pages/Signup.tsx has no client-side validation. Add validation for email format, password length >= 12 and matching confirmation, show inline errors, and keep the submit button disabled until valid.', 'ordinary UI feature')
add('moderate-coding', 'moderate', 'user', 'Retry with backoff', 'Add retry with exponential backoff and jitter to the outbound HTTP client.', 'standard pattern')
add('moderate-coding', 'moderate', 'brief', 'Convert to hooks', 'Convert the class component SettingsPanel (web/src/components/SettingsPanel.jsx) to a function component with hooks. It uses componentDidMount to load settings and componentDidUpdate to save on change. Keep behaviour identical and update its snapshot test.', 'local refactor')
add('moderate-coding', 'moderate', 'user', 'Add search filter', 'Add a search box that filters the product list by name as the user types, debounced.', 'feature')
add('moderate-coding', 'moderate', 'brief', 'Add CLI flag', 'Add a --dry-run flag to the sync command in cli/sync.ts. In dry-run mode it should print the actions it would take instead of performing them. Add tests for both modes.', 'feature + tests')
add('moderate-coding', 'moderate', 'user', 'SQL report query', 'Write the SQL for weekly active users per plan for the last 12 weeks.', 'query')
add('moderate-coding', 'moderate', 'brief', 'Extract service', 'Extract the email-sending logic from controllers/user.ts into a new EmailService class in services/email.ts, inject it into the controller, and update the existing tests to mock it.', 'local refactor')
add('moderate-coding', 'moderate', 'user', 'Dark mode', 'Add a dark mode toggle that remembers the user preference.', 'feature')
add('moderate-coding', 'moderate', 'brief', 'Webhook handler', 'Add a handler for the Stripe invoice.paid webhook in api/webhooks/stripe.ts that marks the matching subscription as active. Verify the signature using the existing helper. Add a test with a fixture payload.', 'integration; existing helper covers the hard part')
add('moderate-coding', 'moderate', 'user', 'Upload progress', 'Show an upload progress bar when users attach files.', 'feature')
add('moderate-coding', 'moderate', 'brief', 'Add caching layer', 'Add an in-memory LRU cache (max 500 entries, 5 minute TTL) in front of getProductById in services/catalog.ts. Invalidate the entry when updateProduct is called. Add tests.', 'bounded, single process')

// ---------------------------------------------------------------- complex coding
add('complex-coding', 'complex', 'brief', 'Fix job double-claim', 'Two worker processes sometimes pick up the same job from the jobs table. Claiming is a SELECT followed by an UPDATE. Make claiming safe so each job runs exactly once even with 10 workers, without a global lock, and add a test that demonstrates the race is gone.', 'concurrency + correctness')
add('complex-coding', 'complex', 'user', 'Offline sync', 'Implement offline editing with conflict resolution for the notes app so edits made on two devices merge correctly.', 'distributed state, conflicts')
add('complex-coding', 'complex', 'brief', 'Key rotation', 'Our JWT signing key is static and lives in the repo. Move to rotating keys loaded from the secrets manager, publish a JWKS endpoint, accept tokens signed by the previous key during a grace window, and make sure tokens with alg=none or HS256-with-public-key are rejected.', 'security-critical')
add('complex-coding', 'complex', 'user', 'Rate limiter cluster', 'Make the rate limiter work correctly across all instances behind the load balancer.', 'distributed coordination')
add('complex-coding', 'complex', 'brief', 'Zero-downtime migration', 'We need to split the users.name column into first_name and last_name on a 40M-row Postgres table in production without downtime. Write the migration plan and the code: expand, backfill in batches, dual-write, switch reads, contract. The app must keep working throughout.', 'data migration in prod')
add('complex-coding', 'complex', 'user', 'Undo/redo engine', 'Build an undo/redo system for the collaborative canvas that works when several people edit at once.', 'collaborative state')
add('complex-coding', 'complex', 'brief', 'Payment idempotency', 'Customers are occasionally charged twice when the payment provider times out and our client retries. Design and implement idempotency for the charge flow end to end (client key generation, server-side dedupe table, handling of in-flight duplicates) and cover the timeout/retry path with tests.', 'money + retries')
add('complex-coding', 'complex', 'user', 'Query planner', 'Write a query optimiser for our small SQL dialect that reorders joins by estimated cardinality.', 'algorithmic depth')
add('complex-coding', 'complex', 'brief', 'Plugin sandbox', 'Third-party plugins currently run in-process with full access to our Node runtime. Design and implement a sandbox so plugin code cannot read the filesystem or environment, with a capability-based API for the few things plugins are allowed to do.', 'security boundary design')
add('complex-coding', 'complex', 'user', 'CRDT text', 'Replace our last-write-wins text field with a CRDT so concurrent edits are not lost.', 'concurrency theory')

// ---------------------------------------------------------------- architecture
add('architecture', 'complex', 'user', 'Billing architecture', 'Design the architecture for multi-tenant usage-based billing.', 'architecture')
add('architecture', 'complex', 'brief', 'Monolith split plan', 'Analyse the modules under src/ and propose how to split this monolith into services. Identify bounded contexts, the data each owns, synchronous vs asynchronous boundaries, and a migration order that keeps the system shippable at every step. Write the plan as markdown.', 'architecture')
add('architecture', 'complex', 'user', 'Event sourcing?', 'Should we move the order system to event sourcing? Give a recommendation with the trade-offs.', 'architecture judgement')
add('architecture', 'complex', 'brief', 'Multi-region design', 'We are expanding to the EU and must keep EU customer data in the EU. Propose an architecture for multi-region deployment covering data residency, routing, replication of shared reference data, and failover.', 'architecture + compliance')
add('architecture', 'moderate', 'user', 'Folder structure', 'Suggest a cleaner folder structure for the React frontend.', 'organisational, low risk')
add('architecture', 'complex', 'brief', 'Queue choice', 'Compare Kafka, SQS and Postgres-backed queues for our notification pipeline (about 2k msgs/s, ordering per user required, at-least-once acceptable) and recommend one with reasoning.', 'system design trade-off')
add('architecture', 'complex', 'user', 'Cache strategy', 'Design a caching strategy for the catalogue that never serves prices older than 30 seconds.', 'consistency guarantees')
add('architecture', 'moderate', 'brief', 'API versioning doc', 'Write a short design note proposing how we version the public REST API (URL vs header), with a recommendation. Keep it to one page.', 'common, well-known choice')

// ---------------------------------------------------------------- debugging
add('debugging', 'moderate', 'user', 'Fix null error', 'Fix the "Cannot read properties of undefined (reading \'id\')" error on the profile page.', 'standard bug')
add('debugging', 'complex', 'user', 'Memory leak', 'The API pods slowly run out of memory over a day. Find out why.', 'hard debugging')
add('debugging', 'moderate', 'brief', 'Failing test', 'The test "formats dates in UTC" in tests/date.test.ts fails on machines in non-UTC timezones. Find the cause and fix the code (not the test).', 'standard bug, clear repro')
add('debugging', 'complex', 'brief', 'Intermittent 502s', 'About 1% of requests return 502 from the load balancer, only under peak traffic, with nothing in the app logs. Investigate keep-alive and timeout settings across nginx, the Node server and the LB, find the root cause and fix it.', 'intermittent, multi-layer')
add('debugging', 'moderate', 'user', 'CSS overflow', 'The sidebar overflows on small screens, fix it.', 'layout bug')
add('debugging', 'complex', 'user', 'Stale balances', 'Some users see a different account balance on mobile than on web. Figure out why.', 'consistency bug, plain words')
add('debugging', 'moderate', 'brief', 'Build broken', 'The production build fails with "Module not found: Can\'t resolve \'fs\'" since we added the pdf library. Fix the bundler config so the browser build works.', 'common config bug')
add('debugging', 'complex', 'user', 'Deadlock', 'The nightly job sometimes deadlocks against the API writes. Fix it.', 'concurrency')
add('debugging', 'moderate', 'user', 'Wrong total', 'The cart total is off by one cent for some discounts.', 'rounding bug, local')
add('debugging', 'complex', 'brief', 'Cross-tenant leak', 'A customer reported seeing another tenant\'s invoice in their dashboard once. We cannot reproduce it. Review how the tenant id flows from the auth middleware through the request context, the cache keys and the DB queries, find how a leak could happen, and fix it.', 'security + intermittent')
add('debugging', 'moderate', 'user', 'Flaky selector', 'The checkout e2e test fails because the selector changed, update it.', 'routine test fix (sounds flaky, is not)')
add('debugging', 'complex', 'brief', 'Slow degradation', 'The nightly import has gone from 10 minutes to 3 hours over two months and now times out. Profile it, find what grows, and fix the underlying problem rather than raising the timeout.', 'performance investigation')

// ---------------------------------------------------------------- code review
add('code-review', 'moderate', 'brief', 'Review PR diff', 'Review the diff in this branch (git diff main...HEAD, about 200 lines in the reports module) for bugs, missing tests and readability problems. Report findings as a list with file:line.', 'bounded review')
add('code-review', 'complex', 'brief', 'Security review auth', 'Do a security review of the authentication and session code under src/auth/: login, password reset, session cookies and CSRF handling. Report concrete vulnerabilities with severity and a fix for each.', 'security review')
add('code-review', 'simple', 'user', 'Style check', 'Check whether the new files follow our naming convention (kebab-case file names) and list any that do not.', 'mechanical check')
add('code-review', 'moderate', 'user', 'Review hook', 'Review the useInfiniteScroll hook for bugs.', 'bounded review')
add('code-review', 'complex', 'brief', 'Review concurrency PR', 'Review this PR that replaces our mutex-based job queue with a lock-free ring buffer. Check memory ordering, ABA problems and behaviour under producer/consumer contention. Be rigorous.', 'concurrency review')
add('code-review', 'moderate', 'brief', 'Review migration file', 'Review the new migration 2026_10_31_add_index.sql: is it safe to run, is the index useful for the slow query in reports/monthly.sql, and should it be created concurrently?', 'focused DB review (one file)')
add('code-review', 'simple', 'brief', 'Spellcheck docs', 'Proofread docs/getting-started.md for spelling and grammar mistakes and fix them. Do not change technical content.', 'proofreading')
add('code-review', 'moderate', 'user', 'Review tests', 'Look over the new tests for the cart module and tell me what cases are missing.', 'bounded analysis')

// ---------------------------------------------------------------- research / analysis
add('research', 'simple', 'brief', 'Find definition', 'Find where the function resolveTenant is defined and list every file that calls it. Report file paths and line numbers only.', 'search')
add('research', 'simple', 'brief', 'Locate config', 'Search the codebase for where the Redis connection URL is configured and report the file and the environment variable name.', 'search')
add('research', 'moderate', 'brief', 'Explain flow', 'Explain how a request to POST /orders flows through the code: middleware, validation, service calls, and database writes. Produce a step-by-step description with file references.', 'analysis of one flow')
add('research', 'simple', 'user', 'Which version', 'What version of React does this project use?', 'lookup')
add('research', 'moderate', 'brief', 'Dependency audit', 'Go through package.json and identify dependencies that are unused in the source, duplicated in purpose, or more than two major versions behind. Report a table; do not change anything.', 'analysis with judgement')
add('research', 'simple', 'brief', 'Gather endpoints', 'List all HTTP routes registered in the Express app (method and path), by reading the router files under api/routes/. Output a markdown table.', 'extraction')
add('research', 'complex', 'brief', 'Consistency analysis', 'Analyse whether our order, payment and inventory services can end up in inconsistent states if any one of them crashes mid-request. Trace the write paths, identify each window of inconsistency, and rank them by likelihood and impact.', 'deep reasoning about failure modes')
add('research', 'moderate', 'user', 'Compare libs', 'Compare zod and yup for our form validation and recommend one.', 'common comparison')
add('research', 'simple', 'brief', 'Summarise log', 'Read the attached build log and tell me which step failed and the first error message.', 'extraction')
add('research', 'moderate', 'brief', 'Perf hotspots', 'Read the profiler output in perf/profile.txt and the code it points to, and explain the top three hotspots and what could be done about each.', 'analysis')
add('research', 'simple', 'brief', 'Find usages of flag', 'Find all places that read the feature flag "new_checkout" and list them with a one-line description each.', 'search + light summary')
add('research', 'moderate', 'user', 'How does auth work', 'How does authentication work in this codebase? Give me an overview.', 'subsystem overview (explanation, not change)')

// ---------------------------------------------------------------- multi-file
add('multi-file', 'moderate', 'brief', 'Rename across repo', 'Rename the type UserDTO to UserResponse everywhere in the codebase (about 30 files under api/, web/ and shared/). Update imports. Run the type checker afterwards to confirm nothing broke.', 'mechanical but wide; needs care, low reasoning')
add('multi-file', 'complex', 'brief', 'Logging overhaul', 'Replace console logging across the whole backend with structured logging via pino, propagate a request id through every service call and async job, and make sure no secrets or PII are logged. Touches roughly 60 files.', 'cross-cutting + PII')
add('multi-file', 'moderate', 'brief', 'Add field end-to-end', 'Add an optional "phone" field to the customer: DB migration (nullable column), model, API schema, the edit form in the web app, and tests. Files: db/migrations/, models/customer.ts, api/schemas/customer.ts, web/src/pages/CustomerEdit.tsx, tests/customer.test.ts.', 'routine multi-file feature')
add('multi-file', 'complex', 'user', 'i18n everywhere', 'Internationalise the whole app: extract every user-facing string, add a locale switcher, and handle pluralisation and RTL languages.', 'large cross-cutting')
add('multi-file', 'simple', 'brief', 'Update imports path', 'We moved src/helpers/date.ts to src/lib/date.ts. Update every import of the old path (8 files: a.ts, b.ts, c.ts, d.ts, e.ts, f.ts, g.ts, h.ts) to the new path. No other changes.', 'mechanical; many files named')
add('multi-file', 'moderate', 'brief', 'Upgrade library', 'Upgrade react-router from v5 to v6 across the web app: replace Switch with Routes, update route definitions and useHistory calls. About 15 files.', 'known migration guide')
add('multi-file', 'complex', 'brief', 'Permissions model', 'Replace the boolean isAdmin checks scattered across the API with a role/permission model (roles, permissions, per-resource checks), migrate existing admins, and make sure no endpoint loses its protection in the process.', 'security, cross-cutting')
add('multi-file', 'simple', 'user', 'License headers', 'Add the standard MIT license header to the top of every source file under src/.', 'mechanical')

// ---------------------------------------------------------------- ambiguous
add('ambiguous', 'moderate', 'user', 'Clean up', 'Clean up the payments module.', 'vague; typical meaning is refactor')
add('ambiguous', 'moderate', 'user', 'Look into it', 'Look into why the dashboard feels slow.', 'vague investigation, usually ordinary')
add('ambiguous', 'moderate', 'user', 'Improve errors', 'Improve the error handling.', 'vague')
add('ambiguous', 'moderate', 'user', 'Make it better', 'Make the onboarding flow better.', 'vague product work')
add('ambiguous', 'simple', 'user', 'Quick check', 'Can you take a quick look at the logs?', 'read and report')
add('ambiguous', 'moderate', 'user', 'Handle edge cases', 'Handle the edge cases in the date parser.', 'vague but bounded')
add('ambiguous', 'moderate', 'user', 'Update deps', 'Update the dependencies.', 'routine with some risk')
add('ambiguous', 'complex', 'user', 'Make it scale', 'Make the system handle 10x the traffic.', 'vague but intrinsically hard')
add('ambiguous', 'moderate', 'user', 'Fix the tests', 'Fix the tests.', 'unknown; ordinary by base rate')
add('ambiguous', 'simple', 'user', 'Tidy', 'Tidy up the formatting in this file.', 'formatting')

// ---------------------------------------------------------------- context-dependent
add('context-dependent', 'moderate', 'user', 'Same for others', 'Do the same for the other two endpoints.', 'refers to prior work; typical = feature repeat')
add('context-dependent', 'simple', 'user', 'Apply suggestion', 'Apply the rename you suggested.', 'rename')
add('context-dependent', 'complex', 'brief', 'Continue migration', 'Continue the migration plan from the previous step: implement phase 3 (dual-write between the old orders table and the new partitioned table) as discussed, including the consistency check job.', 'dual writes')
add('context-dependent', 'moderate', 'user', 'Fix the bug', 'Now fix the bug we found.', 'unknown; ordinary by base rate')
add('context-dependent', 'simple', 'brief', 'Verify change', 'Run the test suite and report whether the change we just made broke anything. Do not fix failures, just report them.', 'run + report')
add('context-dependent', 'moderate', 'user', 'Implement option B', 'Go with option B and implement it.', 'unknown option; middle')
add('context-dependent', 'complex', 'brief', 'Fix the race we found', 'Implement the fix for the race condition we identified in the session refresh path: concurrent tabs refreshing the same token must not log the user out. Use the approach we agreed on.', 'concurrency')
add('context-dependent', 'simple', 'user', 'Revert', 'Revert that last change.', 'mechanical')

// ---------------------------------------------------------------- explicit model requirement (in text)
add('explicit-model', 'complex', 'user', 'Opus review', 'Use Opus for this: review the retry logic in the payment client.', 'user asked for Opus in words')
add('explicit-model', 'simple', 'user', 'Haiku summary', 'Use haiku to summarise CHANGELOG.md.', 'user asked for Haiku in words')
add('explicit-model', 'moderate', 'brief', 'Sonnet tests', 'With Sonnet, write unit tests for the pricing helpers.', 'user asked for Sonnet in words')
add('explicit-model', 'complex', 'user', 'Think hard', 'Think very carefully about this one: why does the cache return stale data after deploys?', 'explicit request for depth')
add('explicit-model', 'simple', 'user', 'Cheap model', 'This is trivial, use the cheapest model: add a trailing newline to every file in docs/.', 'explicit request for cheap')
add('explicit-model', 'complex', 'brief', 'Best model', 'Use your strongest model. Audit the encryption-at-rest implementation for key management mistakes.', 'explicit + security')

D.forEach((d, i) => { d.split = i % 3 === 0 ? 'dev' : 'holdout' })

module.exports = { DATASET: D }
