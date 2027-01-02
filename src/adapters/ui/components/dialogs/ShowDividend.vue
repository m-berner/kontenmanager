<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {storeToRefs} from "pinia";
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {createDividendHeaders, DIALOG_ITEMS_PER_PAGE_OPTIONS} from "@/domain/constants";
import {isValidISODate, log, utcDate} from "@/domain/utils/utils";

import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {d, n, t} = useI18n();
const settings = useSettingsStore();
const setDividendsPerPage = (value: number) =>
    settings.setDividendsPerPage(value);
const {activeId} = storeToRefs(useRuntimeStore());
const records = useRecordsStore();

const HEADERS = computed(() => createDividendHeaders(t));

defineExpose({title: t("components.dialogs.showDividend.title")});

log("COMPONENTS DIALOGS ShowDividend: setup");
</script>

<template>
  <v-form validate-on="submit" @submit.prevent>
    <v-card>
      <v-card-text class="pa-0 pa-sm-5">
        <v-data-table
            :headers="HEADERS"
            :hide-no-data="false"
            :hover="false"
            :items="records.bookings.dividendsByStockId(activeId, records.bookingTypes.items)"
            :items-per-page="settings.dividendsPerPage"
            :items-per-page-options="DIALOG_ITEMS_PER_PAGE_OPTIONS"
            :items-per-page-text="t('components.dialogs.showDividend.itemsPerPageText')"
            :no-data-text="t('components.dialogs.showDividend.noDataText')"
            density="compact"
            item-value="id"
            @update:items-per-page="setDividendsPerPage">
          <template v-slot:[`item`]="{ item }">
            <tr class="table-row">
              <td class="d-none">{{ item.id }}</td>
              <!-- `item.year` is the booking's raw cExDate string, which is "" when an imported dividend
                   has no ex-date. d() THROWS for a string that isn't an ISO date, and
                   Intl.DateTimeFormat.format() throws for an Invalid Date too, which would take the
                   whole dialog out. So guard first, then hand d() a real Date. -->
              <td>
                <template v-if="isValidISODate(item.exDate)">
                  {{ d(utcDate(item.exDate), "short") }}
                </template>
              </td>
              <td :class="{'color-red': item.sum < 0}">{{ n(item.sum, "currency") }}</td>
            </tr>
          </template>
        </v-data-table>
      </v-card-text>
    </v-card>
  </v-form>
</template>
