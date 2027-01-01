<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Dialog that creates the startup PIN, opened by the question at
 * startup (AppIndex.vue). Changing and removing it is on the options page.
 */
import {ref} from "vue";
import {useI18n} from "vue-i18n";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import BaseDialogForm from "@/adapters/ui/components/dialogs/forms/BaseDialogForm.vue";
import PinFields from "@/adapters/ui/components/PinFields.vue";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

const {t} = useI18n();
const {isLoading, submitGuard} = useDialogGuards(t);
const runtime = useRuntimeStore();
const {alertAdapter, pinAdapter} = useAdapters();

const baseDialogRef = ref<typeof BaseDialogForm | null>(null);
const pin = ref("");
const repeat = ref("");

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS CreatePin: onClickOk");

  await submitGuard({
    formRef: baseDialogRef.value?.formRef,
    showSystemNotification: alertAdapter.feedbackInfo,
    errorTitle: t("components.dialogs.createPin.title"),
    errorContext: "CREATE_PIN",
    operation: async () => {
      await pinAdapter.create(pin.value);
      runtime.resetTeleport();
      await alertAdapter.feedbackSuccess(
          t("components.dialogs.createPin.title"),
          t("components.dialogs.createPin.success")
      );
    }
  });
};

defineExpose({
  onClickOk,
  title: t("components.dialogs.createPin.title"),
  isLoading: () => isLoading.value
});

log("COMPONENTS DIALOGS CreatePin: setup");
</script>

<template>
  <BaseDialogForm ref="baseDialogRef" :is-loading="isLoading" @submit="onClickOk">
    <PinFields v-model:pin="pin" v-model:repeat="repeat"/>
  </BaseDialogForm>
</template>
