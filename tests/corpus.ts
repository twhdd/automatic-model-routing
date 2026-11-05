// Labelled prompts for classifier evaluation. `expected` is the tier a careful
// engineer would pick. Grading: exact match; "over" (routed higher: costs more,
// quality safe); "under" (routed lower: a quality risk, the serious error).

import type { Tier } from '../src/config'

export interface LabelledPrompt {
  text: string
  expected: Tier
  group: 'user-short' | 'short-complex' | 'detailed-complex' | 'moderate' | 'simple' | 'tricky'
}

export const CORPUS: LabelledPrompt[] = [
  // The ten prompts from the test brief.
  { group: 'user-short', expected: 'complex', text: 'Fix race condition.' },
  { group: 'user-short', expected: 'complex', text: 'Redesign the authentication architecture.' },
  { group: 'user-short', expected: 'complex', text: 'Investigate the memory leak.' },
  { group: 'user-short', expected: 'complex', text: 'Fix transaction consistency.' },
  { group: 'user-short', expected: 'complex', text: 'Optimize database concurrency.' },
  { group: 'user-short', expected: 'complex', text: 'Review security boundaries.' },
  { group: 'user-short', expected: 'moderate', text: 'Refactor the ingestion pipeline.' },
  { group: 'user-short', expected: 'complex', text: 'Fix the distributed locking issue.' },
  { group: 'user-short', expected: 'moderate', text: 'Improve error handling.' },
  { group: 'user-short', expected: 'simple', text: 'Rename this variable.' },

  // Short complex tasks.
  { group: 'short-complex', expected: 'complex', text: 'Fix the deadlock.' },
  { group: 'short-complex', expected: 'complex', text: 'Debug the flaky test that only fails in CI.' },
  { group: 'short-complex', expected: 'complex', text: 'Make the cache thread-safe.' },
  { group: 'short-complex', expected: 'complex', text: 'Fix the auth bypass.' },
  { group: 'short-complex', expected: 'complex', text: 'Design the sharding strategy.' },
  { group: 'short-complex', expected: 'complex', text: 'Guarantee exactly-once delivery in the queue consumer.' },
  { group: 'short-complex', expected: 'complex', text: 'Fix the CSRF vulnerability.' },
  { group: 'short-complex', expected: 'complex', text: 'Fix cache invalidation across services.' },
  { group: 'short-complex', expected: 'complex', text: 'Add leader election to the scheduler.' },
  { group: 'short-complex', expected: 'complex', text: 'Make the payment webhook idempotent.' },

  // Detailed versions of complex tasks.
  { group: 'detailed-complex', expected: 'complex', text: 'Two workers sometimes process the same job. The claim query reads status then updates it in a separate statement, and under load both workers see "pending". Fix it so each job is claimed exactly once, without a global lock.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Our session tokens are signed with a static key that is committed in config. Move signing to a rotated key from the secrets manager, keep old tokens valid during rotation, and make sure the middleware rejects tokens with alg=none.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Memory grows by ~200MB per hour in the API pods until they are OOM-killed. Heap snapshots show retained closures from the event emitter in the websocket handler. Find the root cause and fix it.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Design the architecture for a multi-tenant event-driven billing system and name the single biggest trade-off.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Split the monolith user module into separate auth, profile and billing services, updating every caller in api/, web/ and jobs/ and keeping the public API stable.' },

  // Moderate tasks.
  { group: 'moderate', expected: 'moderate', text: 'Add pagination to the users endpoint.' },
  { group: 'moderate', expected: 'moderate', text: 'Write unit tests for the cart reducer.' },
  { group: 'moderate', expected: 'moderate', text: 'Fix the null pointer exception on the profile page.' },
  { group: 'moderate', expected: 'moderate', text: 'Add a dark mode toggle component.' },
  { group: 'moderate', expected: 'moderate', text: 'Hook up the Stripe webhook handler to update order status.' },
  { group: 'moderate', expected: 'moderate', text: 'Write a SQL query for monthly revenue per region.' },
  { group: 'moderate', expected: 'moderate', text: 'Add input validation to the signup form.' },
  { group: 'moderate', expected: 'moderate', text: 'Refactor the payment module into smaller functions.' },
  { group: 'moderate', expected: 'moderate', text: 'Implement retry with exponential backoff in the HTTP client.' },
  { group: 'moderate', expected: 'moderate', text: 'Add logging to the export job.' },
  { group: 'moderate', expected: 'moderate', text: 'The checkout button does nothing when clicked, fix it.' },
  { group: 'moderate', expected: 'moderate', text: 'Add an API endpoint that returns the current user profile.' },

  // Simple tasks.
  { group: 'simple', expected: 'simple', text: 'Fix the typo in the README.' },
  { group: 'simple', expected: 'simple', text: 'Change the button color to blue.' },
  { group: 'simple', expected: 'simple', text: 'Rename getUsr to getUser.' },
  { group: 'simple', expected: 'simple', text: 'Remove the unused import in app.ts.' },
  { group: 'simple', expected: 'simple', text: 'Update the docs.' },
  { group: 'simple', expected: 'simple', text: 'Bump the version to 1.2.3.' },
  { group: 'simple', expected: 'simple', text: 'Add a comment explaining this function.' },
  { group: 'simple', expected: 'simple', text: 'Format this file with prettier.' },
  { group: 'simple', expected: 'simple', text: "Change the page title text to 'Dashboard'." },
  { group: 'simple', expected: 'simple', text: 'Increase the padding on the card to 16px.' },

  // Keyword traps: risky words in cosmetic tasks, and plain words in hard tasks.
  { group: 'tricky', expected: 'simple', text: 'Fix the typo in the auth error message.' },
  { group: 'tricky', expected: 'simple', text: 'Update the comments in the concurrency module.' },
  { group: 'tricky', expected: 'moderate', text: 'Rename the password field to passphrase in the signup form.' },
  { group: 'tricky', expected: 'complex', text: 'Sometimes two users get the same order number.' },
  { group: 'tricky', expected: 'complex', text: 'Why do writes get lost when two replicas accept them at the same time?' },
]
