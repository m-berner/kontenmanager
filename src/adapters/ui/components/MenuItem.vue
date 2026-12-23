<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import type {MenuItemData} from "@/domain/types";
import {log} from "@/domain/utils/utils";

defineProps<{
  item: MenuItemData;
}>();
const emit = defineEmits<{
  click: [item: MenuItemData];
}>();

log("COMPONENTS MenuItem: setup");
</script>

<!--
  Styling runs through v-list-item's own props instead of scoped CSS on
  `rgb(var(--v-theme-*))`. Vuetify generates those custom properties at runtime
  on the theme root, so nothing in the repo declares them and the IDE cannot
  resolve them.

  Hover is left to v-list-item's own overlay: an own hover color would hide the
  danger red.

  No `active` highlight: the row whose menu is open is marked by the menu
  button's color instead.
  -->
<template>
  <v-list-item
      :id="item.id"
      :aria-label="item.title"
      :base-color="item.variant === 'danger' ? 'error' : ''"
      :prepend-icon="item.icon"
      :title="item.title"
      class="cursor-pointer"
      role="menuitem"
      @click="emit('click', item)"/>
</template>

