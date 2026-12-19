# Open issues

Everything found in the 2026-12-19 audit rounds (round 6, its unconfirmed-list
follow-up, F9 and F10) is fixed and committed; the details live in the commit
messages (`e7a6ccd`..`af70e35`). Only points that still need attention are
listed here.

## finanzen.net blocks the extension (external)

finanzen.net answers every request with an Akamai bot-protection 403 (still so
on 2026-12-19, even with browser-like headers). Since 2026-12-19 no default
depends on it — meeting/quarterly dates come from onvista.de (`bb685f4`), the
InfoBar's indexes and commodities from wallstreet-online.de (`a454299`), and
stock quotes already defaulted to wallstreet-online. What remains:

- **Choosing finanzen.net anywhere still gets no data.** It stays selectable as
  the quote provider, the market-data source and the dates source; a user who
  explicitly saved it keeps it and gets nothing until finanzen.net lifts the
  block.
- **Dates coverage gaps on onvista.** onvista has no calendar for some US and
  French stocks (Apple, Amazon, LVMH in a sample); those keep their stored
  dates. F9's finanzen.net dates fix is verified only against Wayback Machine
  snapshots.
- **Two commodities without data on wallstreet-online.** It quotes aluminium
  and lead in points, not USD, so the InfoBar shows nothing for them.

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
