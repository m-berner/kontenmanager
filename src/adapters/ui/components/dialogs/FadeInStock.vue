<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {computed, onBeforeMount, ref} from "vue";
import {useI18n} from "vue-i18n";

import {toRecordsPort} from "@/app/usecases/portAdapters";
import {updateStockUsecase} from "@/app/usecases/stocks";

import type {StockItem} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {refreshStockQuote} from "@/adapters/ui/composables/stockQuoteRefresh";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

const {t} = useI18n();
const {isLoading, submitGuard} = useDialogGuards(t);
const {refreshOnlineData} = useOnlineStockData(t);
const runtime = useRuntimeStore();
const records = useRecordsStore();
const {databaseAdapter, browserAdapter, alertAdapter, repositories} = useAdapters();

const selected = ref<StockItem | null>(null);
const sortedPassiveStocks = computed<Array<StockItem>>(() =>
    [...records.stocks.passive].sort((a, b) => a.cCompany.localeCompare(b.cCompany))
);

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS FadeInStock: onClickOk");

  await submitGuard({
    // no fillable form — a single selector, checked inside the operation.
    // Declared explicitly: submitGuard's validation gate is fail-closed.
    skipValidation: true,
    isConnected: databaseAdapter.isConnected(),
    connectionErrorMessage: browserAdapter.getMessage("xx_db_connection_err"),
    showSystemNotification: alertAdapter.feedbackInfo,
    errorTitle: t("components.dialogs.fadeInStock.title"),
    errorContext: "FADE_IN_STOCK",
    operation: async () => {
      // Moved inside submitGuard, following DeleteBookingType's fix: as a
      // pre-check this sat outside the isLoading reentrancy guard, and reading
      // the selection here rather than at click time is what makes the
      // non-null assertion below sound rather than merely true-in-practice.
      if (!selected.value) {
        await alertAdapter.feedbackInfo(t("components.dialogs.fadeInStock.title"), browserAdapter.getMessage("xx_db_no_selected"));
        return;
      }

      // Build a fresh object instead of mutating `selected.value` in place: with return-object,
      // v-model is bound directly to the live store record (records.stocks.passive doesn't clone).
      // Writing to it here would show the stock as active before the DB write below has even started,
      // and leave it so if that write fails. The store is updated only after the save succeeds, as in
      // UpdateStock.vue.
      const stock = {...selected.value!, cFadeOut: 0};

      await updateStockUsecase(
          {repositories, records: toRecordsPort(records), runtime},
          {stock}
      );
      await alertAdapter.feedbackInfo(t("components.dialogs.fadeInStock.title"), browserAdapter.getMessage("xx_db_fade_in"));

      // The table loads only the rows it shows. A held stock that lands on another page would stay
      // without a quote, and out of the depot total.
      await refreshStockQuote(
          {runtime, refreshOnlineData},
          runtime.stocksPage,
          stock.cID as number,
          "COMPONENTS DIALOGS FadeInStock"
      );
    }
  });
};

defineExpose({onClickOk, title: t("components.dialogs.fadeInStock.title"), isLoading: () => isLoading.value});

onBeforeMount(() => {
  log("COMPONENTS DIALOGS FadeInStock: onBeforeMount");
  selected.value = null;
});

log("COMPONENTS DIALOGS FadeInStock: setup");
</script>

<template>
  <v-form validate-on="submit" v-on:submit.prevent>
    <v-card-text class="pa-5">
      <v-select
          v-model="selected"
          density="compact"
          item-title="cCompany"
          item-value="cID"
          v-bind:clearable="true"
          v-bind:items="sortedPassiveStocks"
          v-bind:label="t('components.dialogs.fadeInStock.selectLabel')"
          v-bind:return-object="true"
          variant="outlined"/>
    </v-card-text>
    <!-- One-way and persistent on purpose. With v-model, Esc or a scrim click let
         VOverlay write isLoading = false mid-operation, re-enabling OK and defeating
         submitGuard's re-entry check (e.g. a second Delete Account run deleting the
         next account). One-way alone is not enough: Vuetify treats a model without an
         update listener as uncontrolled, so Esc still hid the spinner and unblocked
         the fields underneath while the operation kept running; persistent stops that. -->
    <v-overlay
        :model-value="isLoading"
        class="align-center justify-center"
        contained
        persistent>
      <v-progress-circular color="primary" indeterminate size="64"/>
    </v-overlay>
  </v-form>
</template>
