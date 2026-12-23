<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Base dialog form wrapper component that provides:
 * - Loading overlay
 * - Error boundary for dialog failures
 * - Consistent structure for all dialog forms
 */
import {nextTick, onErrorCaptured, ref, watch} from "vue";
import {useI18n} from "vue-i18n";

import type {FormContract} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useAlertsStore} from "@/adapters/ui/stores/alerts";

const props = defineProps<{ isLoading?: boolean }>();
/** Enter was pressed in a field: run the same function as the OK button. */
const emit = defineEmits<{ submit: [] }>();

const {t} = useI18n();
const {alertAdapter} = useAdapters();
const formRef = ref<FormContract | null>(null);
const hasError = ref(false);
const alerts = useAlertsStore();

// Error boundary for dialog component failures
onErrorCaptured((err, _instance, info) => {
  log("COMPONENTS DIALOGS FORMS BaseDialogForm: Error captured", {err, info}, "error");
  hasError.value = true;
  void alertAdapter.feedbackError(t("components.dialogs.forms.baseDialogForm.errorTitle"), err, {data: info});
  return false; // Prevent error from propagating
});

/** The field that gets the focus back once the save flow has ended. */
let returnFocusTo: HTMLElement | null = null;

const onSubmit = (): void => {
  // The focus stays in the form behind a message, so without this a second
  // Enter would save again or pile up warnings.
  if (props.isLoading || alerts.showOverlay || alerts.showConfirmation) return;

  // Leave the field first, as a click on OK does: CurrencyInput takes over a
  // typed amount only on blur, so Enter would otherwise save the old one.
  const field = document.activeElement;
  if (field instanceof HTMLElement) {
    returnFocusTo = field;
    field.blur();
  }
  emit("submit");
};

/** After a save that keeps the dialog open: continue in the first field. */
const focusFirstField = (): void => {
  const form = (formRef.value as unknown as { $el?: HTMLElement } | null)?.$el;
  returnFocusTo = form?.querySelector<HTMLElement>("input:not([disabled])") ?? null;
};

// Only once the flow has ended: a currency field focused earlier would keep
// its old text through the dialog's reset and write it back on the next blur.
watch(() => props.isLoading, async (loading) => {
  if (loading) return;
  await nextTick();
  if (returnFocusTo?.isConnected) returnFocusTo.focus();
  returnFocusTo = null;
});

defineExpose({formRef, focusFirstField});

log("COMPONENTS DIALOGS FORMS BaseDialogForm: setup");
</script>

<template>
  <v-form ref="formRef" validate-on="submit" @submit.prevent="onSubmit">
    <template v-if="!hasError">
      <slot/>
    </template>
    <template v-else>
      <v-alert class="ma-4" type="error" variant="tonal">
        {{ t("components.dialogs.forms.baseDialogForm.loadError") }}
      </v-alert>
      <!--
        Keeps the form permanently invalid while the error boundary is showing.
        The slot is replaced by the alert above, so the v-form has no registered
        fields left and validate() would resolve {valid: true} — submitGuard
        would then run operation() against a form the user was never able to
        fill in. An always-failing hidden input is the least invasive way to
        block that without plumbing a new flag through every dialog and
        DialogPort's OK button.
      -->
      <v-input
          :model-value="null"
          :rules="[() => t('components.dialogs.forms.baseDialogForm.loadError')]"
          class="d-none"
          hide-details/>
    </template>
    <!-- Makes Enter work: browsers submit a form with several fields only if it
         has a submit button. The visible OK button is outside, in DialogPort. -->
    <button :disabled="props.isLoading" hidden type="submit"/>
    <!-- persistent: a one-way model is uncontrolled in Vuetify, so without it Esc
         or a scrim click hid the spinner mid-save and unblocked the form. -->
    <v-overlay
        :model-value="props.isLoading ?? false"
        class="align-center justify-center"
        contained
        persistent>
      <v-progress-circular color="primary" indeterminate size="64"/>
    </v-overlay>
  </v-form>
</template>
