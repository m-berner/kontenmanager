<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Dialog that exports the current database into a JSON backup.
 * Coordinates with the database service and provides user feedback via alerts
 * and notices. Closes itself via the dialog hub on success or cancel.
 */
import {useI18n} from "vue-i18n";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useExportDatabaseDialogController} from "@/adapters/ui/composables/useExportDialog";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {t} = useI18n();
const {isLoading, submitGuard} = useDialogGuards(t);
const runtime = useRuntimeStore();
const settings = useSettingsStore();
const {browserAdapter, alertAdapter, importExportAdapter, databaseAdapter} = useAdapters();

const {dialogText, run} = useExportDatabaseDialogController({
  t,
  runtime,
  services: {browserAdapter, alertAdapter, importExportAdapter, databaseAdapter},
  // Feeds the backup reminder (see isBackupReminderDue).
  recordExport: () => settings.setLastExport(Date.now())
});

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS ExportDatabase: onClickOk");

  await submitGuard({
    // no fillable form — the dialog is a confirm-and-write flow.
    // Declared explicitly because submitGuard's validation gate is
    // fail-closed: omitting formRef no longer means "skip validation", so an
    // accidental undefined cannot pass for a deliberate omission.
    skipValidation: true,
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
  <v-form validate-on="submit" @submit.prevent>
    <v-card>
      <v-card-text class="pa-5">
        <v-textarea
            :disabled="true"
            :model-value="dialogText"
            variant="outlined"/>
      </v-card-text>
    </v-card>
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
