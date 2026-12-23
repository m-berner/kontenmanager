<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Central dialog hub component.
 * Renders dialog components by name via Vue Teleport, driven by `useRuntimeStore`.
 * Ensures a single, centralized point for modal orchestration across the app.
 */
import {computed, ref} from "vue";
import {useI18n} from "vue-i18n";

import type {DialogComponent} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";

const {t} = useI18n();
const runtime = useRuntimeStore();
const {narrow, short} = useCompactLayout();
const fullscreen = computed(() => narrow.value || short.value);

const dialogRef = ref<DialogComponent>();
const isLoading = computed(() => dialogRef.value?.isLoading?.() ?? false);

log("COMPONENTS DialogPort: setup");
</script>

<template>
  <Teleport to="body">
    <v-dialog
        :fullscreen="fullscreen"
        :model-value="runtime.dialogVisibility"
        :persistent="true"
        :scrollable="fullscreen"
        width="500">
      <v-card>
        <v-card-title class="text-center">
          {{ dialogRef?.title }}
        </v-card-title>
        <v-card-text :class="fullscreen ? 'pa-3' : 'pa-5'">
          <component :is="runtime.dialogName" ref="dialogRef"/>
        </v-card-text>
        <v-card-actions :class="fullscreen ? 'px-5 py-2' : 'pa-5'">
          <!-- No `type="submit"` on the OK button, deliberately: it lives in `<v-card-actions>`, outside
               each dialog's `<v-form>`, so it would submit nothing. The `@click` below leads to
               `submitGuard`, which calls `formRef.validate()` explicitly. Enter in a field is handled by
               `BaseDialogForm`, which has its own hidden submit button and calls the same `onClickOk`. -->
          <v-tooltip :text="t('components.dialogs.ok')" location="bottom">
            <template v-slot:activator="{ props }">
              <v-btn
                  v-if="runtime.dialogOk"
                  :aria-label="t('components.dialogs.ok')"
                  :disabled="isLoading"
                  :loading="isLoading"
                  class="ml-auto"
                  icon="$check"
                  type="button"
                  v-bind="props"
                  variant="outlined"
                  @click="dialogRef?.onClickOk"/>
            </template>
          </v-tooltip>
          <v-spacer/>
          <v-tooltip :text="t('components.dialogs.cancel')" location="bottom">
            <template v-slot:activator="{ props }">
              <v-btn
                  :aria-label="t('components.dialogs.cancel')"
                  :disabled="isLoading"
                  class="ml-auto"
                  icon="$close"
                  v-bind="props"
                  variant="outlined"
                  @click="runtime.resetTeleport"/>
            </template>
          </v-tooltip>
        </v-card-actions>
      </v-card>
    </v-dialog>
  </Teleport>
</template>

