<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview The "deleted — Undo" toast shown after a booking, company or
 * account is deleted (W4 in ISSUES.md). The offer, its expiry and the
 * once-only rule live in `stores/undo.ts`; this component only shows it and
 * runs the restore.
 *
 * A snackbar rather than an `AlertOverlay` alert on purpose: that overlay is
 * modal, so its scrim would cover the very page the user is checking, and
 * it would sit on top of the Undo button.
 */
import {ref, watch} from "vue";
import {useI18n} from "vue-i18n";

import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useUndoStore} from "@/adapters/ui/stores/undo";

const {t} = useI18n();
const {alertAdapter} = useAdapters();
const undo = useUndoStore();

/**
 * Keeps the last message while the snackbar runs its leave transition; the
 * store clears `current` at once (same reason as `AlertOverlay`'s cache).
 */
const renderedMessage = ref("");
watch(
    () => undo.current,
    (next) => {
      if (next) renderedMessage.value = next.message;
    },
    {immediate: true}
);

const onUndo = async (): Promise<void> => {
  const restore = undo.take();
  if (!restore) return;
  try {
    await restore();
  } catch (err) {
    await alertAdapter.feedbackError(t("components.undoSnackbar.title"), err, {data: {context: "UNDO"}});
  }
};

log("COMPONENTS UndoSnackbar: setup");
</script>

<template>
  <v-snackbar
      id="undo-snackbar"
      :model-value="undo.current !== null"
      :timeout="-1"
      location="bottom">
    {{ renderedMessage }}
    <template #actions>
      <v-btn id="undo-delete" color="primary" variant="text" @click="onUndo">
        {{ t("components.undoSnackbar.undo") }}
      </v-btn>
      <v-btn
          :aria-label="t('components.undoSnackbar.close')"
          density="compact"
          icon="$close"
          variant="text"
          @click="undo.dismiss()"/>
    </template>
  </v-snackbar>
</template>
