<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview The two fields for a new startup PIN, with what the PIN does
 * and does not protect. Used by the create dialog and by the options page.
 */
import {useI18n} from "vue-i18n";

import {isPin, PIN_LENGTH} from "@/domain/startupPin";
import {log} from "@/domain/utils/utils";

import {createRule} from "@/adapters/ui/validationAdapter";

const pin = defineModel<string>("pin", {required: true});
const repeat = defineModel<string>("repeat", {required: true});

const {t} = useI18n();

const pinRules = [createRule(isPin, t("validators.pinRules.format"))];
const repeatRules = [createRule((value) => value === pin.value, t("validators.pinRules.repeat"))];

log("COMPONENTS PinFields: setup");
</script>

<template>
  <v-alert class="mb-4" type="info" variant="tonal">
    <p>{{ t("components.dialogs.createPin.hint") }}</p>
    <p class="mt-2">{{ t("components.dialogs.createPin.forgetHint") }}</p>
  </v-alert>
  <v-text-field
      v-model="pin"
      :label="t('components.dialogs.createPin.pinLabel')"
      :maxlength="PIN_LENGTH"
      :rules="pinRules"
      autocomplete="off"
      density="compact"
      inputmode="numeric"
      type="password"
      variant="outlined"/>
  <v-text-field
      v-model="repeat"
      :label="t('components.dialogs.createPin.repeatLabel')"
      :maxlength="PIN_LENGTH"
      :rules="repeatRules"
      autocomplete="off"
      density="compact"
      inputmode="numeric"
      type="password"
      variant="outlined"/>
</template>
