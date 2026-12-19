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
- **InfoBar indexes and materials** — resolved 2026-12-19: `MARKET_DATA_SERVICE`
  now defaults to `"wstreet"`; users who explicitly saved `"fnet"` keep it.
  wallstreet-online.de has no USD price for aluminium and lead, so those two
  stay empty.
- **The `fnet` quote provider** itself — still broken; the quote default is
  already `"wstreet"`, so only users who choose finanzen.net are affected.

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
