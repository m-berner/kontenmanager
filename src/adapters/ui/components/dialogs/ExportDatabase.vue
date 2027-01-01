<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Dialog that exports the current database into a JSON backup,
 * encrypted with a password if the user wants that.
 * Coordinates with the database service and provides user feedback via alerts
 * and notices. Closes itself via the dialog hub on success or cancel.
 */
import {ref} from "vue";
import {useI18n} from "vue-i18n";

import {isBackupPasswordLongEnough, MIN_BACKUP_PASSWORD_LENGTH} from "@/domain/importExport/encryptedBackup";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import BaseDialogForm from "@/adapters/ui/components/dialogs/forms/BaseDialogForm.vue";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useExportDatabaseDialogController} from "@/adapters/ui/composables/useExportDialog";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {createRule} from "@/adapters/ui/validationAdapter";

const {t} = useI18n();
const {isLoading, submitGuard} = useDialogGuards(t);
const runtime = useRuntimeStore();
const settings = useSettingsStore();
const {browserAdapter, alertAdapter, importExportAdapter, databaseAdapter} = useAdapters();

const baseDialogRef = ref<typeof BaseDialogForm | null>(null);

const {dialogText, encrypt, password, passwordRepeat, run} = useExportDatabaseDialogController({
  t,
  runtime,
  services: {browserAdapter, alertAdapter, importExportAdapter, databaseAdapter},
  getSettings: () => settings.snapshot(),
  // Feeds the backup reminder (see isBackupReminderDue).
  recordExport: () => settings.setLastExport(Date.now())
});

const passwordRules = [
  createRule(
      isBackupPasswordLongEnough,
      t("validators.backupPasswordRules.length", {min: MIN_BACKUP_PASSWORD_LENGTH})
  )
];
const passwordRepeatRules = [
  createRule((value) => value === password.value, t("validators.backupPasswordRules.repeat"))
];

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS ExportDatabase: onClickOk");

  await submitGuard({
    formRef: baseDialogRef.value?.formRef,
    showSystemNotification: alertAdapter.feedbackInfo,
    errorTitle: t("components.dialogs.exportDatabase.title"),
    errorContext: "EXPORT_DATABASE",
    operation: async () => {
      await run();
    }
  });
};

defineExpose({
  onClickOk,
  title: t("components.dialogs.exportDatabase.title"),
  isLoading: () => isLoading.value
});

log("COMPONENTS DIALOGS ExportDatabase: setup");
</script>

<template>
  <BaseDialogForm ref="baseDialogRef" :is-loading="isLoading" @submit="onClickOk">
    <v-card>
      <v-card-text class="pa-5">
        <v-textarea
            :disabled="true"
            :model-value="dialogText"
            variant="outlined"/>
        <v-checkbox
            v-model="encrypt"
            :label="t('components.dialogs.exportDatabase.encryptLabel')"
            density="compact"
            hide-details/>
        <template v-if="encrypt">
          <v-alert class="my-4" type="warning" variant="tonal">
            {{ t("components.dialogs.exportDatabase.passwordWarning") }}
          </v-alert>
          <v-text-field
              v-model="password"
              :label="t('components.dialogs.exportDatabase.passwordLabel')"
              :rules="passwordRules"
              autocomplete="new-password"
              density="compact"
              type="password"
              variant="outlined"/>
          <v-text-field
              v-model="passwordRepeat"
              :label="t('components.dialogs.exportDatabase.passwordRepeatLabel')"
              :rules="passwordRepeatRules"
              autocomplete="new-password"
              density="compact"
              type="password"
              variant="outlined"/>
        </template>
      </v-card-text>
    </v-card>
  </BaseDialogForm>
</template>
