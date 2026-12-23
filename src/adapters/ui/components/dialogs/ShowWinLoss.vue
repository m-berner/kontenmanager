<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Read-only per-company win/loss overview: one row per SELL
 * booking with its realized price gain (FIFO), plus the total. The sibling of
 * ShowDividend.vue, opened from the same CompanyContent row menu.
 */
import {storeToRefs} from "pinia";
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {createWinLossHeaders, DIALOG_ITEMS_PER_PAGE_OPTIONS} from "@/domain/constants";
import {isValidISODate, log, round2, utcDate, winLossClass} from "@/domain/utils/utils";

import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {d, n, t} = useI18n();
const settings = useSettingsStore();
const setWinLossPerPage = (value: number) => settings.setWinLossPerPage(value);
const {activeId} = storeToRefs(useRuntimeStore());
const records = useRecordsStore();

const HEADERS = computed(() => createWinLossHeaders(t));

const entries = computed(() =>
    records.bookings.winLossByStockId(activeId.value, records.bookingTypes.items)
);

/**
 * Sum over every sale whose cost basis is known. A sale with an unknown cost
 * (`winLoss === null`) is left out rather than counted as zero; such rows are
 * labeled in the table, so the total does not silently claim to cover them.
 */
const total = computed(() =>
    round2(entries.value.reduce((acc, entry) => acc + (entry.winLoss ?? 0), 0))
);

defineExpose({title: t("components.dialogs.showWinLoss.title")});

log("COMPONENTS DIALOGS ShowWinLoss: setup");
</script>

<template>
  <v-form validate-on="submit" @submit.prevent>
    <v-card>
      <v-card-text class="pa-0 pa-sm-5">
        <v-data-table
            :headers="HEADERS"
            :hide-no-data="false"
            :hover="false"
            :items="entries"
            :items-per-page="settings.winLossPerPage"
            :items-per-page-options="DIALOG_ITEMS_PER_PAGE_OPTIONS"
            :items-per-page-text="t('components.dialogs.showWinLoss.itemsPerPageText')"
            :no-data-text="t('components.dialogs.showWinLoss.noDataText')"
            density="compact"
            item-value="id"
            @update:items-per-page="setWinLossPerPage">
          <template v-slot:[`item`]="{ item }">
            <tr class="table-row">
              <td class="d-none">{{ item.id }}</td>
              <!-- Same guard as ShowDividend.vue's ex-date cell: d() throws on an invalid date. -->
              <td>
                <template v-if="isValidISODate(item.bookDate)">
                  {{ d(utcDate(item.bookDate), "short") }}
                </template>
              </td>
              <td>{{ n(item.count) }}</td>
              <td>{{ n(item.proceeds, "currency") }}</td>
              <td>
                <span v-if="item.winLoss !== null" :class="winLossClass(item.winLoss)">
                  {{ n(item.winLoss, "currency") }}
                </span>
                <span v-else class="text-medium-emphasis">
                  {{ t("components.dialogs.showWinLoss.unknownCost") }}
                </span>
              </td>
            </tr>
          </template>
          <template v-if="entries.length > 0" v-slot:[`body.append`]>
            <tr class="table-row">
              <td class="font-weight-bold" colspan="3">
                {{ t("components.dialogs.showWinLoss.total") }}
              </td>
              <td>
                <span id="win-loss-total" :class="winLossClass(total)">
                  {{ n(total, "currency") }}
                </span>
              </td>
            </tr>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
  </v-form>
</template>
