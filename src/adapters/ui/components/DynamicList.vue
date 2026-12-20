<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview Dynamic list component for editing string collections like
 * markets or exchanges. Provides add/remove actions and emits updated arrays.
 */
import {storeToRefs} from "pinia";
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {COMPONENTS} from "@/domain/constants";
import type {DynamicListProps} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import {useDynamicList} from "@/adapters/ui/composables/useDynamicList";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const props = defineProps<DynamicListProps>();

const {t} = useI18n();
const {fetchAdapter, alertAdapter} = useAdapters();
const settings = useSettingsStore();
const {exchanges, markets} = storeToRefs(settings);

const fallbackLabel = computed(() => t("components.dynamicList.fallbackLabel"));
const label = computed(() => {
  const labelMap: Record<string, string> = {
    [COMPONENTS.DYNAMIC_LIST.TYPES.EXCHANGES]: t(
        "views.optionsIndex.exchanges.label"
    ),
    [COMPONENTS.DYNAMIC_LIST.TYPES.MARKETS]: t(
        "views.optionsIndex.markets.label"
    )
  };
  return labelMap[props.type] || fallbackLabel.value;
});
const title = computed(() => {
  const titleMap: Record<string, string> = {
    [COMPONENTS.DYNAMIC_LIST.TYPES.EXCHANGES]: t(
        "views.optionsIndex.exchanges.title"
    ),
    [COMPONENTS.DYNAMIC_LIST.TYPES.MARKETS]: t(
        "views.optionsIndex.markets.title"
    )
  };
  return titleMap[props.type] || fallbackLabel.value;
});

/**
 * The list this instance edits — the settings store's own array, not a copy.
 *
 * This component used to keep a private `list` ref, filled by a `getStorage`
 * read in `onBeforeMount` and written back with a bare `setStorage`, while ALSO
 * pushing each add into `markets`/`exchanges`. Two owners for one key, with the
 * persisted value taken from the private copy — plus a hand-rolled optimistic
 * update and rollback (`removeByValue`) duplicating what `updateSetting`
 * already does.
 */
const currentList = computed<string[]>(() => {
  switch (props.type) {
    case COMPONENTS.DYNAMIC_LIST.TYPES.MARKETS:
      return markets.value;
    case COMPONENTS.DYNAMIC_LIST.TYPES.EXCHANGES:
      return exchanges.value;
    default:
      return [];
  }
});

/**
 * Persists a whole new list through the store. Adding, removing and their
 * checks are in `composables/useDynamicList.ts`.
 *
 * `{rethrow: true}` because this component reports failures itself, which it
 * cannot do if the store has already swallowed the error. The store reverts
 * its own ref regardless, so there is no list rollback left to do here.
 */
const persist = async (next: string[]): Promise<void> => {
  switch (props.type) {
    case COMPONENTS.DYNAMIC_LIST.TYPES.MARKETS:
      await settings.setMarkets(next, {rethrow: true});
      break;
    case COMPONENTS.DYNAMIC_LIST.TYPES.EXCHANGES:
      await settings.setExchanges(next, {rethrow: true});
      break;
    default:
  }
};

const {newItem, isAdding, addItem, removeItem} = useDynamicList({
  t,
  type: props.type,
  list: () => currentList.value,
  persist,
  fetchExchangesData: (codes) => fetchAdapter.fetchExchangesData(codes),
  alertAdapter
});

log("COMPONENTS DynamicList: setup");
</script>

<template>
  <v-card :title="title" color="secondary">
    <!--
      No loading state. The list comes from the settings store, which the options
      entrypoint has already loaded, so there is nothing to wait for — this
      component used to run a `getStorage` read of its own purely to populate a
      ref the store was holding anyway.
    -->
    <v-list bg-color="secondary">
      <v-list-item
          v-for="(item, i) in currentList"
          :key="item"
          :title="item"
          hide-details>
        <template v-slot:prepend>
          <v-btn
              :disabled="isAdding"
              class="mr-3"
              icon="$close"
              @click="removeItem(i)"/>
        </template>
      </v-list-item>

      <!-- Empty State -->
      <v-list-item v-if="currentList.length === 0">
        <v-list-item-title class="text-center text-grey">
          {{ t("components.dynamicList.emptyState") }}
        </v-list-item-title>
      </v-list-item>
    </v-list>

    <v-card-actions>
      <v-text-field
          v-model="newItem"
          :autofocus="true"
          :clearable="true"
          :disabled="isAdding"
          :label="label"
          :placeholder="props.placeholder"
          type="text">
        <template v-slot:append>
          <v-btn
              :disabled="!newItem?.trim() || isAdding"
              :loading="isAdding"
              class="ml-3"
              color="primary"
              icon="$add"
              @click="addItem(newItem)"/>
        </template>
      </v-text-field>
    </v-card-actions>
  </v-card>
</template>
