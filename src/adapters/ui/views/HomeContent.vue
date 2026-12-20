<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview HomeContent component displays the main dashboard with a searchable
 * data table of all bookings, including action menus and keyboard shortcuts.
 */
import {computed, onBeforeMount, onUnmounted, ref} from "vue";
import {useI18n} from "vue-i18n";

import {createHomeHeaders, createHomeMenuItems, ITEMS_PER_PAGE_OPTIONS} from "@/domain/constants";
import {isValidISODate, log, utcDate} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import DotMenu from "@/adapters/ui/components/DotMenu.vue";
import {BOOKING_SEARCH_KEYS, createBookingSearchFilter} from "@/adapters/ui/composables/bookingSearch";
import {useKeyboardShortcuts} from "@/adapters/ui/composables/useKeyboardShortcuts";
import {useResetStorage} from "@/adapters/ui/composables/useResetStorage";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {d, n, t} = useI18n();
const {alertAdapter, databaseAdapter, storageAdapter} = useAdapters();
const {clearStorage, getStorage, installStorageLocal, setStorage} = storageAdapter();
const records = useRecordsStore();
const settings = useSettingsStore();
const runtime = useRuntimeStore();
const setBookingsPerPage = (value: number) => settings.setBookingsPerPage(value);

const HEADERS = computed(() => createHomeHeaders(t));
const MENU_ITEMS = computed(() => createHomeMenuItems(t));

const search = ref<string>("");

/**
 * Company name for a booking's `cStockID`; blank for a non-stock booking
 * (`cStockID` 0) or one whose stock no longer exists.
 */
const getCompanyById = (stockId: number): string =>
    records.stocks.getById(stockId)?.cCompany ?? "";

// Search config lives in `composables/bookingSearch.ts` so it can be unit-tested against
// Vuetify's real `filterItems` — a `<script setup>` block is not importable, and
// this config's correctness depends on Vuetify's filter internals.
//
// A plain const, NOT a computed. It was wrapped in one "so a renamed booking
// type is searchable under its new name", which described a mechanism that did
// not run: `getNameById` is a `computed` whose body returns a closure without
// reading `items.value`, so its identity never changes and the wrapper never
// re-evaluated. Renames were tracked anyway, by the real mechanism — the closure
// reads `items.value` when Vuetify's filter computed invokes it, so the
// dependency is registered there. Dropping the wrapper leaves behavior
// identical and stops the comment claiming a guarantee it was not providing.
const customSearchKeys = createBookingSearchFilter(
    records.bookingTypes.getNameById,
    getCompanyById,
    (value) => n(value, "currency"),
    // Mirrors the Datum cell exactly (below): blank for an invalid/malformed
    // cBookDate, "short"-formatted otherwise — never let a malformed date
    // reach utcDate()/d(), which throws (see the cell's own comment).
    (isoDate) => (isValidISODate(isoDate) ? d(utcDate(isoDate), "short") : "")
);

const {register, unregister} = useKeyboardShortcuts();

// Ctrl+Alt+R: the flow, its guards and its failure handling live in
// `composables/useResetStorage.ts`.
const {onResetStorage} = useResetStorage({
  t,
  runtime,
  settings,
  records,
  alertAdapter,
  databaseAdapter,
  storage: {clearStorage, getStorage, installStorageLocal, setStorage}
});

// The `beforeunload` database disconnect used to live here. It has moved to
// `AppIndex`, the app shell: registered from a route component it only existed
// while THIS route was mounted, so closing the tab from /company, /help or
// /privacy never disconnected — a route-dependent lifecycle for something that
// is a property of the page.
onBeforeMount(() => {
  log("VIEWS HomeContent: onBeforeMount");
  register("Ctrl+Alt+R", onResetStorage);
});

onUnmounted(() => {
  unregister("Ctrl+Alt+R");
});

log("VIEWS HomeContent: setup");
</script>

<template>
  <v-text-field
      v-model="search"
      :label="t('views.homeContent.search')"
      density="compact"
      hide-details
      prepend-inner-icon="$magnify"
      single-line
      variant="outlined"/>
  <!--
    `filter-mode="union"` is load-bearing, not a style choice. Vuetify's default
    is "intersection", which requires EVERY entry in `custom-key-filter` to
    match before a row is kept — so with the booking-type filter registered, a
    search for "Miete" that matched only the description column would be
    discarded because the type-name filter did not also match. "union" gives the
    OR semantics a search box is expected to have.
  -->
  <v-data-table
      :custom-key-filter="customSearchKeys"
      :filter-keys="BOOKING_SEARCH_KEYS"
      :headers="HEADERS"
      :hide-no-data="false"
      :hover="true"
      :items="records.bookings.items"
      :items-per-page="settings.bookingsPerPage"
      :items-per-page-options="ITEMS_PER_PAGE_OPTIONS"
      :items-per-page-text="t('views.homeContent.bookingsTable.itemsPerPageText')"
      :no-data-text="t('views.homeContent.bookingsTable.noDataText')"
      :search="search"
      density="compact"
      filter-mode="union"
      item-value="cID"
      @update:items-per-page="setBookingsPerPage">
    <template v-slot:[`item`]="{ item }">
      <tr class="table-row">
        <td class="d-none">{{ item.cID }}</td>
        <td>
          <DotMenu :items="MENU_ITEMS" :record-id="item.cID"/>
        </td>
        <!--
          Same crash class as ShowDividend.vue's ex-date cell: utcDate("") returns
          an Invalid Date (its documented empty-string branch) and
          Intl.DateTimeFormat.format() throws RangeError on that, so converting to a
          Date is not on its own enough. A single booking with a missing/malformed
          cBookDate - reachable via backup import, since normalizeDate() maps that to
          "" - would take out the entire bookings table, not just its own row.
        -->
        <td>
          <template v-if="isValidISODate(item.cBookDate)">
            {{ d(utcDate(item.cBookDate), "short") }}
          </template>
        </td>
        <td>{{ getCompanyById(item.cStockID) }}</td>
        <td>{{ records.bookingTypes.getNameById(item.cBookingTypeID) }}</td>
        <td>{{ n(item.cDebit, "currency") }}</td>
        <td>{{ n(item.cCredit, "currency") }}</td>
        <td>{{ item.cDescription }}</td>
        <td class="d-none">{{ item.cAccountNumberID }}</td>
      </tr>
    </template>
  </v-data-table>
</template>
