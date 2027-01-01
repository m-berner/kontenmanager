<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Asks for the startup PIN before the app is initialized, and
 * offers the only way in without it: deleting all data.
 */
import {computed, nextTick, onMounted, onUnmounted, ref} from "vue";
import {useI18n} from "vue-i18n";

import {formatPinWait, isPin, PIN_LENGTH} from "@/domain/startupPin";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";

const emit = defineEmits<{ unlocked: [] }>();

const {t} = useI18n();
const {alertAdapter, databaseAdapter, pinAdapter, storageAdapter} = useAdapters();

const pin = ref("");
const pinField = ref<{ focus: () => void } | null>(null);
const message = ref("");
const isDamaged = ref(false);
const isChecking = ref(false);

const waitUntil = ref(0);
const now = ref(Date.now());
const waitMs = computed(() => Math.max(0, waitUntil.value - now.value));
let timer: ReturnType<typeof setInterval> | undefined;

const errorText = computed(() => waitMs.value > 0
    ? t("components.lockScreen.wait", {time: formatPinWait(waitMs.value)})
    : message.value);

async function focusPin(): Promise<void> {
  await nextTick();
  pinField.value?.focus();
}

function stopTimer(): void {
  clearInterval(timer);
  timer = undefined;
}

function startWait(ms: number): void {
  stopTimer();
  now.value = Date.now();
  waitUntil.value = now.value + ms;
  if (ms <= 0) return;
  timer = setInterval(() => {
    now.value = Date.now();
    if (waitMs.value > 0) return;
    stopTimer();
    message.value = "";
    void focusPin();
  }, 1000);
}

/** Checks as soon as the last digit is there, without a button. */
async function onInput(value: string): Promise<void> {
  pin.value = value;
  if (value !== "") message.value = "";
  if (value.length < PIN_LENGTH || isChecking.value) return;
  if (!isPin(value)) {
    message.value = t("validators.pinRules.format");
    return;
  }

  isChecking.value = true;
  try {
    const result = await pinAdapter.verify(value);
    if (result.ok) {
      emit("unlocked");
      return;
    }
    message.value = t("components.lockScreen.wrong");
    startWait(result.waitMs);
  } catch (err) {
    await alertAdapter.feedbackError(t("views.optionsIndex.startupPin.title"), err, {});
  } finally {
    isChecking.value = false;
    pin.value = "";
  }
  await focusPin();
}

const isForgotten = ref(false);
const typedWord = ref("");
const isDeleting = ref(false);
const deleteWord = computed(() => t("components.lockScreen.deleteWord"));
const canDelete = computed(() => typedWord.value.trim().toUpperCase() === deleteWord.value);

function closeForgotten(): void {
  isForgotten.value = false;
  typedWord.value = "";
  void focusPin();
}

/** Deletes the PIN last: if anything fails before, the app is still locked. */
async function deleteAll(): Promise<void> {
  if (!canDelete.value || isDeleting.value) return;
  isDeleting.value = true;
  try {
    const storage = storageAdapter();
    await databaseAdapter.deleteDatabase();
    await storage.clearStorage();
    await storage.installStorageLocal();
    window.location.reload();
  } catch (err) {
    await alertAdapter.feedbackError(t("components.lockScreen.deleteFailed"), err, {});
  } finally {
    isDeleting.value = false;
  }
}

onMounted(async () => {
  try {
    const status = await pinAdapter.status();
    isDamaged.value = status.state === "damaged";
    startWait(status.waitMs);
  } catch (err) {
    log("COMPONENTS LockScreen: reading the PIN status failed", err, "warn");
  }
  await focusPin();
});

onUnmounted(stopTimer);

log("COMPONENTS LockScreen: setup");
</script>

<template>
  <v-main>
    <v-container class="d-flex align-center justify-center" style="min-height: 100vh">
      <v-card class="pa-4" max-width="420" width="100%">
        <v-card-title class="text-center">KontenManager</v-card-title>
        <v-card-text v-if="!isForgotten">
          <v-alert v-if="isDamaged" type="warning" variant="tonal">
            {{ t("components.lockScreen.damaged") }}
          </v-alert>
          <!-- Read-only while checking, not disabled: a disabled field loses the focus and closes the keyboard of a phone. -->
          <v-text-field
              v-else
              id="startup-pin"
              ref="pinField"
              :disabled="waitMs > 0"
              :error-messages="errorText"
              :label="t('components.lockScreen.pinLabel')"
              :loading="isChecking"
              :maxlength="PIN_LENGTH"
              :model-value="pin"
              :readonly="isChecking"
              autocomplete="off"
              inputmode="numeric"
              type="password"
              variant="outlined"
              @update:model-value="onInput"/>
          <v-btn id="startup-pin-forgotten" class="mt-2" variant="text" @click="isForgotten = true">
            {{ t("components.lockScreen.forgotten") }}
          </v-btn>
        </v-card-text>
        <v-card-text v-else>
          <v-form @submit.prevent="deleteAll">
            <v-alert class="mb-4" type="warning" variant="tonal">
              {{ t("components.lockScreen.forgottenMessage") }}
            </v-alert>
            <v-text-field
                v-model="typedWord"
                :label="t('components.lockScreen.deleteLabel', {word: deleteWord})"
                autocomplete="off"
                variant="outlined"/>
            <v-btn
                id="delete-all-data"
                :disabled="!canDelete"
                :loading="isDeleting"
                class="mr-3 mb-3"
                color="error"
                type="submit">
              {{ t("components.lockScreen.delete") }}
            </v-btn>
            <v-btn :disabled="isDeleting" class="mb-3" variant="outlined" @click="closeForgotten">
              {{ t("components.lockScreen.cancel") }}
            </v-btn>
          </v-form>
        </v-card-text>
      </v-card>
    </v-container>
  </v-main>
</template>
