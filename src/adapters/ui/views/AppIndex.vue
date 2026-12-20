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
 * loading indicator until initialization completes.
 */

import {computed, onBeforeMount, onUnmounted, ref, watch} from "vue";
import {useI18n} from "vue-i18n";
import {RouterView, useRouter} from "vue-router";

import {ERROR_DEFINITIONS, isAppError} from "@/domain/errors";
import {BACKUP_REMINDER_DAYS, isBackupReminderDue, resolveDisplayCurrency} from "@/domain/logic";
import {log} from "@/domain/utils/utils";

import {useAdapters} from "@/adapters/context";
import AlertOverlay from "@/adapters/ui/components/AlertOverlay.vue";
import UndoSnackbar from "@/adapters/ui/components/UndoSnackbar.vue";
import {watchCompanyViewGuard} from "@/adapters/ui/composables/companyViewGuard";
import {fetchMissingMarketData} from "@/adapters/ui/composables/marketDataTopUp";
import {useHostPermissions} from "@/adapters/ui/composables/useHostPermissions";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";

const {t, d} = useI18n();
const settings = useSettingsStore();
const records = useRecordsStore();
const runtime = useRuntimeStore();
const {alertAdapter, appAdapter, browserAdapter, databaseAdapter, fetchAdapter} = useAdapters();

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
// are. See the note at that end for the race that made this the rule.
//
// `service`'s own FX-refresh half is registered further down, alongside
// `refreshRates` and the `displayCurrency` watcher it shares an abort
// controller with — see the comment there for why a provider change needs
// more than cache invalidation.
watch(() => settings.activeAccountId, () => runtime.clearStocksPages());
watch(() => settings.stocksPerPage, () => runtime.clearStocksPages());

const isInitialized = ref(false);

// The info-bar selection is edited on the options page (a separate context).
// The boot fetch covers only what was selected at boot, so fetch whatever is
// selected now but has no value — see marketDataTopUp.ts.
let marketDataController: AbortController | null = null;
watch(
    () => [settings.exchanges.join(","), settings.indexes.join(","), settings.materials.join(",")].join("|"),
    async () => {
      if (!isInitialized.value) return;
      marketDataController?.abort();
      const controller = new AbortController();
      marketDataController = controller;
      try {
        await fetchMissingMarketData({settings, runtime, fetchAdapter}, controller.signal);
      } catch (err) {
        log("VIEWS AppIndex: fetching newly selected market data failed", err, "warn");
      } finally {
        if (marketDataController === controller) marketDataController = null;
      }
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
  if (!isInitialized.value) return [];
  const status = appAdapter.getStatus({records, settings, runtime});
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

let ratesController: AbortController | null = null;

/**
 * Re-fetches the FX rates; `refreshExchangeRates` invalidates the quote cache
 * itself, so the next render (and `CompanyContent`'s divisor watcher) picks
 * them up.
 *
 * Shared by the `displayCurrency` and `settings.service` watchers below, one
 * abort controller for both: whichever of the two fires most recently wins,
 * and an in-flight fetch a newer trigger supersedes is simply discarded
 * rather than racing its write-back against the newer one's.
 *
 * Does not call `clearStocksPages()` after the await: by then
 * `CompanyContent`'s divisor watcher has started its re-fetch, and a clear
 * would discard it. `refreshExchangeRates` clears in the same step as each
 * divisor write instead.
 */
async function refreshRates(): Promise<void> {
  ratesController?.abort();
  const rates = new AbortController();
  ratesController = rates;

  try {
    await appAdapter.refreshExchangeRates(
        {records, settings, runtime},
        rates.signal
    );
  } catch (err) {
    // Non-critical, exactly like Phase 3 at boot: the app is fully usable with
    // stale-or-absent rates, and `resolveBaseExchangePairs` has already reset
    // both divisors to 1, so nothing converts with the previous currency's rate.
    log("VIEWS AppIndex: refreshing exchange rates failed", err, "warn");
  } finally {
    if (ratesController === rates) ratesController = null;
  }
}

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
  // Boot owns the first fetch: loading the accounts in Phase 2 already changes
  // `displayCurrency`, and Phase 3 fetches for the resolved currency.
  if (!isInitialized.value) return;
  await refreshRates();
});

/**
 * Re-fetches FX rates too when the quote provider changes, not just the
 * quote cache — and always clears the cache/cache-invalidation markers
 * either way.
 *
 * Both FX writers skip when `settings.service === "none"`, a user-selectable
 * provider. Switching from it to a real provider must therefore fetch the
 * divisors, or quotes would show unconverted.
 *
 * Only calls `refreshRates` once initialized, matching the `displayCurrency`
 * watcher's own guard: `settings.service` is assigned during boot's
 * `settings.load()`, which fires this watcher before Phase 3 has run, and
 * `refreshRates` would otherwise race Phase 3's own fetch.
 */
watch(() => settings.service, async () => {
  fetchAdapter.clearCache?.();
  if (isInitialized.value) {
    await refreshRates();
  } else {
    runtime.clearStocksPages();
  }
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
        {records, settings, runtime},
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
    void hostPermissions.check();
    void remindToBackUp();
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

/**
 * Every account, booking and stock lives only in this browser profile. Once
 * per app start, remind the user to export when no backup was ever made or
 * the last one is old (see isBackupReminderDue). Persistent until dismissed:
 * a toast that vanishes before it is read would defeat the point.
 */
async function remindToBackUp(): Promise<void> {
  if (!isBackupReminderDue(settings.lastExport, Date.now(), records.accounts.items.length > 0)) return;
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
}

const onRetryInit = async (): Promise<void> => {
  if (isRetrying.value) return;
  isRetrying.value = true;
  try {
    await runInitialization();
  } finally {
    isRetrying.value = false;
  }
};

/**
 * Closes the IndexedDB connection when the page goes away.
 *
 * Lives on the app shell, not a route component: the connection belongs to the
 * page, whichever route is showing.
 *
 * `beforeunload`, not `pagehide`: `pagehide` also fires when the page enters the
 * back/forward cache, and a restored page would be left with a closed
 * connection (only boot ever connects).
 *
 * Not `{once: true}`: `beforeunload` can fire more than once for one document
 * when a navigation is started and then canceled, and a one-shot listener would
 * silently not be there the second time.
 */
const onBeforeUnload = (): void => {
  log("VIEWS AppIndex: onBeforeUnload");
  void databaseAdapter.disconnect();
};

onBeforeMount(async () => {
  log("VIEWS AppIndex: onBeforeMount");
  window.addEventListener("beforeunload", onBeforeUnload);
  await runInitialization();
});

onUnmounted(() => {
  window.removeEventListener("beforeunload", onBeforeUnload);
  if (controller) {
    controller.abort();
  }
  ratesController?.abort();
  marketDataController?.abort();
});

log("VIEWS AppIndex: setup", window.location.href, "info");
</script>

<template>
  <v-app :flat="true">
    <template v-if="isInitialized">
      <!--
        Non-critical: the app works without market data, so this informs rather
        than blocks. Closable, because a user who has read it once should not
        keep being told for the rest of the session.
      -->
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
        <template #append>
          <v-btn
              id="grant-host-permissions"
              :loading="hostPermissions.isRequesting.value"
              color="warning"
              variant="elevated"
              @click="hostPermissions.grant()">
            {{ t("views.appIndex.hostPermissionsGrant") }}
          </v-btn>
        </template>
      </v-alert>
      <v-alert
          v-if="degradedFetch.length > 0 && !degradedDismissed"
          :text="degradedText"
          :title="t('views.appIndex.fetchDegraded')"
          closable
          density="compact"
          type="warning"
          variant="tonal"
          @click:close="degradedDismissed = true"/>
      <RouterView name="title"/>
      <RouterView name="header"/>
      <RouterView name="info"/>
      <v-main>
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
