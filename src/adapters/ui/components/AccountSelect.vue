<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview AccountSelect chooses the active account and shows its logo.
 * `TitleBar` puts it in one of two places, depending on the window's width, and
 * does the switching itself on `selected`.
 */
import {computed} from "vue";
import {useI18n} from "vue-i18n";

import {INDEXED_DB} from "@/domain/constants";
import {sanitizeExternalUrl} from "@/domain/utils/url";
import {log} from "@/domain/utils/utils";

import defaultIcon from "@/adapters/ui/assets/icon48.png";
import {accountSwitcherLabel} from "@/adapters/ui/composables/useAccountSwitch";
import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

defineProps<{ disabled: boolean }>();
const emit = defineEmits<{ selected: [accountId: number] }>();

const {t} = useI18n();
const records = useRecordsStore();
const settings = useSettingsStore();
const {compact} = useCompactLayout();

/**
 * A computed property that determines the URL of the logo to be displayed for the
 * active account.
 *
 * - If an account with the active account ID is found in the `records.accounts.items`, it returns the
 *   `cLogoUrl` of that account.
 * - If no account is found or the `cLogoUrl` is not available, it returns the `defaultIcon`.
 *
 * Independent of the connection state, which has its own indicator in the app
 * bar (`useConnectionStatus`).
 */
const logoUrl = computed((): string => {
  const account = records.accounts.items.find(
      (a) => a.cID === settings.activeAccountId
  );

  // Sanitized rather than bound raw. `AccountForm` only writes URLs built by `faviconAdapter`, but a
  // backup can set `cLogoUrl` to any string, and this renders it on every app load. `<img>` executes
  // nothing, so the concern is the unsolicited request to a host chosen by whoever made the file. A
  // rejected URL shows `defaultIcon`, like an unset one.
  return sanitizeExternalUrl(account?.cLogoUrl) ?? defaultIcon;
});

/** Account entries for the switcher, labelled by `accountSwitcherLabel`. */
const accountItems = computed(() =>
    records.accounts.items.map((account) => ({
      ...account,
      mLabel: accountSwitcherLabel(account)
    }))
);

log("COMPONENTS AccountSelect: setup");
</script>

<template>
  <v-select
      v-model="settings.activeAccountId"
      :disabled="disabled"
      :item-title="'mLabel'"
      :item-value="INDEXED_DB.STORE.ACCOUNTS.FIELDS.ID"
      :items="accountItems"
      :label="t('views.titleBar.selectAccountLabel')"
      density="compact"
      hide-details
      variant="outlined"
      @update:model-value="emit('selected', $event)">
    <template #prepend>
      <img :alt="t('views.titleBar.iconsAlt.logo')" :height="compact ? 40 : undefined" :src="logoUrl"/>
    </template>
  </v-select>
</template>
