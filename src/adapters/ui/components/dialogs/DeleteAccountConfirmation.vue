<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {useI18n} from "vue-i18n";

import {deleteActiveAccountUsecase, restoreAccountUsecase} from "@/app/usecases/accounts";
import {toRecordsPort, toSettingsPort} from "@/app/usecases/portAdapters";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useDialogGuards} from "@/adapters/ui/composables/useDialogGuards";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {useUndoStore} from "@/adapters/ui/stores/undo";

const {t} = useI18n();
const {databaseAdapter, alertAdapter, storageAdapter} = useAdapters();
const {setStorage} = storageAdapter();
const settings = useSettingsStore();
const runtime = useRuntimeStore();
const records = useRecordsStore();
const undo = useUndoStore();
const {isLoading, submitGuard} = useDialogGuards(t);

const onClickOk = async (): Promise<void> => {
  log("COMPONENTS DIALOGS DeleteAccountConfirmation: onClickOk");

  await submitGuard({
    // no fillable form — a confirmation. Declared explicitly: submitGuard's
    // validation gate is fail-closed.
    skipValidation: true,
    isConnected: databaseAdapter.isConnected(),
    connectionErrorMessage: t("components.dialogs.deleteAccountConfirmation.messages.dbNotConnected"),
    showSystemNotification: alertAdapter.feedbackInfo,
    errorTitle: t("components.dialogs.deleteAccountConfirmation.title"),
    errorContext: "DELETE_ACCOUNT",
    operation: async () => {
      // Checked inside submitGuard, at operation time and behind its reentrancy
      // guard, like the other dialogs. Without it OK would run
      // deleteActiveAccountUsecase against the no-account sentinel, delete
      // nothing, and report success.
      if (!records.hasActiveAccount) {
        await alertAdapter.feedbackInfo(
            t("components.dialogs.deleteAccountConfirmation.title"),
            t("views.headerBar.messages.noAccount")
        );
        return;
      }

      const deps = {
        databaseAdapter,
        records: toRecordsPort(records),
        settings: toSettingsPort(settings),
        runtime,
        setStorage
      };
      // Resolved now: the undo runs after this dialog has closed.
      const initMessages = {
        title: t("mixed.smImportOnly.title"),
        message: t("mixed.smImportOnly.message")
      };
      const {deleted} = await deleteActiveAccountUsecase(deps, {initMessages});

      // The undo toast is the only success message: a modal alert would cover the Undo button.
      undo.offer(
          t("components.dialogs.deleteAccountConfirmation.messages.success"),
          async () => {
            await restoreAccountUsecase(
                {...deps, atomicImport: databaseAdapter.atomicImport},
                {deleted, initMessages}
            );
          }
      );
    }
  });
};

defineExpose({
  onClickOk,
  title: t("components.dialogs.deleteAccountConfirmation.title"),
  isLoading: () => isLoading.value
});

log("COMPONENTS DIALOGS DeleteAccountConfirmation: setup");
</script>

<template>
  <!-- Gated on `hasActiveAccount`, the same predicate `onClickOk` uses, not on `accounts.items.length
       === 0`: accounts can exist while none is active, and the dialog must not ask for a confirmation
       that then leads nowhere. -->
  <v-alert v-if="!records.hasActiveAccount">{{
      t("views.headerBar.messages.noAccount")
    }}
  </v-alert>
  <v-alert v-else type="warning">{{
      t("components.dialogs.deleteAccountConfirmation.messages.confirm")
    }}
  </v-alert>
  <!-- One-way and persistent on purpose. With v-model, Esc or a scrim click let
       VOverlay write isLoading = false mid-operation, re-enabling OK and defeating
       submitGuard's re-entry check (e.g. a second Delete Account run deleting the
       next account). One-way alone is not enough: Vuetify treats a model without an
       update listener as uncontrolled, so Esc still hid the spinner and unblocked
       the fields underneath while the operation kept running; persistent stops that. -->
  <v-overlay :model-value="isLoading" class="align-center justify-center" contained persistent>
    <v-progress-circular color="primary" indeterminate size="64"/>
  </v-overlay>
</template>
