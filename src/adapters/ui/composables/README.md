# Composables Layer

This folder contains Vue composables that coordinate UI workflows and connect UI components to stores and services.
Composables orchestrate behavior; they should not contain domain-heavy business rules.

## Purpose

Composables in this project are responsible for:

- Converting service calls into reactive UI-facing state.
- Coordinating store updates with service operations (and guarding long-running dialog flows).
- Managing form state and mapping between view models and domain/database models.
- Providing typed convenience access to DI-provided adapters (`useAdapters`).

Repositories are reached through `useAdapters().repositories` directly — there is
deliberately no `useRepositories` wrapper. One existed, documented here as the
intended route, but nothing ever called it: every consumer destructured
`repositories` off `useAdapters()` instead, so the documentation asserted a
convention the code did not follow.

## File Overview

### Forms and Dialogs

- `useForms.ts`: Form managers for initialization and reset. Delegates data mapping to
  `src/domain/mapping/formMapper.ts`. Also `creditDebitPair`, the two-way `{credit, debit}` model
  `BookingForm` binds each `CreditDebitFieldset` to.
- `useDialogGuards.ts`: Guard logic for dialog flows (validation, loading, reconnection checks).
- `useExportDialog.ts`: Controller for the export-database dialog (`useExportDatabaseDialogController`).
- `useImportDialog.ts`: Controller for the import-database dialog (`useImportDatabaseDialogController`), including
  rollback handling.

### Integration Helpers

- `useFavicon.ts`: Reactive favicon loading interface. Delegates fetch logic to
  `src/adapters/driven/faviconAdapter.ts`.
- `useUrl.ts`: Reactive URL parsing interface. Delegates parsing logic to `src/domain/utils/url.ts`.
- `useOnlineStockData.ts`: Online market-data loading for the portfolio view (fetching min/rate/max and date data,
  writing results back to the stocks store; `AppIndex.vue` owns cache invalidation). Takes the caller's `t` as a
  parameter (`useOnlineStockData(t)`) instead of calling `useI18n()`, since it is also invoked from the plain
  composable `useHeaderBarActions(t)`, outside a component's `setup()`.

### UI Interaction

- `useMenu.ts`: Menu action execution, and the temporary color of a row's menu button while its menu is open.
- `useCompactLayout.ts`: Which layout fits the window (`compact`, `narrow`, `short`), for phones and small windows.
- `useKeyboardShortcuts.ts`: Registration and cleanup of global keyboard shortcuts.
- `useHeaderBarActions.ts`: Header bar icon/action handling (dialog opening, online data refresh).
- `bookingFilter.ts`: Period and booking-type filter of the same table, applied to the rows before the table gets
  them, so the search narrows down what the filter leaves.
- `bookingSearch.ts`: Search configuration for `HomeContent`'s bookings table — filter keys plus the
  custom-key-filter that makes the booking-type and company columns searchable by their displayed names, the
  Debit/Credit columns searchable by their locale-formatted text rather than the raw number, and
  the Datum column searchable by its locale-formatted short date (plus the raw ISO year, still).
  These five keys share one function (a Vuetify `filterMode="union"` quirk requires every registered
  `customKeyFilter` to agree, not an independent OR across each — see the file's own doc comment).
  Not a `use*` composable — it holds no reactive state; it lives here because it is a plain module
  rather than a `.vue` screen, and because being importable is what lets it be tested against
  Vuetify's real filter.
- `currencyParsing.ts`: Pure locale-aware parsing (`parseCurrency`, `getSeparators`) behind
  `CurrencyInput.vue`'s text field, extracted for the same reason as `bookingSearch.ts` — a
  `<script setup>` block isn't importable, and this had no test coverage otherwise. An amount typed with the
  other locale's separators (`12,50` in an English UI) is recognized where it cannot be grouping; `12,345`
  stays ambiguous and follows the locale.
- `holdingSweep.ts`: `planHoldingSweep`, the page/stock selection behind `CompanyContent`'s holding sweep —
  every default-order page with a holding, minus stocks whose quotes are still fresh (per stock, not per
  page number, since the table's sorted pages share numbers but not stocks). Extracted for the same reason
  as `currencyParsing.ts`.
- `companyQuoteLoader.ts`: `createCompanyQuoteLoader`, the quote-loading orchestration behind `CompanyContent` —
  the holding sweep (built on `planHoldingSweep`), the visible-rows fetch, the refresh after a rate or provider change, and the two
  abort controllers that keep a page change from canceling the sweep. A visible-rows fetch also catches up on
  holdings that an aborted one left without a quote. Dependencies are injected; the component
  keeps only the Vue wiring (rate and provider `watch`, lifecycle hooks, page clamp). Extracted so it can be tested.
- `stockQuoteRefresh.ts`: `refreshStockQuote`, the post-save quote refresh shared by `AddStock`,
  `UpdateStock` and `FadeInStock` (both loading flags, never throws), and `refreshQuoteIfIsinChanged`, `UpdateStock`'s refresh
  after an ISIN correction. Extracted so it can be tested and so the dialogs cannot drift apart.
- `accountingRows.ts`: `buildAccountingRows`, `accountingYearIds`, `isAllYears` — the rows of `ShowAccounting`:
  which booking types are paginated, which are pinned below on every page (Buy, Sell, Fees, Taxes, Sum,
  Win/Loss), and how each is styled. Pure; extracted so it can be tested (W14).
- `useAccountSwitch.ts`: `TitleBar`'s account switcher — loading the selected account's records, persisting the
  choice with its storage-echo announcement, and reverting both the setting and the records when a step fails,
  to the last *confirmed* account (which follows other writers of the setting). Also `accountSwitcherLabel`.
  Extracted so the rollback and stale-selection paths can be tested (W14).
- `useResetStorage.ts`: the "reset settings" action behind `HomeContent`'s Ctrl+Alt+R — its open-dialog and
  busy-confirmation guards, keeping the last-export time and the remembered FX rates, re-adopting the first account when the reset leaves
  none selected, and keeping settings and record stores consistent when that fails. Extracted so it can be
  tested (W14).
- `useDynamicList.ts`: adding to and removing from the options page's stock-exchange and currency-pair lists
  (`DynamicList`) — normalizing, the duplicate check, the currency-pair format, and refusing a pair the rate
  source cannot quote before it is saved. Extracted so it can be tested (W14).
- `useConnectionStatus.ts`: `TitleBar`'s connectivity indicator — the probe, its stale-answer guard, and the
  browser's `online`/`offline` events; exposes the state with its icon, color and label. Extracted for the
  same reason.
- `externalDataLoader.ts`: `createExternalDataLoader`, which loads exchange rates and market data after the app is
  shown, and again when the currency, provider or selection changes. Sets `runtime.areRatesPending` while the rates
  are fetched again, which quotes wait for. Extracted for the same reason.
- `marketDataTopUp.ts`: `fetchMissingMarketData`, which fetches the info-bar values that are selected on the options
  page but have no value yet. Fetches nothing while the quote service is deactivated.
- `companyViewGuard.ts`: `watchCompanyViewGuard`, which leaves the company view when the active account has no depot.
- `useHostPermissions.ts`: `AppIndex`'s banner for manifest host permissions the browser has not granted
  (Firefox does not grant one an update adds), and the request that grants them from the banner's button.

## Conventions

1. Keep domain/business rules in `src/domain/*`; composables orchestrate, they do not own core business logic.
2. Prefer moving multistep workflows into `src/app/usecases/*` (dialogs/views call usecases; composables stay
   UI-focused).
3. Prefer structured error propagation (`AppError` or domain-specific errors), then map errors to user feedback.
4. Prefer `alertAdapter` (via components/dialogs) for foreground feedback; use system notifications only when background
   visibility is required.
5. Always clean up effects (`onUnmounted`): listeners, timers, intervals, and subscriptions.
6. Route persistence writes through domain validation before `add`/`update`.

## Testing Guidance

- Test pure helper logic without the Vue runtime whenever possible.
- Stub browser globals for composables that depend on WebExtension APIs.
- Verify mapping/normalization behavior in `useForms` to protect DB contract stability.
- Assert cleanup behavior for composables that register listeners or timers.

## Directory Structure

### Files

- `accountingRows.ts`: buildAccountingRows, accountingYearIds, isAllYears, HIGHLIGHT_NAME_CLASS, AccountingRowsInput
- `bookingFilter.ts`: filterBookings, isPeriodReversed, BookingFilter
- `bookingSearch.ts`: BOOKING_SEARCH_KEYS, createBookingSearchFilter
- `companyQuoteLoader.ts`: createCompanyQuoteLoader, toStockIds, CompanyQuoteLoaderDeps
- `companyViewGuard.ts`: watchCompanyViewGuard
- `currencyParsing.ts`: getSeparators, parseCurrency
- `externalDataLoader.ts`: createExternalDataLoader, ExternalDataLoaderDeps
- `holdingSweep.ts`: planHoldingSweep, HoldingSweepRequest
- `marketDataTopUp.ts`: fetchMissingMarketData, MarketDataTopUpDeps
- `stockQuoteRefresh.ts`: refreshStockQuote, refreshQuoteIfIsinChanged, QuoteRefreshDeps, QuoteRefreshRuntime
- `useAccountSwitch.ts`: useAccountSwitch, accountSwitcherLabel, AccountSwitchDeps
- `useCompactLayout.ts`: useCompactLayout
- `useConnectionStatus.ts`: useConnectionStatus, ConnectionState, ConnectionStatusDeps
- `useHostPermissions.ts`: useHostPermissions, hostOfPattern, HostPermissionsDeps
- `useResetStorage.ts`: useResetStorage, ResetStorageDeps
- `useDialogGuards.ts`: useDialogGuards
- `useDynamicList.ts`: useDynamicList, DynamicListDeps
- `useExportDialog.ts`: useExportDatabaseDialogController
- `useFavicon.ts`: useFavicon
- `useForms.ts`: createStockFormManager, createAccountFormManager, createBookingFormManager,
  createBookingTypeFormManager, creditDebitPair, StockFormManager, ...
- `useHeaderBarActions.ts`: useHeaderBarActions
- `useImportDialog.ts`: useImportDatabaseDialogController
- `useKeyboardShortcuts.ts`: useKeyboardShortcuts
- `useMenu.ts`: useMenuHighlight, useMenuAction, RowMenuActionType
- `useOnlineStockData.ts`: useOnlineStockData
- `useUrl.ts`: useUrl

