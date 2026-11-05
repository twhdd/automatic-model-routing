// Phase 2 held-out corpus (2026-11-04). Written and labelled BEFORE any run,
// and never used for tuning: no classifier change may be made to fit it.
// Labels are the author's judgement of the model a task needs.

import type { Tier } from '../src/config'

export interface HeldOutPrompt { text: string; expected: Tier; group: 'short-complex' | 'plain-complex' | 'ambiguous' | 'moderate' | 'simple' }

export const HOLDOUT2: HeldOutPrompt[] = [
  // short complex
  { text: 'Fix the double-charge bug.', expected: 'complex', group: 'short-complex' },
  { text: 'Why does the worker hang under load?', expected: 'complex', group: 'short-complex' },
  { text: 'Harden the session handling.', expected: 'complex', group: 'short-complex' },
  { text: 'Make checkout survive a payment provider outage.', expected: 'complex', group: 'short-complex' },
  { text: 'Redesign how we store tenant data.', expected: 'complex', group: 'short-complex' },
  // plain-language complex (no technical keywords)
  { text: 'Two people editing the same document lose each other\'s changes.', expected: 'complex', group: 'plain-complex' },
  { text: 'Orders sometimes ship twice when the warehouse retries.', expected: 'complex', group: 'plain-complex' },
  { text: 'After the last deploy some customers see stale prices for an hour.', expected: 'complex', group: 'plain-complex' },
  { text: 'A user changed their email and can now log in as someone else.', expected: 'complex', group: 'plain-complex' },
  { text: 'Nightly import gets slower every week until it times out.', expected: 'complex', group: 'plain-complex' },
  { text: 'Figure out why the mobile app and the web app disagree on account balances.', expected: 'complex', group: 'plain-complex' },
  // ambiguous
  { text: 'Clean up the auth module.', expected: 'moderate', group: 'ambiguous' },
  { text: 'Look into the slow dashboard.', expected: 'moderate', group: 'ambiguous' },
  { text: 'Update the dependencies.', expected: 'moderate', group: 'ambiguous' },
  { text: 'Improve the search results.', expected: 'moderate', group: 'ambiguous' },
  { text: 'Handle the edge cases in the parser.', expected: 'moderate', group: 'ambiguous' },
  // moderate
  { text: 'Add pagination to the invoices list endpoint.', expected: 'moderate', group: 'moderate' },
  { text: 'Write tests for the date formatting helpers.', expected: 'moderate', group: 'moderate' },
  { text: 'Add a CSV export button to the reports page.', expected: 'moderate', group: 'moderate' },
  { text: 'Fix the bug where the form clears when validation fails.', expected: 'moderate', group: 'moderate' },
  { text: 'Extract the email sending code into its own service class.', expected: 'moderate', group: 'moderate' },
  // simple / cosmetic
  { text: 'Fix the spelling of "recieve" in the signup page.', expected: 'simple', group: 'simple' },
  { text: 'Change the submit button text to "Save changes".', expected: 'simple', group: 'simple' },
  { text: 'Add a comment explaining the retry constant.', expected: 'simple', group: 'simple' },
  { text: 'Make the footer link grey instead of blue.', expected: 'simple', group: 'simple' },
  { text: 'Remove the unused imports in utils.ts.', expected: 'simple', group: 'simple' },
  { text: 'Rename getData to fetchInvoices.', expected: 'simple', group: 'simple' },
  { text: 'Fix the typo in the password reset email.', expected: 'simple', group: 'simple' },
  { text: 'Update the copyright year in the README.', expected: 'simple', group: 'simple' },
  { text: 'Bump the version number to 2.3.1.', expected: 'simple', group: 'simple' },
]
