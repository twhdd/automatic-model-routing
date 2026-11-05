// Held-out prompts, written after the classifier was tuned on corpus.ts and
// never used for tuning. Their score is the honest estimate of accuracy.

import type { LabelledPrompt } from './corpus'

export const HOLDOUT: LabelledPrompt[] = [
  { group: 'short-complex', expected: 'complex', text: 'Fix the double charge when users click pay twice.' },
  { group: 'short-complex', expected: 'complex', text: 'Our counters drift between the two data centers.' },
  { group: 'short-complex', expected: 'complex', text: 'Harden the file upload against malicious archives.' },
  { group: 'short-complex', expected: 'complex', text: 'Plan the move from REST to an event bus.' },
  { group: 'short-complex', expected: 'complex', text: 'The service hangs after a few hours with no errors.' },
  { group: 'short-complex', expected: 'complex', text: 'Implement optimistic locking for document edits.' },
  { group: 'short-complex', expected: 'complex', text: 'Make token refresh safe when several tabs refresh at once.' },
  { group: 'short-complex', expected: 'complex', text: 'Rewrite the rate limiter to work across instances.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Requests sometimes return another tenant\'s data. It seems related to the per-request context we store in a module-level variable in the Node server. Find out how it leaks and fix it properly.' },
  { group: 'detailed-complex', expected: 'complex', text: 'Design how we roll out the new pricing engine: feature flags, dual writes to the old and new tables, a backfill, and a cut-over plan we can reverse.' },
  { group: 'moderate', expected: 'moderate', text: 'Add a CSV export button to the reports page.' },
  { group: 'moderate', expected: 'moderate', text: 'Write integration tests for the orders API.' },
  { group: 'moderate', expected: 'moderate', text: 'Show a loading spinner while the dashboard data loads.' },
  { group: 'moderate', expected: 'moderate', text: 'Fix the date picker showing the wrong month in Safari.' },
  { group: 'moderate', expected: 'moderate', text: 'Add sorting by price to the product list.' },
  { group: 'moderate', expected: 'moderate', text: 'Create a Redis-backed cache for the product catalogue endpoint.' },
  { group: 'moderate', expected: 'moderate', text: 'Convert the settings page from class components to hooks.' },
  { group: 'simple', expected: 'simple', text: 'Fix the spelling of "recieve" in the docs.' },
  { group: 'simple', expected: 'simple', text: 'Change the footer text to © 2026.' },
  { group: 'simple', expected: 'simple', text: 'Make the heading font size 24px.' },
  { group: 'simple', expected: 'simple', text: 'Rename the file utils.js to helpers.js.' },
  { group: 'simple', expected: 'simple', text: 'Delete the commented-out code in index.ts.' },
  { group: 'tricky', expected: 'simple', text: 'Fix the typo in the deadlock detection log message.' },
  { group: 'tricky', expected: 'moderate', text: 'Add a password strength meter to the signup form.' },
  { group: 'tricky', expected: 'complex', text: 'Users occasionally see each other\'s carts.' },
]
