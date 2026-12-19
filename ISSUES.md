# Open issues

Everything found in the 2026-12-19 audit rounds (round 6, its unconfirmed-list
follow-up, F9 and F10) is fixed and committed; the details live in the commit
messages (`e7a6ccd`..`af70e35`). Only points that still need attention are
listed here.

## finanzen.net blocks the extension (external, unresolved)

finanzen.net answers every request with an Akamai bot-protection 403 (still so
on 2026-12-19, even with browser-like headers). Everything that has no other
source is therefore broken:

- **Meeting / quarterly dates** — resolved 2026-12-19: onvista.de is now the
  default source (`settings.datesService`); finanzen.net stays selectable on
  the Services tab. onvista has no calendar for some US/French stocks (Apple,
  Amazon, LVMH in a sample). F9's finanzen.net fix is still verified only
  against Wayback Machine snapshots.
- **InfoBar indexes and materials** — `MARKET_DATA_SERVICE` still defaults to
  `"fnet"`; only users who switch to `"wstreet"` get data.
- **The `fnet` quote provider** itself.

Needs a decision: switch the default market-data source to `"wstreet"`, or
accept the gap.

## Test coverage gaps

No unit test covers these (no `CompanyContent`/`UpdateStock` component test
exists to extend; the sweep's page/stock selection is covered by
`holdingSweep.test.ts`):

- M1: the holding sweep's own `sweepController`, so a page change or sort no
  longer aborts it (`CompanyContent.vue`).
- F1: the `[curUsd, curEur]` watcher running `sweepHoldingPages` after the
  visible refresh (`CompanyContent.vue`).
- M3: `UpdateStock.vue`'s quote refresh after an ISIN correction.

## Not pushed

All 23 commits of the 2026-12-19 rounds (`e7a6ccd`..`af70e35`) are only on the
local `dev-808`, which has no upstream branch.
