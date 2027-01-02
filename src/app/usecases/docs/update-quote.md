# Update Quote — File-by-File Walkthrough

This document traces what happens, file by file, when a user clicks the manual **Refresh
Quotes** button on the Company view. It is a force-refresh of every page's online market
data, sharing its fetch mechanics with the automatic load that already runs when
CompanyContent mounts — the manual trigger's job is cache invalidation, cancellation of
any prior in-flight refresh, and sweeping *every* page rather than just the one on
screen.

See also: [Add Stock](add-stock.md) §6 — the same `useOnlineStockData` fetch path,
triggered for one stock instead of every page.

## Quick file map

| Layer               | File                                                                                                                         | Role                                                                                     |
|---------------------|------------------------------------------------------------------------------------------------------------------------------|------------------------------------------------------------------------------------------|
| Entry point         | `/src/adapters/ui/views/HeaderBar.vue` (Company view)                                                                        | Renders the **Update quotes** toolbar button                                             |
| Action wiring       | `/src/adapters/ui/composables/useHeaderBarActions.ts`                                                                        | Owns the `AbortController` supersession, loading flags, cache clear, and error reporting |
| Fetch orchestration | `/src/adapters/ui/composables/useOnlineStockData.ts` (`refreshAllOnlineData`, `loadOnlineData`)                              | Invalidates every stock's freshness marker, then re-fetches page by page                 |
| HTTP cache          | `/src/adapters/driven/fetch/...` (`fetchAdapter.clearCache`)                                                                 | Drops cached provider responses so a stale price can't survive the refresh               |
| Currency conversion | `/src/domain/logic.ts` (`resolveDisplayCurrency`)                                                                            | Resolves the active account's currency as the fetch's conversion target                  |
| Runtime state       | `/src/adapters/ui/stores/runtime.ts` (`beginStockLoading`/`endStockLoading`, `beginDownload`/`endDownload`, per-stock claims) | Ref-counted loading flags shared with every other caller of the fetch composable         |

## Step by step

### 1. Clicking the button — only visible on the Company view

`HeaderBar.vue` renders the **Update quotes** icon only `v-if="runtime.getCurrentView
=== COMPANY"`. Clicking it dispatches to `useHeaderBarActions.ts`'s `updateQuote`:

```ts
updateQuote: async () => {
    updateQuoteController?.abort();
    const controller = new AbortController();
    updateQuoteController = controller;
    runtime.beginStockLoading();
    runtime.beginDownload();
    try {
        fetchAdapter.clearCache();
        if (!runtime.isExternalDataPending && !runtime.areRatesPending) {
            await appAdapter.updateExchangeRates({records, settings, runtime}, controller.signal);
            if (controller.signal.aborted) return;
        }
        await refreshAllOnlineData({signal: controller.signal});
    } catch (err) {
        if (controller.signal.aborted) return;
        await alertAdapter.feedbackError(t("views.headerBar.infoTitle"), err, {data: {context: "UPDATE_QUOTE"}, logLevel: "error"});
    } finally {
        if (updateQuoteController === controller) updateQuoteController = null;
        runtime.endStockLoading();
        runtime.endDownload();
    }
},
```

Unlike every dialog-opening action documented elsewhere in this series, this handler runs **directly** — there is no
`openDialog` call and no `DialogPort` teleport involved at
all. `"updateQuote"` is not registered in `/src/adapters/ui/plugins/components.ts`; the
button triggers the whole refresh in place.

### 2. Superseding a prior in-flight refresh

A **module-level** `updateQuoteController` (scoped to the composable instance, living
across repeated clicks) is aborted and replaced on every click:

```ts
updateQuoteController?.abort();
const controller = new AbortController();
updateQuoteController = controller;
```

A second click while a refresh is still running cancels the first rather than running two
concurrent sweeps. The `catch` explicitly treats `controller.signal.aborted` as a
non-failure — a refresh superseded by a newer click is not an error, so no
`feedbackError` is shown for it. `onUnmounted` also aborts the controller, so navigating
away from the Company view cancels an in-flight refresh rather than leaving it to
complete against an unmounted view.

### 3. Ref-counted loading flags — shared with every other caller

`runtime.beginStockLoading()`/`beginDownload()` and their `end*` counterparts are **ref-counted**, not booleans — a
comment in the finally block notes this explicitly:
"other in-flight callers (e.g. a per-row quote update) may still be holding the shared
flags up." [Add Stock](add-stock.md) §6's post-save refresh brackets its own call with the
identical pair, and both can be in flight at once without one's completion prematurely
clearing the loading indicator for the other.

### 4. Cache clear, then a full page-by-page sweep

`fetchAdapter.clearCache()` drops every cached HTTP response — quote data (1-minute TTL),
meeting/date data and exchange rates (5-minute TTL), and the meeting/date lookup-failure
backoff (10-minute TTL) — so nothing about this manual refresh can be served from a cache
entry that predates the click.

`appAdapter.updateExchangeRates` then loads the current USD and EUR rates, so prices are not
converted with the rates from the app's start. A failed fetch keeps the rates in use, and the
degraded-fetch banner names their date; if none is in use, it falls back to the ECB's rate or a
recent saved one, as at the start. Skipped while another load of the rates is running,
because the quotes wait for that one. When a rate moved, `CompanyContent`'s watcher also
reloads the visible rows; per-stock claims decide which answer is written.

`refreshAllOnlineData` (`useOnlineStockData.ts`):

```ts
async function refreshAllOnlineData(options?: {signal?: AbortSignal}): Promise<void> {
    const perPage = settings.stocksPerPage;
    const stockIds = portfolio.active.map((s) => s.cID as number);
    runtime.clearStocksPages();
    for (let first = 0; first < stockIds.length; first += perPage) {
        if (options?.signal?.aborted) break;
        await loadOnlineData(first / perPage + 1, {
            ...options,
            stockIds: stockIds.slice(first, first + perPage)
        });
    }
}
```

This invalidates every stock's freshness marker (`clearStocksPages`) and then walks **every** page sequentially, not just
the one currently on screen — unlike
`refreshOnlineData` (singular), which reloads one named page (or the given stock ids) for a
single-stock refresh (see [Add Stock](add-stock.md) §6). The loop checks the abort signal
between pages, so a superseding click stops the sweep at the next page boundary rather
than continuing to fetch pages nobody will see.

### 5. `loadOnlineData` — the shared fetch mechanics

Each page's fetch, inside `loadOnlineData`, is identical regardless of caller (automatic mount-time load, per-page force
refresh, or this full sweep):

1. **Resolve which stocks to fetch** — `resolvePageStocks`, by the ids passed in. This sweep
   fixes its ids at the start, so another page size or sort order during the run skips nothing.
2. **Per-stock claim** (`runtime.claimStocks(ids)`), taken *before* any `await`, so a
   newer call covering one of these stocks — from this sweep or a different caller —
   invalidates this call's write-back for that stock rather than racing it. Keyed by
   stock, not page number: the table's sorted page and the default-order page share a
   number but not their stocks.
3. **Drop stocks with no ISIN** before building the request — an empty ISIN would
   otherwise hit the provider's search endpoint with a blank query, fail to parse, and
   raise a non-dismissing failure alert on every future refresh of that page.
4. **Fetch price and date data in parallel** (`fetchMinRateMaxData`, `fetchDateData`),
   then write back only the stocks whose claim is still this call's — a newer call may
   have superseded some of them while the request was in flight, including during the
   failed-ISIN alert's own `await`. A provider page without a price above 0 counts as
   failed: the stock keeps its previous prices, and the alert names it.
5. **Convert currency**, once no exchange-rate load is running (`exchangeRatesSettled`; right
   after the start or a currency change the rates are still missing): `resolveDisplayCurrency(accounts.items, settings.activeAccountId,
   settings.currency)` resolves the **active account's** currency as the conversion
   target — never derived from the browser's locale, since a user's UI language says
   nothing about what currency their holdings are actually denominated in. A USD or EUR
   quote is divided by `runtime.curUsd`/`curEur`; for any other quote currency (GBP, CHF,
   …) `fetchOtherDivisors` fetches the rate per load via `fetchAdapter.fetchExchangesData`
   (through the HTTP cache, keyed by the full pair, so an account switch never reuses the
   previous account's rate). A missing rate, USD and EUR included, does not fail the load: its
   stocks keep their previous prices, and a message names the companies once the rest is
   written. A quote whose currency the provider page does not name, or names in a form the app
   does not know (pence, NOK, …), is taken as euros (`resolveQuoteCurrency` sets
   `isCurrencyAssumed`), and a second message names those companies. An abort during this fetch
   stops the load before anything is written.
6. **Write `mMin`/`mValue`/`mMax` in place** onto the stocks store (not `mChange`, which
   `portfolio.active` derives fresh on every read instead — see the comment in
   `useOnlineStockData.ts` for why writing it here would let two independent formulas
   disagree).
7. **Persist fetched meeting/quarter dates and the `cAskDates` throttle** via
   `repositories.stocks.updateDates()`, which merges only those columns into the stored row
   and skips a row whose `cISIN` is not the ISIN the dates were fetched for (an import can
   reuse a cID) — never a full-record `save()` of the in-memory copy, which could revert a concurrent edit
   or resurrect a deleted stock. These three are real DB columns, unlike the RAM-only
   `m*` price fields, so they must survive a reload; a persistence failure here is logged
   but does not fail the refresh, since the price data already landed successfully.
8. `runtime.markStocksLoaded(ids)` marks the stocks this call still owns fresh (none if
   their claims moved on during step 7, e.g. an account switch), regardless of whether
   every individual fetch within it succeeded.
9. **Load cleared stocks again** (`reloadCleared`): `clearStocksPages()` during the load, e.g.
   from a stock edit, discards its quotes but starts no new load.

## Sequence diagram

```mermaid
sequenceDiagram
    actor U as User
    participant HB as HeaderBar.vue
    participant UA as useHeaderBarActions.ts
    participant AP as appAdapter
    participant FA as fetchAdapter
    participant OD as useOnlineStockData.ts
    participant Prov as market-data provider
    participant St as stocks store
    participant Repo as stockRepository
    participant RT as runtime store

    U->>HB: click "Update quotes" (Company view only)
    HB->>UA: onIconClick("updateQuote")
    UA->>UA: abort prior controller, create new one
    UA->>RT: beginStockLoading() + beginDownload()
    UA->>FA: clearCache()
    opt no other load of the exchange rates running
        UA->>AP: updateExchangeRates(stores, signal)
        AP->>FA: fetchExchangesData(base pairs)
        FA-->>AP: current USD/EUR rates (a failed pair keeps the rate in use)
        opt no rate in use and a pair failed
            AP->>FA: fetchEcbExchangeRates(missing pairs) — then a recent saved rate
        end
        AP->>RT: curUsd / curEur
    end
    UA->>OD: refreshAllOnlineData({signal})
    OD->>RT: clearStocksPages()
    loop each page, until aborted
        OD->>RT: claimStocks(ids)
        OD->>Prov: fetchMinRateMaxData + fetchDateData
        Prov-->>OD: quotes + dates
        OD->>OD: claim still current? (per stock)
        OD->>RT: wait while isExternalDataPending or areRatesPending (exchange rates loading)
        OD->>FA: fetchExchangesData(pairs) — quote currencies other than USD/EUR/account's
        FA-->>OD: divisors (a failed pair is absent, its stocks keep their prices)
        OD->>St: write mMin/mValue/mMax in place (converted)
        OD->>Repo: stocks.updateDates(id, isin, dates) per stock
        OD->>RT: markStocksLoaded(ownedIds)
        OD->>OD: reloadCleared(...) — stocks whose claim was cleared meanwhile
    end
    UA->>RT: endStockLoading() + endDownload()
    UA->>U: table repaints with fresh quotes (or a superseded-refresh no-op)
```

## Related documents

- [Add Stock](add-stock.md) §6 — the identical fetch path for a single just-added stock
- [`/src/app/usecases/README.md`](/src/app/usecases/README.md) §6.2, §6.4 (HTTP cache TTL table)
- `/tests/e2e/dialog-actions.spec.ts` —
  `updateQuote: manual refresh completes without errors when the provider is disabled`
