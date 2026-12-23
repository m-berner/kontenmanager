<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
import {computed, onBeforeUnmount, onMounted, ref, watch} from "vue";
import {useI18n} from "vue-i18n";

import type {ViewTypeSelectionType} from "@/domain/types";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
// Imported, not a path constant: Vite rewrites this to the built asset's real
// URL, so it cannot go stale if `assetsDir`, the entrypoint's depth or asset
// hashing ever changes.
import titleBarLogo from "@/adapters/ui/assets/icon64.png";
import AccountSelect from "@/adapters/ui/components/AccountSelect.vue";
import {useAccountSwitch} from "@/adapters/ui/composables/useAccountSwitch";
import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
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

const {compact, short} = useCompactLayout();
const hasAccounts = computed(() => records.accounts.items.length > 0);

const showDepotChip = ref(false);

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
  <v-app-bar :absolute="short" :height="compact ? 56 : 64" app color="secondary" extension-height="56" flat>
    <template #prepend>
      <img
          :alt="t('views.titleBar.iconsAlt.logo')"
          :height="compact ? 40 : undefined"
          :src="titleBarLogo"/>
    </template>
    <v-app-bar-title v-if="!compact && !short">{{ t("views.titleBar.title") }}</v-app-bar-title>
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
        :class="compact ? 'text-title-medium' : 'text-title-large'"
        color="secondary"
        variant="flat"
    >{{ t("views.titleBar.bookingsSumLabel") }} : {{ balance }}
    </v-chip>
    <v-chip
        v-if="showDepotChip"
        :class="compact ? 'text-title-medium' : 'text-title-large'"
        color="secondary"
        variant="flat"
    >{{ t("views.titleBar.depotSumLabel") }} : {{ depot }}
    </v-chip>
    <v-spacer/>
    <!-- Gated on "are there accounts to choose from", NOT on "is one already chosen": this is the only
         control that can select an account, so it must be there when none is active. -->
    <AccountSelect
        v-if="hasAccounts && !compact"
        :disabled="runtime.getCurrentView === COMPANY"
        max-width="350"
        @selected="onUpdateTitleBar"/>
    <!-- Too narrow for one row: the select gets its own. -->
    <template v-if="hasAccounts && compact" #extension>
      <AccountSelect
          :disabled="runtime.getCurrentView === COMPANY"
          class="mx-3"
          @selected="onUpdateTitleBar"/>
    </template>
  </v-app-bar>
</template>
