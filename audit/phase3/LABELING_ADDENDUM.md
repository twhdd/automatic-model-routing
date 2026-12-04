# Phase 3 labeling addendum (fixed 2026-11-30, before any Phase 3 9b judge run)

Phase 3 items are a developer's **own messages** to a coding assistant, each shown
with the turn before it. Use `audit/phase2/LABELING_GUIDE.md` for `tier`, with
these additions, and label two more fields.

## tier

Label the work the **new message** asks for, read in context of the previous turn.
- An approval or choice ("yes do it", "option 2") asks for the work that was proposed
  in the previous turn: label that work's tier.
- A complaint that the previous answer was wrong asks for that work to be done
  right: label the tier the work really needs (often the same as, or above, the
  previous turn).
- A question that needs no code change still has a tier: a factual lookup is
  simple; explaining one component is moderate; a deep "why" about subtle
  behaviour is complex.

## followUp (true / false)

`true` when the message approves, continues, or picks an option from the previous
turn **and adds no substantial new task of its own**. Short new requests that do
not depend on the previous turn are `false`. "Yes, and also <a new task>" is
`false` when the new task is substantial.

## pushback (true / false)

`true` when the message says the previous answer was wrong, did not work,
misunderstood, or repeats a request that was not met. Negative words that do not
judge the previous answer ("no tests cover this", "it fails on Windows" about a
new topic) are `false`.

## Output per item

`{"id": "<id>", "tier": "simple|moderate|complex", "followUp": true|false, "pushback": true|false, "why": "<one short reason>"}`
