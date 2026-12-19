<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview CompanyContent component displays a data table of stock holdings
 * with real-time market data, portfolio information, and interactive menu actions.
 */
import {computed, onBeforeMount, onBeforeUnmount, watch} from "vue";
import {useI18n} from "vue-i18n";

import {
  createCompanyHeaders,
  createCompanyMenuItems,
  DATE,
  ITEMS_PER_PAGE_OPTIONS,
  PORTFOLIO
} from "@/domain/constants";
import {isValidISODate, log, utcDate, winLossClass} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import DotMenu from "@/adapters/ui/components/DotMenu.vue";
import {createCompanyQuoteLoader} from "@/adapters/ui/composables/companyQuoteLoader";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {d, n, t} = useI18n();
const records = useRecordsStore();
const settings = useSettingsStore();
const setStocksPerPage = (value: number) => settings.setStocksPerPage(value);
const runtime = useRuntimeStore();
const {alertAdapter} = useAdapters();
const {loadOnlineData, refreshOnlineData} = useOnlineStockData(t);

const activeStockItems = computed(() => records.portfolio.active);
const stocksPerPage = computed(() => settings.stocksPerPage);

const HEADERS = computed(() => createCompanyHeaders(t));
const MENU_ITEMS = computed(() => createCompanyMenuItems(t));

// The sweep, the visible-rows fetch, the divisor refresh and their two abort
// controllers live in `createCompanyQuoteLoader`, extracted so they can be
// tested; this component only wires them to the table, the divisor watch and
// its own lifecycle.
const quoteLoader = createCompanyQuoteLoader({
  runtime,
  getActiveItems: () => activeStockItems.value,
  getStocksPerPage: () => stocksPerPage.value,
  loadOnlineData,
  refreshOnlineData,
  reportError: async (err, context) => {
    await alertAdapter.feedbackError(t("views.companyContent.errorTitle"), err, {data: context});
  }
});
const {onCurrentItems} = quoteLoader;

/**
 * Validates whether a date string is a real YYYY-MM-DD day after the epoch.
 *
 * Strict ISO parsing via isValidISODate/utcDate, like HomeContent and the
 * dividend/win-loss dialogs. `new Date(str)` accepted any string: a
 * date-time like "2024-05-15T00:00:00" (from an imported backup) parsed as
 * LOCAL midnight and, formatted in UTC, showed the previous day east of UTC,
 * and "2024-02-31" rolled over to March instead of being rejected.
 *
 * @param {string} dateString - ISO date string to validate
 * @returns {boolean} True if the date is valid and after epoch time (0)
 *
 * @example
 * isValidDate('2024-01-15') // returns true
 * isValidDate('1970-01-01') // returns false (epoch time)
 */
const isValidDate = (dateString: string): boolean => {
  return isValidISODate(dateString) && utcDate(dateString).getTime() > DATE.ZERO_TIME;
};

/**
 * Checks if a stock has a meaningful portfolio holding, i.e. at least
 * PORTFOLIO.MINIMUM_THRESHOLD (0.1) shares.
 *
 * The threshold is not a round-number cutoff for small positions: anything below
 * it is floating-point residue left by a BUY/SELL pair that canceled out, so the
 * position counts as sold out. calculateTotalDepotValue and
 * calculatePortfolioByStockId apply the same constant, which is what keeps a
 * sold-out stock out of the depot total and out of the quote fetches here.
 *
 * @param {number | undefined} portfolio - Number of shares held; undefined counts as 0
 * @returns {boolean} True if the holding is at or above the threshold
 */
const hasPortfolio = (portfolio: number | undefined): boolean => {
  return (portfolio ?? 0) >= PORTFOLIO.MINIMUM_THRESHOLD;
};

/**
 * Whether a fetched quote figure is a real reading rather than the providers'
 * "not reported" placeholder. min/max fall back to DEFAULT_VALUE ("0") whenever
 * a provider supplies no 52-week range — tgate never does — and a traded
 * instrument never legitimately has a price of exactly 0.
 */
const hasQuote = (value: number | undefined): boolean => {
  return value !== undefined && value > 0;
};

/**
 * Calculates the percentage change between investment and current value.
 *
 * Returns 0 (0%) when the investment is zero, avoiding a division by zero. The
 * doc used to promise 1 (rendered "100%" by the `percent` formatter) while the
 * code returned 0 — a comment misstating behavior by 100 percentage points.
 * The code is the correct half: a position with no investment has not gained
 * 100%.
 *
 * Worth having corrected rather than ignored because this file's comments are
 * unusually load-bearing — the mValue-cell block and the phantom-zero block both
 * encode reasoning a future edit is meant to obey, and one comment that cannot
 * be trusted undermines the rest. (The mValue block earned that description: it
 * said to drop `color-black` in whatever change made the tables theme-aware, and
 * that is exactly what happened.)
 *
 * @param {number | undefined} euroChange - Absolute change in euros
 * @param {number | undefined} invest - Original investment amount
 * @returns {number} Percentage change as decimal (0.15 = 15%)
 */
const calculatePercentChange = (
    euroChange: number | undefined,
    invest: number | undefined
): number => {
  if (!invest || invest === 0) return 0;
  return (euroChange ?? 0) / invest;
};

/**
 * Event handler for page navigation in the data table.
 * Loads online market data for the new page if not already cached.
 * Manages loading state to prevent duplicate requests.
 *
 * @async
 * @param {number} page - Target page number (1-based index)
 * @returns {Promise<void>}
 */
const onUpdatePage = (page: number): void => {
  log("VIEWS CompanyContent: onUpdatePage", page, "info");
  // Page-number bookkeeping only. The fetch is driven by onCurrentItems below,
  // because the page number alone no longer identifies WHICH stocks are on
  // screen once the user has sorted the table.
  //
  // Paired with the `:page="runtime.stocksPage"` binding in the template, which
  // is what makes this value meaningful. Without it the table resets to page 1 on
  // every mount while this store value still held the last-visited page. So
  // onBeforeMount below checked the freshness of — and loaded — pages the user
  // was not looking at, leaving the displayed page with no quotes at all.
  runtime.stocksPage = page;
};

/**
 * Re-fetches the currently rendered rows when the FX divisors actually
 * change while this view stays mounted.
 *
 * `AppIndex.vue`'s `displayCurrency`/`settings.service` watchers invalidate
 * the freshness markers (`runtime.clearStocksPages()`) only once the new
 * rates have landed — but invalidating a marker doesn't repaint anything
 * already on screen. A quote that finished loading, with the OLD divisor (or
 * the honest-fallback `1`, reset synchronously before the fetch even starts —
 * see `resolveBaseExchangePairs`), in the window between that reset and the
 * new rates arriving stays displayed and marked fresh until something else
 * triggers a fetch. If the user simply stays on this page (no pagination, no
 * re-sort) that never happens: the wrong mValue/mChange/depot figures do not
 * self-correct for the rest of the session.
 *
 * Watching the resolved divisors directly, rather than trying to time this
 * against `AppIndex`'s fetch, is what makes it correct regardless of why they
 * changed (an account-currency switch or a provider change away from
 * "none") and regardless of how that race resolved.
 *
 * The refresh itself — visible rows first, then the other holding pages,
 * and its gate on the view having loaded something — is
 * `quoteLoader.onDivisorsChanged`.
 */
watch(() => [runtime.curUsd, runtime.curEur], () => quoteLoader.onDivisorsChanged());

/**
 * Component initialization hook.
 * Loads online market data for the current page and all further pages
 * with portfolio holdings if not already loaded. Manages global loading states.
 *
 * @async
 * @returns {Promise<void>}
 */
onBeforeMount(async () => {
  log("VIEWS CompanyContent: onBeforeMount");

  // `runtime.stocksPage` outlives this view, and an account switch, an import
  // or an account delete (all done while it is unmounted) can leave it past
  // the last page of the current stocks. Vuetify's own page clamp is a
  // deliberately non-immediate watch on [page, pageCount]
  // (VDataTable/composables/paginate.js), and with the items already loaded
  // neither changes after mount, so it never fired: the table showed "no
  // data" and a "21–6 of 6" footer for an account that has stocks, and
  // the holding sweep below fetched nothing. Clamped here, before the table's
  // setup reads the binding.
  const lastPage = Math.max(1, Math.ceil(activeStockItems.value.length / stocksPerPage.value));
  if (runtime.stocksPage > lastPage) {
    runtime.stocksPage = lastPage;
  }

  await quoteLoader.sweepHoldingPages();
});

// The `stocksPerPage` watcher that used to sit here has been removed: `AppIndex`
// already watches the same value and calls the same `runtime.clearStocksPages()`,
// and it is the app shell, so its watcher is alive for the whole session rather
// than only while this route is mounted. Two watchers on one value, both doing
// the identical idempotent thing, with only this one carrying the reasoning —
// the reasoning has moved to `AppIndex` alongside the other three invalidation
// triggers. The half worth keeping visible at this end is why this component
// does NOT refetch on a page-size change: the row set changes as a direct
// result, so `onCurrentItems` fires and fetches exactly what is now on screen.
// It used to run the holding sweep too, and the two raced — the watcher
// created an AbortController, then `onCurrentItems` ran `startOnlineLoad()` one
// tick later and aborted it mid-flight, so the sweep was canceled every time.
// One owner for "the visible rows changed" is enough.

onBeforeUnmount(() => quoteLoader.dispose());

log("VIEWS CompanyContent: setup");
</script>

<template>
  <v-data-table
      :headers="HEADERS"
      :hide-no-data="false"
      :hover="true"
      :items="activeStockItems"
      :items-per-page="stocksPerPage"
      :items-per-page-options="ITEMS_PER_PAGE_OPTIONS"
      :items-per-page-text="t('views.companyContent.stocksTable.itemsPerPageText')"
      :loading="runtime.isStockLoading"
      :no-data-text="t('views.companyContent.stocksTable.noDataText')"
      :page="runtime.stocksPage"
      density="compact"
      item-value="cID"
      @update:current-items="onCurrentItems"
      @update:items-per-page="setStocksPerPage"
      @update:page="onUpdatePage">
    <template v-slot:[`item`]="{ item }">
      <tr class="table-row">
        <td class="d-none">{{ item.cID }}</td>
        <td>
          <DotMenu :items="MENU_ITEMS" :record-id="item.cID as number"/>
        </td>
        <td>{{ item.cCompany }}</td>
        <td>{{ item.cISIN }}</td>
        <td>
          <template v-if="isValidDate(item.cQuarterDay)">
            {{ d(utcDate(item.cQuarterDay), "short") }}
          </template>
        </td>
        <td>
          <template v-if="isValidDate(item.cMeetingDay)">
            {{ d(utcDate(item.cMeetingDay), "short") }}
          </template>
        </td>
        <td>
          <template v-if="hasPortfolio(item.mPortfolio)">
            <!-- n(), like ShowWinLoss's count: the raw float sum showed
                 1.1 + 2.2 shares as 3.3000000000000003, and "2.5" in de-DE. -->
            {{ n(item.mPortfolio as number) }}
          </template>
        </td>
        <!--
          hasQuote too, like the price/min/max cells: mChange is derived from
          mValue, which is 0 until a quote lands, so without it every held stock
          with no quote (provider "none", a failed ISIN, or simply still loading)
          showed its whole investment as a red loss with a -100 % tooltip.
        -->
        <td>
          <v-tooltip
              v-if="hasPortfolio(item.mPortfolio) && hasQuote(item.mValue)"
              :text="n(calculatePercentChange(item.mChange, item.mInvest), 'percent')"
              location="left">
            <template #activator="{ props }">
               <span
                   :class="winLossClass(item.mChange ?? 0)"
                   v-bind="props">
                {{ n(item.mChange ?? 0, "currency") }}
              </span>
            </template>
          </v-tooltip>
        </td>
        <!--
          A 52-week low/high of exactly 0 means "not reported", not a real
          price: tgate never supplies a range at all and fnet/goyax/wstreet fall
          back to DEFAULT_VALUE ("0") when they cannot parse one. Rendering that
          as "0,00 €" presented a missing value as a real one — the same
          phantom-zero class round 31 fixed for commodity prices by skipping the
          row rather than reporting 0. Show an empty cell instead.
        -->
        <td>
          <template v-if="hasQuote(item.mMin)">
            {{ n(item.mMin as number, "currency") }}
          </template>
        </td>
        <!--
          Emphasis from `font-weight-bold` alone; the color is inherited.

          This cell used to also carry `color-black`, a literal `color: black`,
          to override the `color: darkgray` the row inherited from style.css's
          `tbody tr:nth-of-type(odd/even)` rules. That was safe only because
          those rules ALSO hardcoded the row background to light gray in every
          theme, beating Vuetify's
          `.v-table { background: rgb(var(--v-theme-surface)) }` — a borrowed
          safety, and its own comment said to drop this class in whatever change
          made the table theme-aware. That change has happened: the striping is
          now a translucent overlay over the theme surface, so black here would
          be back to ~1.2:1 on `dark`, which is the exact bug that got it removed
          from this cell once before.

          Inheriting Vuetify's on-surface color is what winLossClass's
          non-negative branch already settled on, for the same reason.

          Guarded by hasQuote() for the same reason min/max already are: a stock
          whose quote has not been fetched yet still has mValue === 0, and
          rendering that unconditionally showed a real-looking "0,000 €" current
          price. A traded instrument is never worth exactly 0, so an empty cell
          is the honest representation of "not fetched".
        -->
        <td class="color-orange font-weight-bold">
          <template v-if="hasQuote(item.mValue)">
            {{ n(item.mValue as number, "currency3") }}
          </template>
        </td>
        <td>
          <template v-if="hasQuote(item.mMax)">
            {{ n(item.mMax as number, "currency") }}
          </template>
        </td>
      </tr>
    </template>
  </v-data-table>
</template>
