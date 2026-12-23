<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {storeToRefs} from "pinia";
import {onBeforeMount, ref} from "vue";
import {useI18n} from "vue-i18n";

import {toRecordsPort} from "@/app/usecases/portAdapters";
import {addStockUsecase} from "@/app/usecases/stocks";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import BaseDialogForm from "@/adapters/ui/components/dialogs/forms/BaseDialogForm.vue";
import StockForm from "@/adapters/ui/components/dialogs/forms/StockForm.vue";
import {refreshStockQuote} from "@/adapters/ui/composables/stockQuoteRefresh";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {createStockFormManager, provideStockFormManager} from "@/adapters/ui/composables/useForms";
import {useOnlineStockData} from "@/adapters/ui/composables/useOnlineStockData";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {t} = useI18n();
const {activeAccountId} = storeToRefs(useSettingsStore());
const runtime = useRuntimeStore();
const records = useRecordsStore();
const {databaseAdapter, browserAdapter, alertAdapter, repositories} = useAdapters();
const {refreshOnlineData} = useOnlineStockData(t);
const stockForm = createStockFormManager();
provideStockFormManager(stockForm);
const {mapStockFormToDb, reset} = stockForm;
const {submitGuard, isLoading} = useDialogGuards(t);
const baseDialogRef = ref<typeof BaseDialogForm | null>(null);

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS AddStock: onClickOk");

  await submitGuard({
    formRef: baseDialogRef.value?.formRef,
    isConnected: databaseAdapter.isConnected(),
    connectionErrorMessage: browserAdapter.getMessage("xx_db_connection_err"),
    showSystemNotification: alertAdapter.feedbackInfo,
    errorContext: "ADD_STOCK",
    errorTitle: t("components.dialogs.onClickOk"),
    operation: async () => {
      const stockData = mapStockFormToDb(activeAccountId.value);

      const res = await addStockUsecase(
          {
            repositories,
            records: toRecordsPort(records),
            runtime,
            stocksPage: runtime.stocksPage
          },
          {stockData}
      );

      await alertAdapter.feedbackSuccess(
          t("components.dialogs.addStock.title"),
          t("components.dialogs.addStock.messages.success")
      );
      reset();

      // addStockUsecase has already cleared every quote's freshness marker; fetch the new stock's
      // quote now rather than on the next visit. The stock is named by id, so it is fetched wherever
      // it landed; `res.page` is the page being VIEWED and only matters if no ids were given.
      //
      // Outside the add itself: the write is committed and reported by now, so a provider timeout must
      // not show up as a failed add. `refreshStockQuote` never throws, and brackets the fetch with
      // both loading flags.
      await refreshStockQuote(
          {runtime, refreshOnlineData},
          res.page,
          res.id,
          "COMPONENTS DIALOGS AddStock"
      );
    }
  });
};

defineExpose({onClickOk, title: t("components.dialogs.addStock.title"), isLoading: () => isLoading.value});

onBeforeMount(() => {
  log("COMPONENTS DIALOGS AddStock: onBeforeMount");
  reset();
});

log("COMPONENTS DIALOGS AddStock: setup");
</script>

<template>
  <BaseDialogForm ref="baseDialogRef" :is-loading="isLoading" @submit="onClickOk">
    <StockForm :isUpdate="false"/>
  </BaseDialogForm>
</template>
