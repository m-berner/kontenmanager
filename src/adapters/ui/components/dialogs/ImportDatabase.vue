<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Dialog that imports a JSON backup into IndexedDB.
 * Asks for the password if the backup is encrypted. Validates the file, runs integrity checks, executes an atomic import, and
 * reports results via the alert overlay. Offers creating defaults when needed.
 */
import {useI18n} from "vue-i18n";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import BaseDialogForm from "@/adapters/ui/components/dialogs/forms/BaseDialogForm.vue";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useImportDatabaseDialogController} from "@/adapters/ui/composables/useImportDialog";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useUndoStore} from "@/adapters/ui/stores/undo";

const {t} = useI18n();
const {browserAdapter, alertAdapter, storageAdapter, importExportAdapter, databaseAdapter, fetchAdapter} =
    useAdapters();
const {isLoading, submitGuard} = useDialogGuards(t);
const runtime = useRuntimeStore();
const settings = useSettingsStore();
const records = useRecordsStore();
const undo = useUndoStore();

const {
  files,
  fileInputKey,
  isFileSelected,
  isEncrypted,
  password,
  onChange,
  runImport
} = useImportDatabaseDialogController({
  t,
  runtime,
  settings,
  records,
  services: {browserAdapter, alertAdapter, storageAdapter, importExportAdapter, databaseAdapter, fetchAdapter},
  applySettings: (values) => settings.restore(values),
  onBeforeWrite: () => undo.dismiss()
});

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS ImportDatabase: onClickOk");

  await submitGuard({
    // no rules to check — a missing file is reported below, a missing or wrong
    // password by the import. Declared explicitly: submitGuard's validation
    // gate is fail-closed.
    skipValidation: true,
    showSystemNotification: alertAdapter.feedbackInfo,
    errorTitle: t("components.dialogs.importDatabase.title"),
    errorContext: "IMPORT_DATABASE",
    operation: async () => {
      // Inside submitGuard, so the isLoading reentrancy guard covers it and the file selection is read
      // when the operation runs, not when OK was clicked.
      if (!isFileSelected.value) {
        await alertAdapter.feedbackInfo(
            t("components.dialogs.importDatabase.title"),
            browserAdapter.getMessage("xx_db_no_file")
        );
        return;
      }

      await runImport();
    }
  });
};

defineExpose({
  onClickOk,
  title: t("components.dialogs.importDatabase.title"),
  isLoading: () => isLoading.value
});

log("COMPONENTS DIALOGS ImportDatabase: setup");
</script>

<template>
  <BaseDialogForm :is-loading="isLoading" @submit="onClickOk">
    <v-card-text class="pa-5">
      <v-text-field
          :label="t('components.dialogs.importDatabase.messageDelete')"
          readonly
          variant="plain"/>
      <v-file-input
          :key="fileInputKey"
          v-model="files"
          :clearable="true"
          :label="t('components.dialogs.importDatabase.fileLabel')"
          :show-size="true"
          accept=".json"
          prepend-icon="$fileUpload"
          variant="outlined"
          @update:model-value="onChange"/>
      <v-text-field
          v-if="isEncrypted"
          v-model="password"
          :label="t('components.dialogs.importDatabase.passwordLabel')"
          autocomplete="off"
          type="password"
          variant="outlined"/>
    </v-card-text>
  </BaseDialogForm>
</template>
