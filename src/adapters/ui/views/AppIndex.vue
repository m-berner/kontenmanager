<!--
  - This Source Code Form is subject to the terms of the Mozilla Public
  - License, v. 2.0. If a copy of the MPL was not distributed with this file,
  - one could get a copy at https://mozilla.org/MPL/2.0/.
  -->

<script lang="ts" setup>
/**
 * @fileoverview AppIndex is the application shell for the popup/app context.
 * It orchestrates startup initialization, theme application, and renders the
 * named view outlets (title, header, info, default, footer). Displays a
 * loading indicator until initialization completes. With a startup PIN, nothing
 * is initialized before the PIN was entered.
 */

import {computed, onBeforeMount, onUnmounted, ref, watch} from "vue";
import {useI18n} from "vue-i18n";
import {RouterView, useRouter} from "vue-router";

import {ERROR_DEFINITIONS, isAppError, isConfirmDialogBusyError} from "@/domain/errors";
import {BACKUP_REMINDER_DAYS, isBackupReminderDue, resolveDisplayCurrency} from "@/domain/logic";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import AlertOverlay from "@/adapters/ui/components/AlertOverlay.vue";
import LockScreen from "@/adapters/ui/components/LockScreen.vue";
import UndoSnackbar from "@/adapters/ui/components/UndoSnackbar.vue";
import {watchCompanyViewGuard} from "@/adapters/ui/composables/companyViewGuard";
import {createExternalDataLoader} from "@/adapters/ui/composables/externalDataLoader";
import {fetchMissingMarketData} from "@/adapters/ui/composables/marketDataTopUp";
import {useCompactLayout} from "@/adapters/ui/composables/useCompactLayout";
import {useHostPermissions} from "@/adapters/ui/composables/useHostPermissions";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {t, d} = useI18n();
const {compact} = useCompactLayout();
// Beside the text of the banner there is no room for its button in a narrow window.
const grantButtonSlot = computed(() => (compact.value ? "default" : "append"));
const settings = useSettingsStore();
const records = useRecordsStore();
const runtime = useRuntimeStore();
const {alertAdapter, appAdapter, browserAdapter, fetchAdapter, pinAdapter} = useAdapters();

// Sites in the manifest the browser has not granted; see useHostPermissions.ts.
// A reload after granting re-runs every fetch that failed for lack of them.
const hostPermissions = useHostPermissions({
  missingHostPermissions: browserAdapter.missingHostPermissions,
  requestHostPermissions: browserAdapter.requestHostPermissions,
  onGranted: () => window.location.reload()
});

// The single owner of quote-cache invalidation, for the app's lifetime.
//
// All three triggers live here rather than on the route components that consume
// the cache, because this shell is always mounted: a watcher on `CompanyContent`
// only exists while that route is.
//
// `stocksPerPage`: changing the page size moves every page boundary. The
// freshness markers are per stock, so this clear is conservative rather than
// required: the next sweep simply re-quotes everything. Invalidation only
// — the refetch is deliberately left to `CompanyContent.onCurrentItems`, which
// fires because the rendered row set changed and knows exactly which rows those
// are. A second fetch trigger here would race it.
//
// `service`'s own FX-refresh half is registered further down, alongside the
// `displayCurrency` watcher it shares an abort controller with. See the
// comment there for why a provider change needs more than cache invalidation.
watch(() => settings.activeAccountId, () => runtime.clearStocksPages());
watch(() => settings.stocksPerPage, () => runtime.clearStocksPages());

const isInitialized = ref(false);
// Whether the startup PIN still has to be entered. Until it is "open", the
// database is not opened, so no account data is in memory.
const lockState = ref<"checking" | "locked" | "open">("checking");

// Exchange rates and market data, loaded after the app is shown.
const stores = {records, settings, runtime};
const externalData = createExternalDataLoader({
  runtime,
  fetchAll: (signal) => appAdapter.fetchExternalData(stores, signal),
  refreshRates: (signal) => appAdapter.refreshExchangeRates(stores, signal),
  fetchMissing: (signal) => fetchMissingMarketData({settings, runtime, fetchAdapter}, signal)
});

// The info-bar selection is edited on the options page (a separate context).
// The first load covers only what was selected then, so fetch whatever is
// selected now but has no value — see marketDataTopUp.ts.
watch(
    () => [settings.exchanges.join(","), settings.indexes.join(","), settings.materials.join(",")].join("|"),
    async () => {
      if (isInitialized.value) await externalData.onSelectionChanged();
    }
);

// Leaves the company view for an account without a depot; see companyViewGuard.ts.
const router = useRouter();
watchCompanyViewGuard({
  isInitialized: () => isInitialized.value,
  isDepot: () => records.isDepot,
  currentView: () => runtime.getCurrentView,
  leave: () => void router.replace("/")
});
// Both critical startup phases (storage, database) throw by design; a failure is
// tracked here so the error card can offer a retry.
const hasInitError = ref(false);
// The stored database cannot be opened by this build at all: it belongs to a
// newer build (the extension was downgraded) or is older than the oldest schema
// this build opens. A retry cannot help, so the error card explains instead of
// offering one. Null for any other failure.
const versionMismatch = ref<"newer" | "older" | null>(null);
const isRetrying = ref(false);
// Which non-critical market-data fetches are unavailable, for the degraded
// banner: the app is usable without them, but the user should know why quotes
// are blank. Derived through `getStatus`, which reads live, so the banner clears
// itself when data arrives later (the `runtime.info*` maps are reactive).
// `databaseAdapter.isConnected()` is not reactive, so a later disconnect shows
// only when another dependency re-triggers this computed.
const degradedFetch = computed((): string[] => {
  if (!isInitialized.value || runtime.isExternalDataPending) return [];
  // Nothing is requested without a provider, so nothing has failed.
  if (settings.service === "none") return [];
  const status = appAdapter.getStatus(stores);
  return Object.entries(status.fetch)
      .filter(([, ok]) => !ok)
      .map(([name]) => name);
});
// With a fallback FX rate standing in for a failed fetch, the banner says
// where that rate comes from and how old it is.
const degradedText = computed((): string => {
  const message = t("views.appIndex.fetchDegradedMessage");
  const fallback = runtime.baseRatesFallback;
  if (fallback === null) return message;
  const key = fallback.source === "ecb" ? "views.appIndex.fxRatesEcb" : "views.appIndex.fxRatesFrom";
  return `${message} ${t(key, {date: d(new Date(fallback.asOf), "short")})}`;
});
// Explicit dismissal state, because `degradedFetch` is a computed. Vuetify's
// bare `closable` manages its own internal visibility, which a `v-if` bound to a
// recomputing source would silently override — the banner would come back on the
// next re-render. Reset on each initialization attempt so a retry can surface it
// again.
const degradedDismissed = ref(false);
let controller: AbortController | null = null;

/**
 * The currency every figure on screen is denominated in.
 *
 * The SAME expression `currencySync` watches to patch the number formats, and
 * deliberately so: that plugin decides the currency *symbol*, the watcher below
 * decides the currency a quote is *converted into*, and those two drifting apart
 * is exactly the failure `resolveDisplayCurrency`'s doc comment describes.
 */
const displayCurrency = computed(() => resolveDisplayCurrency(
    records.accounts.items,
    settings.activeAccountId,
    settings.currency
));

/**
 * Re-fetches the FX rates whenever the display currency changes, so the
 * divisors every quote is converted by belong to the currency on screen.
 *
 * Watches the resolved value rather than any one input, so it covers all three
 * ways the display currency can change: switching accounts, editing the active
 * account's `cCurrency`, and changing `settings.currency` while no account is
 * active.
 */
watch(displayCurrency, async () => {
  // Loading the accounts at startup already changes `displayCurrency`; the
  // first load follows and fetches for the resolved currency.
  if (!isInitialized.value) return;
  await externalData.onRatesOutdated();
});

/**
 * Re-fetches FX rates too when the quote provider changes, not just the
 * quote cache — and always clears the cache/cache-invalidation markers
 * either way.
 *
 * Neither FX writer fetches when `settings.service === "none"`, a user-selectable
 * provider. Switching from it to a real provider must therefore fetch the
 * divisors, or there would be no rate to convert USD and EUR quotes with.
 *
 * The same goes for the info-bar values: the first load leaves them out while the
 * provider is "none", so whatever is still missing is fetched afterwards. A
 * first load that is still running covers them itself.
 *
 * Only fetches once initialized, like the `displayCurrency` watcher:
 * `settings.service` is assigned during startup, before the first load.
 */
watch(() => settings.service, async () => {
  fetchAdapter.clearCache?.();
  // At once: a quote still loading comes from the previous provider.
  // `refreshExchangeRates` clears again with each divisor write.
  runtime.clearStocksPages();
  if (!isInitialized.value) return;
  await externalData.onRatesOutdated();
  if (!runtime.isExternalDataPending) await externalData.onSelectionChanged();
});

function versionMismatchOf(err: unknown): "newer" | "older" | null {
  if (!isAppError(err)) return null;
  if (err.code === ERROR_DEFINITIONS.SERVICES.DATABASE.NEWER_VERSION.CODE) return "newer";
  if (err.code === ERROR_DEFINITIONS.SERVICES.DATABASE.OLDER_VERSION.CODE) return "older";
  return null;
}

const runInitialization = async (): Promise<void> => {
  hasInitError.value = false;
  versionMismatch.value = null;
  degradedDismissed.value = false;

  try {
    controller = new AbortController();
    const status = await appAdapter.initializeApp(
        stores,
        {
          title: t("mixed.smImportOnly.title"),
          message: t("mixed.smImportOnly.message")
        },
        controller.signal
    );

    // `initializeApp` reports an abort in the status, it does not throw, so it
    // must be checked here rather than in the catch.
    if (status.storage === "aborted" || status.db === "aborted") {
      log("VIEWS AppIndex: Initialization aborted", status, "info");
      return;
    }

    if (status.storage === "error" || status.db === "error") {
      log("VIEWS AppIndex: Initialization failed", status, "error");
      hasInitError.value = true;
      return;
    }

    log(
        "VIEWS AppIndex: Initialization successful",
        status,
        "info"
    );

    isInitialized.value = true;
    void externalData.loadAll();
    void hostPermissions.check();
    void remindAfterStart();
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      log("VIEWS AppIndex: Initialization aborted");
      return;
    }
    hasInitError.value = true;
    versionMismatch.value = versionMismatchOf(err);
    await alertAdapter.feedbackError(t("views.appIndex.init"), err, {});
  }
};

/** Starts the app, or shows the lock screen if there is a startup PIN. */
async function start(): Promise<void> {
  hasInitError.value = false;
  try {
    lockState.value = (await pinAdapter.status()).state === "none" ? "open" : "locked";
  } catch (err) {
    // Without an answer the app stays closed.
    log("VIEWS AppIndex: reading the startup PIN failed", err, "error");
    hasInitError.value = true;
    return;
  }
  if (lockState.value === "open") {
    await runInitialization();
  } else {
    // For the theme; `initializeApp` loads the settings again.
    await settings.load();
  }
}

async function onUnlocked(): Promise<void> {
  lockState.value = "open";
  await runInitialization();
}

/** The backup first: without one, a forgotten PIN costs all data. */
async function remindAfterStart(): Promise<void> {
  if (await remindToBackUp()) return;
  if (records.accounts.items.length > 0) await askForPin();
}

/** Once per app start, offers to create a startup PIN if there is none. */
async function askForPin(): Promise<void> {
  try {
    if ((await pinAdapter.status()).state !== "none") return;
    const create = await alertAdapter.feedbackConfirm(
        t("views.appIndex.pinQuestionTitle"),
        t("views.appIndex.pinQuestionMessage"),
        {
          confirm: {
            confirmText: t("views.appIndex.pinQuestionCreate"),
            cancelText: t("views.appIndex.pinQuestionLater"),
            type: "info"
          }
        }
    );
    if (create) runtime.setTeleport({dialogName: "createPin", dialogOk: true, dialogVisibility: true});
  } catch (err) {
    // Another confirmation is open: the next start asks again.
    log("VIEWS AppIndex: asking for a startup PIN failed", err, isConfirmDialogBusyError(err) ? "info" : "warn");
  }
}

/**
 * Every account, booking and stock lives only in this browser profile. Once
 * per app start, remind the user to export when no backup was ever made or
 * the last one is old (see isBackupReminderDue). Persistent until dismissed:
 * a toast that vanishes before it is read would defeat the point.
 *
 * @returns Whether a backup is due.
 */
async function remindToBackUp(): Promise<boolean> {
  if (!isBackupReminderDue(settings.lastExport, Date.now(), records.accounts.items.length > 0)) return false;
  const message = settings.lastExport > 0
      ? t("views.appIndex.backupReminderMessage", {
        days: Math.floor((Date.now() - settings.lastExport) / 86_400_000)
      })
      : t("views.appIndex.backupReminderNever", {days: BACKUP_REMINDER_DAYS});
  try {
    await alertAdapter.feedbackInfo(t("views.appIndex.backupReminderTitle"), message, {duration: null});
  } catch (err) {
    log("VIEWS AppIndex: showing the backup reminder failed", err, "warn");
  }
  return true;
}

const onRetryInit = async (): Promise<void> => {
  if (isRetrying.value) return;
  isRetrying.value = true;
  try {
    // While the lock is not open, a retry must not go around it.
    await (lockState.value === "open" ? runInitialization() : start());
  } finally {
    isRetrying.value = false;
  }
};

// No database disconnect on `beforeunload`: that event also fires for a navigation
// that never leaves the page (canceled, a download, an empty response), and the app
// would stay open without a database. The browser closes the connection itself when
// the page goes away.

onBeforeMount(async () => {
  log("VIEWS AppIndex: onBeforeMount");
  await start();
});

onUnmounted(() => {
  if (controller) {
    controller.abort();
  }
  externalData.dispose();
});

log("VIEWS AppIndex: setup", window.location.href, "info");
</script>

<template>
  <v-app :flat="true">
    <template v-if="isInitialized">
      <RouterView name="title"/>
      <RouterView name="header"/>
      <RouterView name="info"/>
      <v-main>
        <!-- The banners are inside `v-main`, which begins below the bars. Outside it the bars cover them. -->
        <!--
          Without a host permission every fetch to that site fails, so this asks
          for it. The grant button must stay a direct click handler: Firefox shows
          the permission prompt only from user input.
        -->
        <v-alert
            v-if="hostPermissions.visible.value"
            :text="t('views.appIndex.hostPermissionsMessage', {hosts: hostPermissions.hosts.value})"
            :title="t('views.appIndex.hostPermissions')"
            closable
            density="compact"
            type="warning"
            variant="tonal"
            @click:close="hostPermissions.dismiss()">
          <template #[grantButtonSlot]>
            <v-btn
                id="grant-host-permissions"
                :class="{'d-flex mt-2': compact}"
                :loading="hostPermissions.isRequesting.value"
                color="warning"
                variant="elevated"
                @click="hostPermissions.grant()">
              {{ t("views.appIndex.hostPermissionsGrant") }}
            </v-btn>
          </template>
        </v-alert>
        <!--
          Non-critical: the app works without market data, so this informs rather
          than blocks. Closable, because a user who has read it once should not
          keep being told for the rest of the session.
        -->
        <v-alert
            v-if="degradedFetch.length > 0 && !degradedDismissed"
            :text="degradedText"
            :title="t('views.appIndex.fetchDegraded')"
            closable
            density="compact"
            type="warning"
            variant="tonal"
            @click:close="degradedDismissed = true"/>
        <RouterView/>
      </v-main>
      <RouterView name="footer"/>
    </template>
    <template v-else-if="hasInitError">
      <v-main>
        <v-container
            class="d-flex align-center justify-center"
            style="min-height: 100vh">
          <v-alert
              :title="t('views.appIndex.init')"
              class="mx-auto"
              max-width="500"
              type="error"
              variant="tonal">
            <p v-if="versionMismatch === 'newer'" class="mb-4">{{ t("views.appIndex.newerDatabaseMessage") }}</p>
            <p v-else-if="versionMismatch === 'older'" class="mb-4">{{ t("views.appIndex.olderDatabaseMessage") }}</p>
            <p v-else class="mb-4">{{ t("views.appIndex.initFailedMessage") }}</p>
            <v-btn
                v-if="!versionMismatch"
                :loading="isRetrying"
                color="error"
                variant="elevated"
                @click="onRetryInit">
              {{ t("views.appIndex.retry") }}
            </v-btn>
          </v-alert>
        </v-container>
      </v-main>
    </template>
    <LockScreen v-else-if="lockState === 'locked'" @unlocked="onUnlocked"/>
    <template v-else>
      <v-main>
        <v-container
            class="d-flex align-center justify-center"
            style="min-height: 100vh">
          <v-progress-circular color="primary" indeterminate size="64"/>
        </v-container>
      </v-main>
    </template>
    <AlertOverlay/>
    <UndoSnackbar/>
  </v-app>
</template>
