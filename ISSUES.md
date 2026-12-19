# Open issues

Everything found in the 2026-12-19 audit rounds (round 6, its unconfirmed-list
follow-up, F9 and F10) is fixed and committed; the details live in the commit
messages (`e7a6ccd`..`af70e35`). Only points that still need attention are
listed here.

## Component code without unit tests

Vitest does not load the Vue plugin, so `.vue` files cannot be imported by a
unit test. The three gaps listed here before (M1 sweep controller, F1 divisor
sweep, M3 ISIN-correction refresh) were closed by moving the logic into
`composables/companyQuoteLoader.ts` and `composables/stockQuoteRefresh.ts`,
each covered by its own test and checked by temporarily reintroducing each
bug. Logic still inside a `<script setup>` block — `CompanyContent`'s page
clamp in `onBeforeMount`, for instance — is reached only by the e2e suite.

## Not pushed

Every commit from `e7a6ccd` on — the 2026-12-19 audit rounds, the onvista and
wallstreet-online switches and the test-coverage extraction — is only on the
local `dev-808`, which has no upstream branch.
