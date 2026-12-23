<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {computed, onBeforeUnmount, onMounted, ref, watch} from "vue";
import {useI18n} from "vue-i18n";

import {INDEXED_DB} from "@/domain/constants";
import type {ViewTypeSelectionType} from "@/domain/types";
import {sanitizeExternalUrl} from "@/domain/utils/url";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import defaultIcon from "@/adapters/ui/assets/icon48.png";
// Imported, not a path constant: Vite rewrites this to the built asset's real
// URL, so it cannot go stale if `assetsDir`, the entrypoint's depth or asset
// hashing ever changes. Same idiom as `defaultIcon` above.
import titleBarLogo from "@/adapters/ui/assets/icon64.png";
import {accountSwitcherLabel, useAccountSwitch} from "@/adapters/ui/composables/useAccountSwitch";
import {useConnectionStatus} from "@/adapters/ui/composables/useConnectionStatus";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const COMPANY: ViewTypeSelectionType = "company";

const {n, t} = useI18n();
const records = useRecordsStore();
const settings = useSettingsStore();
const runtime = useRuntimeStore();
const {databaseAdapter, alertAdapter, fetchAdapter, storageAdapter} = useAdapters();
const {setStorage} = storageAdapter();

let depotTimer: number | undefined;

const {onAccountSelected: onUpdateTitleBar} = useAccountSwitch({
  t,
  settings,
  records,
  getAccountRecords: (accountId) => databaseAdapter.getAccountRecords(accountId),
  setStorage,
  feedbackError: alertAdapter.feedbackError
});

const {
  icon: connectionIcon,
  color: connectionColor,
  label: connectionLabel,
  start: startConnectionStatus,
  stop: stopConnectionStatus
} = useConnectionStatus({t, fetchIsOk: (options) => fetchAdapter.fetchIsOk(options)});

const showDepotChip = ref(false);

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

/** Mapped balance value formatted as the currency string. */
const balance = computed((): string => {
  return n(records.bookings.sumBookings, "currency");
});
/** Mapped depot value formatted as the currency string. */
const depot = computed((): string => {
  return n(records.portfolio.sumDepot, "currency");
});

watch(
    [() => runtime.getCurrentView, () => runtime.isDownloading],
    () => {
      if (
          runtime.getCurrentView === "company" &&
          !runtime.isDownloading
      ) {
        if (depotTimer) clearTimeout(depotTimer);
        depotTimer = window.setTimeout(() => {
          showDepotChip.value = true;
        }, 180);
      } else {
        if (depotTimer) clearTimeout(depotTimer);
        showDepotChip.value = false; // hide instantly
      }
    },
    {immediate: true}
);

onMounted(() => {
  startConnectionStatus();
});

onBeforeUnmount(() => {
  stopConnectionStatus();
  if (depotTimer) clearTimeout(depotTimer);
});

log("VIEWS TitleBar: setup");
</script>

<template>
  <v-app-bar app color="secondary" flat>
    <template #prepend>
      <img
          :alt="t('views.titleBar.iconsAlt.logo')"
          :src="titleBarLogo"/>
    </template>
    <v-app-bar-title>{{ t("views.titleBar.title") }}</v-app-bar-title>
    <!--
      Unconditional, and outside the account switcher below. Connectivity is a
      property of the app, not of the selected account, and the switcher renders
      only once at least one account exists — which is exactly the empty state a
      first-time user sits in while wondering why nothing loads.

      The tooltip is the only thing that names the state in words; `aria-label`
      carries the same text for screen readers, since three similar network
      glyphs are not self-describing.
    -->
    <span :aria-label="connectionLabel" class="d-inline-flex align-center ms-2" role="img">
      <v-icon :color="connectionColor" :icon="connectionIcon"/>
      <v-tooltip :text="connectionLabel" activator="parent" location="bottom"/>
    </span>
    <v-spacer/>
    <v-chip
        v-if="!(runtime.getCurrentView === COMPANY)"
        class="text-title-large"
        color="secondary"
        variant="flat"
    >{{ t("views.titleBar.bookingsSumLabel") }} : {{ balance }}
    </v-chip>
    <v-chip
        v-if="showDepotChip"
        class="text-title-large"
        color="secondary"
        variant="flat"
    >{{ t("views.titleBar.depotSumLabel") }} : {{ depot }}
    </v-chip>
    <v-spacer/>
    <!-- Gated on "are there accounts to choose from", NOT on "is one already chosen": this is the only
         control that can select an account, so it must be there when none is active. -->
    <v-select
        v-if="records.accounts.items.length > 0"
        v-model="settings.activeAccountId"
        :disabled="runtime.getCurrentView === COMPANY"
        :item-title="'mLabel'"
        :item-value="INDEXED_DB.STORE.ACCOUNTS.FIELDS.ID"
        :items="accountItems"
        :label="t('views.titleBar.selectAccountLabel')"
        density="compact"
        hide-details
        max-width="350"
        variant="outlined"
        @update:model-value="onUpdateTitleBar">
      <template #prepend>
        <img :alt="t('views.titleBar.iconsAlt.logo')" :src="logoUrl"/>
      </template>
    </v-select>
  </v-app-bar>
</template>
