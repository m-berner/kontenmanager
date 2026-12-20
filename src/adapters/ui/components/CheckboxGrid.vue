<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Checkbox grid for toggling visibility/selection of indexed
 * options (e.g., materials, indexes). Emits changes back to the parent via
 * props/model bindings.
 */
import {storeToRefs} from "pinia";
import {computed, ref, watch} from "vue";
import {useI18n} from "vue-i18n";

import {COMPONENTS, createMaterialLabel, SETTINGS} from "@/domain/constants";
import {ERROR_DEFINITIONS, isAppError} from "@/domain/errors";
import type {CheckboxGridProps, MaterialItemKeyType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useSettingsStore} from "@/adapters/ui/stores/settings";

const toErrorMessage = (err: unknown): string =>
    isAppError(err) ? err.message : err instanceof Error ? err.message : ERROR_DEFINITIONS.UNKNOWN_ERROR.MSG;

const props = defineProps<CheckboxGridProps>();
const {t} = useI18n();
const settings = useSettingsStore();
const {indexes, materials} = storeToRefs(settings);

/**
 * The checkbox model — an editing buffer over the store, not a second copy of
 * it. Seeds from `settings` and persists through the store's setter, which
 * owns the optimistic update and rollback. The `watch` keeps it current when
 * the value changes elsewhere — including `settings.load()` resolving after
 * this mounts, the normal case on the options page (`options.ts` does not
 * await it).
 */
const checked = ref<string[]>([]);
const isSaving = ref<boolean>(false);
const error = ref<string | null>(null);

/**
 * Resolves the grid's data source, the settings ref it edits, its setter and its
 * labeling mode.
 *
 * An exhaustive `switch` with an explicit `null` default, like `DynamicList`:
 * an unrecognized type must be inert, not fall through to another type and
 * overwrite that type's saved selection on the first click.
 */
const config = computed(() => {
  switch (props.type) {
    case COMPONENTS.CHECKBOX_GRID.TYPES.INDEXES:
      return {
        map: SETTINGS.INDEXES,
        selected: indexes,
        persist: settings.setIndexes,
        withLabel: false
      };
    case COMPONENTS.CHECKBOX_GRID.TYPES.MATERIALS:
      return {
        map: SETTINGS.MATERIALS,
        selected: materials,
        persist: settings.setMaterials,
        withLabel: true
      };
    default:
      return null;
  }
});

// Seeds the editing buffer and keeps it current when the value changes outside
// this component — `settings.load()` resolving after mount (options.ts does not
// await it), or another context writing the key.
watch(
    () => config.value?.selected.value,
    (next) => {
      checked.value = [...(next ?? [])];
    },
    {immediate: true, deep: true}
);
const boxes = computed((): { A: string[]; B: string[] } => {
  if (!config.value) return {A: [], B: []};
  const keys = Array.from(Object.keys(config.value.map));
  const half = Math.ceil(keys.length / 2);
  return {
    A: keys.slice(0, half),
    B: keys.slice(half)
  };
});
const getLabel = (item: MaterialItemKeyType): string => {
  if (!config.value) return item;
  if (config.value.withLabel) {
    return createMaterialLabel(t, item);
  }
  return config.value.map[item] || item;
};

const setChecked = async (): Promise<void> => {
  const activeConfig = config.value;
  // Unrecognized type: write nothing (see the `config` comment above).
  if (!activeConfig) return;

  isSaving.value = true;
  error.value = null;

  // No hand-rolled rollback anymore, and no per-item bookkeeping to get right.
  // `updateSetting` reverts the store ref when the persist fails, and the
  // `watch` above copies that revert back into `checked`. So the selection
  // returns to its last persisted state as a whole, rather than this component
  // un-toggling the one item it happened to be told about.
  //
  // `{rethrow: true}` is what lets the failure reach the `catch`: by default the
  // store reports it through the global alert instead.
  try {
    await activeConfig.persist([...checked.value], {rethrow: true});
  } catch (err) {
    // Reported through the inline `v-alert` only, not the global alert too:
    // it sits next to the control that failed and the checkbox whose toggle
    // was just rolled back. The error is logged either way.
    error.value = toErrorMessage(err);
    log("COMPONENTS CheckboxGrid: persisting the selection failed", err, "error");
  } finally {
    isSaving.value = false;
  }
};

log("COMPONENTS CheckboxGrid: setup");
</script>

<template>
  <!--
    No loading state. The selection comes from the settings store, which the
    options entrypoint has already loaded, so there is nothing to wait for — this
    component used to run a `getStorage` read of its own purely to populate a ref
    the store was holding anyway.
  -->
  <!-- Error State -->
  <v-col v-if="error" cols="12">
    <v-alert closable type="error" @click:close="error = null">
      {{ error }}
    </v-alert>
  </v-col>

  <!-- Content State with Saving Indicator -->
  <v-row no-gutters>
    <v-col
        v-for="(items, key) in boxes"
        :key="key"
        :class="{ 'opacity-50': isSaving }">
      <v-checkbox
          v-for="item in items"
          :key="item"
          v-model="checked"
          :disabled="isSaving"
          :label="getLabel(item as MaterialItemKeyType)"
          :value="item"
          hide-details
          @change="setChecked"/>
    </v-col>
  </v-row>

  <!-- Optional: Saving indicator -->
  <v-col v-if="isSaving" class="text-center" cols="12">
    <v-chip color="primary" size="small">
      <v-progress-circular class="mr-2" indeterminate size="16" width="2"/>
      {{ t("components.checkboxGrid.saving") }}
    </v-chip>
  </v-col>
</template>

<style scoped>
.opacity-50 {
  opacity: 0.5;
  pointer-events: none;
}
</style>
