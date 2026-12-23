<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {computed, ref} from "vue";
import {useI18n} from "vue-i18n";

import {
  BOOKING_TYPE_ROLE,
  COMPONENTS,
  createAccountingHeaders,
  DATE,
  DIALOG_ITEMS_PER_PAGE_OPTIONS
} from "@/domain/constants";
import {log} from "@/domain/utils/utils";

import {accountingYearIds, buildAccountingRows, isAllYears} from "@/adapters/ui/composables/accountingRows";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {n, t} = useI18n();
const records = useRecordsStore();
const settings = useSettingsStore();
const setSumsPerPage = (value: number) => settings.setSumsPerPage(value);

const HEADERS = computed(() => createAccountingHeaders(t));

const selected = ref<number | null>(COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID);

const getYearTitle = (entry: number): string => {
  if (entry === COMPONENTS.DIALOGS.SHOW_ACCOUNTING.ALL_YEARS_ID) {
    return t("components.dialogs.showAccounting.allYears");
  }
  if (entry === DATE.UNDATED_YEAR) {
    return t("components.dialogs.showAccounting.undated");
  }
  return entry.toString();
};

const yearEntries = computed(() =>
    accountingYearIds(records.bookings.bookedYears, records.bookings.hasUndatedBookings)
        .map((id) => ({id, title: getYearTitle(id)}))
);

/** Whether the account has any sale (any year): only then is the win/loss row shown. */
const hasSales = computed(() => {
  const sellTypeId = records.bookingTypes.items.find(
      (type) => type.cRole === BOOKING_TYPE_ROLE.SELL
  )?.cID;
  return sellTypeId !== undefined &&
      records.bookings.items.some((entry) => entry.cBookingTypeID === sellTypeId);
});

/** The figures for the selection, read from the stores; `isAllYears` explains the `null` case. */
const getAccountData = (year: number | null) => {
  const bookingTypes = records.bookingTypes.items;
  if (isAllYears(year)) {
    return {
      sums: records.accounting.sumBookingsPerType,
      taxes: records.bookings.sumAllTaxes,
      fees: records.bookings.sumAllFees,
      winLoss: () => records.bookings.realizedWinLoss(bookingTypes)
    };
  }
  return {
    sums: records.accounting.sumBookingsPerTypeAndYear(year),
    taxes: records.bookings.sumTaxes(year),
    fees: records.bookings.sumFees(year),
    winLoss: () => records.bookings.realizedWinLoss(bookingTypes, year)
  };
};

/** Paginated rows (`entries`) and the rows pinned below them (`summary`); see buildAccountingRows. */
const rows = computed(() => {
  const {sums, taxes, fees, winLoss} = getAccountData(selected.value);
  return buildAccountingRows({
    sums,
    bookingTypes: records.bookingTypes.items,
    taxes,
    fees,
    winLoss: hasSales.value ? winLoss() : null,
    labels: {
      fees: t("components.dialogs.showAccounting.fees"),
      taxes: t("components.dialogs.showAccounting.taxes"),
      sum: t("components.dialogs.showAccounting.sum"),
      winLoss: t("components.dialogs.showAccounting.winLoss")
    }
  });
});

const accountEntries = computed(() => rows.value.entries);
const summaryEntries = computed(() => rows.value.summary);

defineExpose({title: t("components.dialogs.showAccounting.title")});

log("COMPONENTS DIALOGS ShowAccounting: setup");
</script>

<template>
  <v-form validate-on="submit" @submit.prevent>
    <v-select
        v-model="selected"
        :items="yearEntries"
        :label="t('components.dialogs.showAccounting.year')"
        clearable
        density="compact"
        item-title="title"
        item-value="id"
        max-width="300"
        variant="outlined"/>
    <v-card>
      <v-card-text class="pa-0 pa-sm-5">
        <v-data-table
            :headers="HEADERS"
            :hide-no-data="false"
            :hover="false"
            :items="accountEntries"
            :items-per-page="settings.sumsPerPage"
            :items-per-page-options="DIALOG_ITEMS_PER_PAGE_OPTIONS"
            :items-per-page-text="t('components.dialogs.showAccounting.itemsPerPageText')"
            :no-data-text="t('components.dialogs.showAccounting.noDataText')"
            density="compact"
            item-value="id"
            @update:items-per-page="setSumsPerPage">
          <template v-slot:[`item`]="{ item }">
            <tr class="table-row">
              <td class="d-none">{{ item.id }}</td>
              <td :class="item.nameClass">{{ item.name }}</td>
              <td :class="item.sumClass">{{ n(item.sum, "currency") }}</td>
            </tr>
          </template>
          <!--
            Pinned below the body rather than included in `:items`, so the total
            (and, for a depot account, Taxes and Fees) is on screen whichever
            page the user is on. `body.append` renders after the current page's
            rows on every page, which is exactly the wanted behavior and is why
            these are not table `items`.
          -->
          <template v-slot:[`body.append`]>
            <tr
                v-for="entry in summaryEntries"
                :key="entry.id"
                class="table-row">
              <td class="d-none">{{ entry.id }}</td>
              <td :class="entry.nameClass">{{ entry.name }}</td>
              <td :class="entry.sumClass">{{ n(entry.sum, "currency") }}</td>
            </tr>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
  </v-form>
</template>

<!--suppress CssUnusedSymbol -->
<style scoped>
/*
 * Hides only the "1-5 of 5" item-range readout in the table footer — Vuetify's
 * default `dataFooter.pageText` ("{0}-{1} of {2}" / German "{0}-{1} von {2}"),
 * not a page count. There is no prop to turn off just this piece (only
 * `hide-default-footer`, which would also remove the items-per-page selector
 * and the prev/next pagination controls this table still needs when a
 * booking-type count exceeds a page). `:deep()` is required because
 * `.v-data-table-footer__info` is rendered inside VDataTable's own child
 * component, outside this component's own template.
 */
:deep(.v-data-table-footer__info) {
  display: none;
}
</style>
