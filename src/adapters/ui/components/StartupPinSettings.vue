<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Creates, changes and removes the startup PIN on the options
 * page. This page opens without the PIN, so changing and removing ask for it.
 */
import {computed, onMounted, ref} from "vue";
import {useI18n} from "vue-i18n";

import {formatPinWait, isPin, PIN_LENGTH, type PinResult, type PinStatus} from "@/domain/startupPin";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import PinFields from "@/adapters/ui/components/PinFields.vue";

const {t} = useI18n();
const {alertAdapter, pinAdapter} = useAdapters();

/** `null` until it was read. */
const state = ref<PinStatus["state"] | null>(null);
const current = ref("");
const pin = ref("");
const repeat = ref("");
const currentError = ref("");
const isBusy = ref(false);

const isNewPinValid = computed(() => isPin(pin.value) && pin.value === repeat.value);
const canSave = computed(() => isNewPinValid.value && (state.value === "none" || isPin(current.value)));

async function refresh(): Promise<void> {
  state.value = (await pinAdapter.status()).state;
  current.value = pin.value = repeat.value = currentError.value = "";
}

/** Runs one action; `null` from it means that no PIN had to be checked. */
async function run(action: () => Promise<PinResult | null>, successKey: string): Promise<void> {
  if (isBusy.value) return;
  isBusy.value = true;
  currentError.value = "";
  try {
    const result = await action();
    if (result && !result.ok) {
      current.value = "";
      currentError.value = result.waitMs > 0
          ? t("components.lockScreen.wait", {time: formatPinWait(result.waitMs)})
          : t("components.lockScreen.wrong");
      return;
    }
    await refresh();
    await alertAdapter.feedbackSuccess(t("views.optionsIndex.startupPin.title"), t(successKey));
  } catch (err) {
    // The PIN may have been created in the app since this page read it.
    state.value = await pinAdapter.status().then((status) => status.state, () => state.value);
    await alertAdapter.feedbackError(t("views.optionsIndex.startupPin.title"), err, {});
  } finally {
    isBusy.value = false;
  }
}

async function save(): Promise<void> {
  if (!canSave.value) return;
  if (state.value === "none") {
    await run(async () => {
      await pinAdapter.create(pin.value);
      return null;
    }, "components.dialogs.createPin.success");
  } else {
    await run(() => pinAdapter.change(current.value, pin.value), "views.optionsIndex.startupPin.changed");
  }
}

async function remove(): Promise<void> {
  await run(() => pinAdapter.remove(current.value), "views.optionsIndex.startupPin.removed");
}

onMounted(async () => {
  try {
    await refresh();
  } catch (err) {
    await alertAdapter.feedbackError(t("views.optionsIndex.startupPin.title"), err, {});
  }
});

log("COMPONENTS StartupPinSettings: setup");
</script>

<template>
  <!-- A damaged PIN can only be solved on the lock screen: there is nothing to check the current one against. -->
  <v-alert v-if="state === 'damaged'" type="warning" variant="tonal">
    {{ t("components.lockScreen.damaged") }}
  </v-alert>
  <v-form v-else-if="state !== null" validate-on="blur" @submit.prevent="save">
    <v-text-field
        v-if="state === 'set'"
        v-model="current"
        :error-messages="currentError"
        :label="t('views.optionsIndex.startupPin.currentLabel')"
        :maxlength="PIN_LENGTH"
        autocomplete="off"
        density="compact"
        inputmode="numeric"
        type="password"
        variant="outlined"/>
    <PinFields v-model:pin="pin" v-model:repeat="repeat"/>
    <v-btn
        id="save-startup-pin"
        :disabled="!canSave"
        :loading="isBusy"
        class="mr-3 mb-3"
        color="primary"
        type="submit">
      {{ t(state === "none" ? "views.optionsIndex.startupPin.create" : "views.optionsIndex.startupPin.change") }}
    </v-btn>
    <v-btn
        v-if="state === 'set'"
        id="remove-startup-pin"
        :disabled="!isPin(current) || isBusy"
        class="mb-3"
        variant="outlined"
        @click="remove">
      {{ t("views.optionsIndex.startupPin.remove") }}
    </v-btn>
  </v-form>
</template>
