# Source Root (`src/`)

This folder contains the full WebExtension application: Vue UI, domain logic, infrastructure services, and localized
strings.

The project uses the `@` path alias for `src/` (example: `@/adapters/driven/alertAdapter`).

## Layout

The source is organized into three layers:

### `domain/` — Pure business logic

- `domain/`: Business logic, validation, mapping, and error definitions.
- `domain/constants/`: Static configuration and stable identifiers used across layers.
- `domain/constants.ts`: Barrel re-export for constants.
- `domain/importExport/`: Domain-level import/export helpers (`validator.ts`, `backupSettings.ts`, `encryptedBackup.ts`).
- `domain/logic.ts`: Pure domain calculations (e.g., depot totals).
- `domain/startupPin.ts`: Rules of the startup PIN (format, waits after wrong PINs).
- `domain/mapping/`: Data mapping helpers (`formMapper.ts`).
- `domain/types/`: Layer-focused type modules:
    - `domain.ts` — persisted domain records.
    - `adapter.ts` — adapter/repository/DB-payload types.
    - `backup.ts` — backup file shape.
    - `ui.ts` — UI-facing form/alert option shapes (Vue/Vuetify boundary).
    - `uiLayer.ts` / `uiLayer/` — UI/store/component type surface.
- `domain/types.d.ts`: Public type surface (re-exports) used via `@/domain/types`.
- `domain/utils/`: Shared utilities (`url.ts`, `utils.ts`).
- `domain/validation/`: Validation rules, messages, duplicate checks, and validators.

### `app/` — Application orchestration

- `app/usecases/`: Multi-step workflows called by dialogs and views.

### `adapters/` — Adapter wiring

- `adapters/container.ts`: Full DI surface for app/options contexts.
- `adapters/containerBackground.ts`: Minimal DI surface for the background context (keeps bundle small).
- `adapters/context.ts`: `provideAdapters` / `useAdapters` — Vue DI bridge for the adapter surface.

### `adapters/ui/` — UI-facing adapters

- `adapters/ui/components/`: Reusable UI components and dialogs.
- `adapters/ui/views/`: Top-level screens (route targets and layout shells).
- `adapters/ui/composables/`: Vue composables for UI-facing orchestration.
- `adapters/ui/stores/`: Pinia state stores (leaf stores + aggregation stores `accounting`, `portfolio` + hub
  `recordsHub`).
- `adapters/ui/plugins/`: Vue plugin setup (Vuetify, Pinia, Router, i18n, themeSync, global components).
- `adapters/ui/entrypoints/`: HTML + TS entry points for app/options/background.
- `adapters/ui/assets/`: Static assets bundled by Vite.
- `adapters/ui/_locales/`: Translations (`messages.json` for WebExtension i18n, `gui.json` for Vue i18n).
- `adapters/ui/style.css`: Global styles.
- `adapters/ui/validationAdapter.ts`: Vuetify form validation rules (IBAN/ISIN/SWIFT checks, required/length/regex
  rules).

### `adapters/driven/` — Service-facing adapters

- `adapters/driven/database/`: IndexedDB persistence engine with connection management, transaction orchestration,
  schema setup (no data migrations; an older database is refused), and per-entity repositories under
  `database/repositories/`.
- `adapters/driven/fetch/`: Network I/O layer with per-provider scrapers under `fetch/providers/`, shared HTTP utilities
  (`httpClient.ts`, `httpCache.ts`), and provider helpers (`providerUtils.ts`).
- `adapters/driven/*Adapter.ts`: Individual adapter implementations (app, alert, browser, favicon, importExport,
  pin, storage, task).

## How Things Fit Together

- UI (`adapters/ui/views/`, `adapters/ui/components/`) reads/writes state via `adapters/ui/stores/`, uses
  `adapters/ui/composables/` for UI helpers, and calls `app/usecases/` for multistep workflows.
- `adapters/driven/` adapters perform I/O (IndexedDB, network, file download, etc.) and call into `domain/` for
  rules/validation.
- `domain/` defines stable rules and helper logic (including `AppError` + `ERROR_DEFINITIONS`).
- All adapters are wired via `adapters/container.ts` / `adapters/containerBackground.ts` and exposed to Vue via
  `adapters/context.ts`.

## Useful Commands (from repo root)

- TypeScript: `npm run test:typescript`
- Unit tests: `npm run test:unit`
- Lint: `npm run lint`
- Build: `npm run build:dev` / `npm run build:prod`

## Architecture

KontenManager is a Firefox web extension (Manifest V3) for managing investment portfolios. Users
track accounts, stocks, and bookings (transactions), and the extension fetches live market data
from several financial data providers. This section is the detailed architecture & developer guide
— it was originally the standalone `src/ARCHITECTURE.md`; it now lives here since this is the
first file a developer opens for a `src/`-wide overview, and there's no longer a second document to
keep in sync with it.

### Table of Contents

1. [Technology Stack](#1-technology-stack)
2. [Directory Structure](#2-directory-structure)
3. [Architecture Layers](#3-architecture-layers)
4. [Extension Contexts](#4-extension-contexts)
5. [Startup Flow — App Context](#5-startup-flow--app-context)
6. [Startup Flow — Background Context](#6-startup-flow--background-context)
7. [Startup Flow — Options Context](#7-startup-flow--options-context)
8. [Dependency Injection](#8-dependency-injection)
9. [State Management](#9-state-management)
10. [Database](#10-database)
11. [Fetch Adapter & Online Data](#11-fetch-adapter--online-data)
12. [Browser Storage & Settings](#12-browser-storage--settings)
13. [Backup & Restore](#13-backup--restore)
14. [Alert System](#14-alert-system)
15. [Routing & Views](#15-routing--views)
16. [Key Architectural Patterns](#16-key-architectural-patterns)
17. [Adding a Feature — Checklist](#17-adding-a-feature--checklist)

---

### 1. Technology Stack

| Concern           | Technology                                |
|-------------------|-------------------------------------------|
| Extension format  | Firefox Manifest V3                       |
| UI framework      | Vue 3 (Composition API, `<script setup>`) |
| Component library | Vuetify 4                                 |
| State management  | Pinia                                     |
| Routing           | Vue Router 5 (hash history)               |
| Localization      | Vue I18n                                  |
| Database          | IndexedDB (via custom repository layer)   |
| Build             | Vite                                      |
| Testing           | Vitest (unit) · Playwright (E2E)          |
| Language          | TypeScript (strict)                       |

---

### 2. Directory Structure

```
src/
├── adapters/                   ← everything framework- or browser-specific
│   ├── container.ts            ← composition root for the app/options contexts
│   ├── containerBackground.ts  ← minimal composition root for the background context
│   │
│   ├── ui/                     ← drives the application (UI layer)
│   │   ├── entrypoints/        ← bootstrap scripts (app.ts, background.ts, options.ts)
│   │   │                          and corresponding HTML shells
│   │   ├── views/              ← page-level Vue components (AppIndex, CompanyContent, …)
│   │   ├── components/         ← reusable Vue components and dialog components
│   │   ├── stores/             ← Pinia stores (settings, runtime, records, …)
│   │   ├── composables/        ← Vue composables (useOnlineStockData, useExportDialog, useImportDialog, …)
│   │   ├── plugins/            ← Vue plugins (pinia, router, i18n, vuetify, themeSync, …)
│   │   ├── _locales/           ← i18n translation files (de, en)
│   │   └── validationAdapter.ts ← Vuetify form validation rules (ISIN / IBAN / BIC checks, …)
│   │
│   ├── context.ts              ← Vue provide/inject bridge (provideAdapters / useAdapters)
│   │
│   └── driven/                 ← driven by the application (infrastructure layer)
│       ├── alertAdapter.ts     ← alert / feedback adapter
│       ├── appAdapter.ts       ← app initialization (storage, database) and market data
│       ├── backupCrypto.ts     ← encryption of password-protected backups
│       ├── browserAdapter.ts   ← browser API wrapper (tabs, windows, downloads, …)
│       ├── faviconAdapter.ts   ← favicon URLs with fallback providers
│       ├── fetchAdapter.ts     ← market-data HTTP adapter (multi-provider + cache)
│       ├── importExportAdapter.ts ← backup serialization & validation
│       ├── pinAdapter.ts       ← startup PIN: store and check
│       ├── storageAdapter.ts   ← browser.storage.local wrapper
│       ├── taskAdapter.ts      ← database connection guard
│       ├── types.ts            ← re-exports of shared adapter types
│       └── database/           ← IndexedDB: connection, repositories, schema setup,
│                                  transactions, batch operations, health checks
│
├── app/                        ← application core (framework-agnostic)
│   └── usecases/               ← use-case functions (accounts, stocks, bookings, bookingTypes)
│       ├── backup/             ← export / import use cases and their helpers
│       ├── records/            ← records store initialization (init.ts)
│       ├── ports.ts            ← port interfaces consumed by use cases
│       └── portAdapters.ts     ← adapts Pinia stores to port interfaces
│
└── domain/                     ← pure business rules (no framework, no browser)
    ├── constants/              ← INDEXED_DB, BROWSER_STORAGE, CACHE_POLICY, BOOKING_TYPE_ROLE, …
    ├── types/                  ← all TypeScript interfaces (AccountDb, StockItem, …)
    ├── errors.ts               ← AppError class and error definitions
    ├── logic.ts                ← pure domain calculations (e.g. FIFO cost basis, depot totals)
    ├── startupPin.ts           ← rules of the startup PIN
    ├── importExport/           ← import/export transform & validation helpers
    ├── mapping/                ← form ↔ domain data mapping helpers
    ├── utils/                  ← pure utility functions (isoDate, toNumber, log, sanitizeExternalUrl, …)
    └── validation/             ← checksum validators (ISIN, IBAN, BIC), Vuetify rules,
                                   duplicate checks, referential-integrity checks

tests/
├── unit/                       ← Vitest unit & integration tests
├── e2e/                        ← Playwright end-to-end tests
├── extension/                  ← test of the packaged .xpi in a real Firefox
└── live/                       ← opt-in scraper checks against the real websites
```

---

### 3. Architecture Layers

The project follows **hexagonal architecture** (ports & adapters). Dependencies always point inward:
`adapters → app → domain`. No layer may import from a layer outside it.

```
┌─────────────────────────────────────────────────────┐
│                      adapters/                       │
│                                                     │
│   ui/                ──────►   driven/              │
│   (UI, stores,                 (DB, HTTP, storage,  │
│    composables)                 browser APIs)        │
│         │                           │               │
│         └──────────┬────────────────┘               │
│                    ▼                                │
│              app/usecases/                          │
│            (orchestration,                          │
│             port interfaces)                        │
│                    │                                │
│                    ▼                                │
│                 domain/                             │
│           (types, constants,                        │
│            pure logic)                              │
└─────────────────────────────────────────────────────┘
```

The **architecture test** (`tests/unit/architecture.test.ts`) enforces these rules at CI time:

- UI code (`ui/components`, `views`, `composables`, `plugins`) must not import concrete driven services — only `context`
  (service locator) and
  `types`.
- Only `entrypoints/` and `driven/` may import the DI container.
- Use cases must not import Vue, Pinia, or anything from `@/adapters/` — the inward-pointing rule, checked against
  parsed import specifiers rather than by regex over the file text.

---

### 4. Extension Contexts

A Firefox extension runs in **three isolated JavaScript contexts**. Each has its own entry point and its own composition
root.

| Context        | Entry point                             | HTML shell        | Purpose                                          |
|----------------|-----------------------------------------|-------------------|--------------------------------------------------|
| **App**        | `adapters/ui/entrypoints/app.ts`        | `app.html`        | The app, in its own browser tab                  |
| **Background** | `adapters/ui/entrypoints/background.ts` | `background.html` | Event page: lifecycle events + toolbar click     |
| **Options**    | `adapters/ui/entrypoints/options.ts`    | `options.html`    | Extension settings page                          |

Contexts cannot share JavaScript objects; they communicate via
`browser.storage.local` and `browser.runtime`.

---

### 5. Startup Flow — App Context

```
adapters/ui/entrypoints/app.ts
│
├─ createAdapters()          ← build the full adapter container
├─ ensureSingleAppTab(browserAdapter), then acquireAppLock()
│       ├─ another app tab already open → focus it, close this tab, STOP (no mount)
│       └─ this tab is the sole/surviving one → continue
├─ createAppPinia(adapters)  ← create Pinia, wire store deps, configure alert sink
├─ createI18nPlugin(...)
├─ provideAdapters(app, adapters)   ← make adapters available to the Vue tree
├─ app.use(pinia, i18n, router, vuetify, components)
├─ startThemeSync(...)
└─ app.mount("#app")
        │
        └─ AppIndex.vue  onBeforeMount
               │
               ├─ pinAdapter.status()    ← with a startup PIN: LockScreen.vue until it is entered
               │
               ├─ appAdapter.initializeApp(stores, translations, signal)
               │      │
               │      ├─ Phase 1 — Storage
               │      │     storageAdapter.getStorage()
               │      │     settingsStore.init(storageData)
               │      │
               │      └─ Phase 2 — Database
               │            databaseAdapter.connect()
               │            databaseAdapter.getAccountRecords(activeAccountId)
               │            recordsStore.init(dbData, translations)
               │
               ├─ isInitialized = true   ← the app is shown
               │
               └─ externalDataLoader.loadAll() → appAdapter.fetchExternalData()
                      (in the background, non-critical, allSettled)
                            fetchAdapter.fetchExchangesData()
                            fetchAdapter.fetchIndexData()
                            fetchAdapter.fetchMaterialData()
```

**Key points:**

- Phases run sequentially. Storage must succeed before the database is opened; the database must be ready before records
  are loaded.
- With a startup PIN, neither phase runs before the PIN was entered (`components/LockScreen.vue`), so no account data is
  in memory until then. If the PIN cannot be read, the app stays closed. Without a PIN, the app offers to create one
  after the start, unless a backup is due. The PIN does not encrypt the database.
- The app does not wait for the network. Exchange rates and market data load after it is shown
  (`composables/externalDataLoader.ts`), because on a network that never answers they take until the requests time
  out. Meanwhile `runtime.isExternalDataPending` is true: quotes wait for the rates before they are converted, and
  the degraded-fetch banner stays hidden. A changed currency, provider or selection starts a running load over.
  With the provider `none` the banner never appears: nothing was requested.
- An `AbortController` is created in `AppIndex` and canceled in `onUnmounted`, so in-flight requests are aborted on
  navigation.
- A spinner is shown until `isInitialized` becomes `true`.
- **At most one app tab is allowed to exist at a time** — `records`/`settings` are plain in-memory Pinia state with no
  cross-tab synchronization. So two simultaneously open app tabs could silently drift out of sync with each other (and
  with the database) as each make its own independent writes. Rather than reconciling that state across tabs,
  `ensureSingleAppTab()` (`entrypoints/singleTabGuard.ts`) prevents a second one from ever mounting: if another app tab
  is already open, this tab focuses it and closes itself instead of proceeding. A deterministic tie-breaker (lowest tab
  id survives) is used so two tabs opened at nearly the same moment independently agree on the same outcome. This
  complements `background.ts`'s `onClick` handler below, which only cleans up duplicates reactively on a toolbar click;
  this check also catches a tab opened any other way (duplicated tab, manual navigation to the app URL, a browser
  session restore reopening more than one saved app tab). A page the browser restores from its back/forward cache does
  not start again, so `reloadWhenRestoredFromCache()` (same module) reloads it, which runs the check.
  Firefox for Android may leave open tabs out of `tabs.query`, so `acquireAppLock()` (same module) then takes a Web
  Lock that only one running app tab can hold. If another tab keeps it, this one shows "already open" and does not mount.

---

### 6. Startup Flow — Background Context

```
adapters/ui/entrypoints/background.ts
│
├─ createBackgroundAdapters()   ← minimal container: browserAdapter + storageAdapter only
│
├─ browserAdapter.runtimeOnInstalled(onInstall)
│       └─ storageAdapter.installStorageLocal()
│               └─ writes all BROWSER_STORAGE defaults on first install / update
│
├─ initDebugLogs()   ← reads BROWSER_STORAGE.DEBUG_LOGS directly and calls
│                        setRuntimeDebugLogs(); this context has no Pinia store
│                        to route it through settings.ts's watch the way
│                        app.ts/options.ts do, so it stays live via its own
│                        addStorageChangedListener instead
│
└─ browserAdapter.actionOnClicked(onClick)
        └─ tabsQuery() to find existing app tabs
               ├─ none found  → tabsCreate()  (opens a new tab)
               └─ found       → windowsUpdate() + tabsUpdate()  (focus the tab with the lowest id)
                                 + removeTab() for any duplicate tabs
```

There's no WebExtension API to remove or disable a native browser context-menu item, so the "Duplicate Tab" action
can't be blocked. The duplicate closes itself at startup instead (`ensureSingleAppTab()`, see §5), after about 0.1 s.
The background does not watch for new tabs: Firefox reports a duplicated tab as `about:blank` at creation, so it could
not be recognized there. None of this needs the `tabs` permission, because an extension may always see its own pages.

The background bundle is deliberately kept small: only `browserAdapter` and
`storageAdapter` are included to avoid pulling in the full adapter graph.

---

### 7. Startup Flow — Options Context

```
adapters/ui/entrypoints/options.ts
│
├─ createAdapters()
├─ createAppPinia(adapters)
├─ provideAdapters(app, adapters)
├─ app.use(pinia, i18n, vuetify)
├─ useSettingsStore(pinia).load()   ← manual init (no appAdapter bootstrap)
├─ startThemeSync(...)
└─ app.mount("#options")
        └─ OptionsIndex.vue
```

The options page skips the app's startup phases: no database connection, no records loading. Only settings are
initialized so the preference tabs can read and persist values.

---

### 8. Dependency Injection

The project uses two complementary DI mechanisms:

#### 8.1 Service container (composition root)

`src/adapters/container.ts` creates all secondary adapters and returns them as a plain object:

```typescript
const adapters = createAdapters(overrides)
// { browserAdapter, databaseAdapter, fetchAdapter, alertAdapter,
//   storageAdapter, repositories, appAdapter, … }
```

`overrides` accepts test doubles for any adapter, enabling unit tests without real IndexedDB or network calls.

`container.ts` and its background counterpart `containerBackground.ts` are the **only** files allowed to import concrete
adapter implementations. Everything else receives adapters through the mechanisms below.

#### 8.2 Vue provide / inject (for components and composables)

```typescript
// entrypoint
provideAdapters(app, adapters)  // context.ts

// any component or composable
const { fetchAdapter, alertAdapter } = useAdapters()
```

`useAdapters()` calls Vue's `inject()` internally. Because it uses Vue's injection system, it only works inside
`setup()` or a composable called from
`setup()`.

#### 8.3 Pinia symbol-based DI (for stores)

Stores cannot use `inject()` because they run outside Vue's component tree.
`src/adapters/ui/stores/deps.ts` provides a symbol-keyed side-channel:

```typescript
// wired once per Pinia instance (plugins/pinia.ts)
attachStoreDeps(pinia, { storageAdapter, alertAdapter })

// retrieved inside a store definition, via that store's own accessor
const { storageAdapter, alertAdapter } = getSettingsStoreDeps()
```

This avoids circular imports between stores and adapters.

Stores use a **per-store accessor** (`getSettingsStoreDeps()`), not the shared
`getStoreDeps()` it delegates to, so each store only "sees" what it actually
depends on — see the note in `stores/deps.ts`. Add a sibling accessor when a new
store needs dependencies.

#### 8.4 Alert sink (two-phase wiring)

`alertAdapter` is created before Pinia (because Pinia needs it), but rendering alerts requires `useAlertsStore`. The
wiring is deferred:

```typescript
// plugins/pinia.ts, after createPinia()
adapters.alertAdapter.configureAlertSink(() => useAlertsStore(pinia))
```

`alertAdapter` calls the sink lazily the first time feedback is requested, breaking the circular dependency.

---

### 9. State Management

#### Store overview

| Store          | Persistence             | Purpose                                                               |
|----------------|-------------------------|-----------------------------------------------------------------------|
| `settings`     | browser.storage.local   | User preferences (theme, provider, active account, pagination)        |
| `runtime`      | memory only             | Volatile UI state (current view, dialogs, exchange rates, page cache) |
| `recordsHub`   | memory (loaded from DB) | Hub: owns and coordinates all entity sub-stores                       |
| `accounts`     | memory                  | AccountDb items                                                       |
| `stocks`       | memory                  | Stock items (includes mutable online fields: mValue, mMin, mMax)      |
| `bookings`     | memory                  | BookingDb items                                                       |
| `bookingTypes` | memory                  | BookingTypeDb items                                                   |
| `portfolio`    | derived (computed)      | Active + passive stock lists; sumDepot calculation                    |
| `accounting`   | derived (computed)      | Per-account sums, gains, and yields                                   |
| `alerts`       | memory                  | Queue of pending alert messages for the AlertOverlay                  |
| `undo`         | memory                  | The one pending undo of the last deletion                             |

#### Settings auto-persistence

Every settings setter calls `storageAdapter().setStorage(key, value)` so preferences are durable across extension
restarts. Cross-context sync is handled by `addStorageChangedListener`: when the options page changes a setting, the app
context picks it up automatically.

#### Runtime quote freshness

`runtime.loadedStocksAt` maps a stock id to when its quote was last loaded; `isStockFresh(id, maxAgeMs)` decides
whether `CompanyContent`'s holding sweep may skip it. Freshness and the per-stock fetch claims
(`claimStocks`/`isStockClaimCurrent`) are keyed by **stock**, not by page number: the sweep pages through
`portfolio.active` in its default order while the visible-row refresh loads the table's sorted page, so one page number
names different stocks for the two. Everything is cleared by `clearStocksPages()` whenever the account, provider, or
pagination settings change, or a stock/booking write changes the holdings.

#### Records initialization

`recordsStore.init(dbData, translations)` populates all entity stores from the data returned by the database service. On
account switch the store calls
`clean()` then `init()` again with data for the new account.

---

### 10. Database

The extension stores all user data in **IndexedDB** (database name
`kontenmanager.db`, current schema version 31 — `INDEXED_DB.CURRENT_VERSION`).
`INDEXED_DB.MIN_SUPPORTED_VERSION` is 30 (31 only removed unused indexes, so the records are the same): backups written by older schema versions are rejected
on import (since 2026-12-20; the import no longer converts older formats), and so are backups from a newer version than
`CURRENT_VERSION` (this build's field whitelist would silently drop what it added). A local IndexedDB at an older
version is refused on open as well: `migrator.ts` has no data migrations any more, only brings the stores and indexes to its `SCHEMA` table,
and throws for an existing database below `MIN_SUPPORTED_VERSION`, which aborts the upgrade and leaves it untouched.
The error carries its own code (`SERVICES.DATABASE.OLDER_VERSION`), which `connectionManager.ts` rejects with in place
of IndexedDB's bare AbortError, so `AppIndex.vue` explains it instead of offering a Retry — as for a newer database.
A future schema change needs its migration written anew.

#### Object stores

| Store          | Key   | Content                                                  |
|----------------|-------|----------------------------------------------------------|
| `accounts`     | `cID` | Bank / brokerage accounts (IBAN, BIC, logo URL)          |
| `stocks`       | `cID` | Securities (ISIN, symbol, company, URL, meeting dates)   |
| `bookings`     | `cID` | Transactions (buy, sell, dividend, fee, tax, …)          |
| `bookingTypes` | `cID` | Transaction type labels per account, each with a `cRole` |

#### Layers inside `driven/database/`

```
database/
├── databaseAdapter.ts      ← public API: connect(), disconnect(), getAccountRecords(), …
├── connectionManager.ts    ← opens / upgrades / closes the IDBDatabase
├── migrator.ts             ← creates stores/indexes; refuses a database older than the minimum
├── transactionManager.ts   ← wraps IDB transactions with Promise API
├── persistentStorage.ts    ← asks the browser not to evict the database
├── batchOperations.ts      ← atomic multi-step write operations
├── healthChecker.ts        ← integrity checks and repair routines
└── repositories/
    ├── baseRepository.ts   ← shared save / delete / query helpers
    ├── accountRepository.ts
    ├── stockRepository.ts
    ├── bookingRepository.ts
    ├── bookingTypeRepository.ts
    └── repositoryFactory.ts  ← creates all repositories from a single IDBDatabase instance
```

#### Booking-type roles

A booking type carries a semantic `cRole` (`BOOKING_TYPE_ROLE` in `domain/constants`): `buy`, `sell`,
`dividend`, or `other`. Domain logic resolves a type by role (`resolveTypeIdByRole` in `logic.ts`), never by a
fixed numeric `cID` — `cID` auto-increments globally rather than per account, so a hardcoded id is only ever
correct for the first depot account created in a given IndexedDB instance.

Rules that follow from this:

- Creating a depot account seeds Buy/Sell/Dividend types with explicit roles (`createDefaultBookingTypes` in
  `usecases/accounts.ts`). Flipping an existing account's `withDepot` on seeds
  only the roles it is still missing, so toggling it off and on again cannot create duplicates.
- A `buy` / `sell` / `dividend` role must stay **unique per account**. `updateBookingTypeUsecase` returns
  `{status: "roleConflict"}` rather than saving a second same-role type, because `resolveTypeIdByRole` resolves
  only the first match and bookings under any later duplicate would silently vanish from portfolio, invest, and
  dividend totals. `other` is exempt — arbitrarily many custom types are fine.
- Every booking type carries a valid `cRole`. `validateBookingType` stores a missing or unknown one as `other`, on
  import too; the export refuses to write a booking type without a valid role.
- The 5 tax/fee fields on a booking (`cSoli`, `cTax`, `cFee`, `cSourceTax`, `cTransactionTax`) are single signed
  columns (since schema 30), described below under §12.1 Currency.

#### Transactions

All multistep writes go through the transaction manager so they are atomic.
`databaseAdapter.atomicImport()` (through `executeAtomic()`) is the entry point for use-case–level operations across
several stores (e.g. importing a backup atomically replaces all four).

---

### 11. Fetch Adapter & Online Data

#### Providers

Four financial data providers are supported, plus a `none` entry that disables online price fetching (`FETCH.PROVIDERS`,
keyed `none` / `wstreet` / `goyax` / `ard` / `tgate`). Two were removed in 2026-12, and a stored setting for either is
reset to the default on install/update (`installStorageLocal`): Aktien-Check (`acheck`), whose site `m.aktiencheck.de`
went offline, and Finanzen.Net (`fnet`), whose Akamai bot protection answered the extension with a 403 on every path:

| Key       | Provider          | Key data                                      |
|-----------|-------------------|-----------------------------------------------|
| `none`    | Disabled          | no requests — online price fetching is off    |
| `wstreet` | Wallstreet-Online | min / current / max prices                    |
| `goyax`   | Goyax             | min / current / max prices                    |
| `ard`     | ARD               | min / current / max prices                    |
| `tgate`   | Tradegate         | current price only (min/max are not returned) |

`none` is a first-class, user-selectable option (it appears in `ServiceSelector` like any other), which is also
what the E2E suite selects so tests never hit the real network for quotes. It suppresses the per-stock
requests (quotes and dates) only — a page starts with the default provider, so the first load of exchanges / indexes / commodities runs before a test can select `none`, which is why
E2E tests additionally block external requests at the network layer (see `tests/README.md`).

The active provider is stored in `settings.service`. The fetch service routes requests to the correct provider and falls
back gracefully when a request fails. Meeting / quarterly-report dates do **not** follow the quote provider: they always
come from onvista.de, whose stock page (addressed by ISIN, `https://www.onvista.de/aktien/<ISIN>`) embeds a
`calendarEvents` JSON list (`fetchDateData` / `parseOnvistaDates` in `fetchAdapter.ts`). The one exception is `none`:
`useOnlineStockData` then asks for no dates either, so that no request names the user's stocks. onvista has no calendar for
some (mainly US/French) stocks; those read as "no dates", which leaves a still-future stored date untouched.

Commodity/material prices and market index levels do not follow `settings.service` either: they always come from
wallstreet-online.de, one page per selected instrument. finanzen.net, the source for these and for the dates above
until 2026-12, was removed together with its two settings (`sMarketDataService`, `sDatesService`), which
`installStorageLocal` now deletes (`RETIRED_STORAGE_KEYS`):

| Provider          | Materials (`fetchMaterialData`)                                                                                                                                                                                                                                                                                                                                                       | Indexes (`fetchIndexData`)                                                                                                                                                                                                |
|-------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------|
| Wallstreet-Online | One request per configured material (`fetchMaterialDataWstreet`, `providers/wstreetMaterials.ts`), scraping `wallstreet-online.de/rohstoffe/<slug>`. Only accepts a page whose quote is explicitly marked USD — a page quoted in index points ("PKT") instead of a real price is silently skipped rather than mislabeled. | One request per configured index (`fetchIndexDataWstreet`, `providers/wstreetIndexes.ts`), scraping `wallstreet-online.de/indizes/<slug>`. No currency check needed — index levels are plain points, not a currency amount. |

Both scrapers scope their DOM lookups to the page's `#quoteBoxMarker`, not a document-global selector: every
wallstreet-online.de instrument page also carries a "Kursleiste" ticker-ribbon widget (other instruments) above
the page's own quote box, and that widget's rows render a `.quote_currency` span of their own too (for the
%-change figure, literal text `"%"`). An unscoped `.quote_currency` lookup is what the materials fetcher
originally shipped with — it picked up the ribbon's `"%"` on every page, rejected every material as non-USD, and
left the InfoBar empty on every single load, not intermittently. `#quoteBoxMarker` scoping is what fixed it.

Three of the eighteen indexes previously configured (`straits`/Straits Times, `asx`/Australia All Ordinaries,
`rts`/RTS) were dropped from the app entirely rather than partially supported: wallstreet-online.de has no page
at all for the first two, and no live quote box for the third. Tin (`sn`) was dropped from materials for the
same reason (see `WSTREET_MATERIAL_SLUGS`' comment).

#### Cache layers

1. **HTTP response cache** (`driven/fetch/httpCache.ts`) — caches raw HTTP responses by URL with a configurable TTL
   (`CACHE_POLICY.DEFAULT_HTTP_TTL_MS`
   = 5 min, `CACHE_POLICY.QUOTE_TTL_MS` = 1 min).
2. **UI quote freshness** (`runtime.loadedStocksAt`) — tracks which stocks' quotes have been loaded within
   `CACHE_POLICY.ONLINE_RATES_MAX_AGE_MS`
   (1 min). The holding sweep re-fetches only stocks outside the window.

#### Online data flow

```
useOnlineStockData.loadOnlineData(page, {stockIds?})
│
├─ Resolve the stocks (stockIds, else a positional slice of portfolio.active)
├─ runtime.claimStocks(ids) — a newer call covering a stock supersedes this one for that stock
├─ Identify stocks needing date refresh (meeting / quarter day overdue)
│
├─ Promise.all([
│     fetchAdapter.fetchMinRateMaxData(isinList, getStorage),
│     fetchAdapter.fetchDateData(isinDatesNeeded)
│   ])
│
├─ Wait until no exchange-rate load is running
├─ Apply currency conversion
│     resolveDisplayCurrency(accounts, activeAccountId, settings.currency)
│       → the ACTIVE ACCOUNT's cCurrency (NOT the UI locale)
│     stockCur vs targetCur → divisor from runtime.curUsd / runtime.curEur,
│       or a rate fetched for any other quote currency
│     no rate → the stock keeps its previous prices, and a message names it
│
├─ Write mMin, mValue, mMax back into stocks.items (in place), only for stocks
│     this call still owns (runtime.isStockClaimCurrent)
│     (mChange is NOT written here — portfolio.active derives it)
├─ Write updated meeting / quarter dates back into stocks.items
├─ runtime.markStocksLoaded(ownedIds)
└─ Load stocks again whose claim clearStocksPages() removed meanwhile
```

`useOnlineStockData` exposes three functions:

- `loadOnlineData(page, {stockIds?})` — loads one page's stocks (or the given ids); it never skips fresh ones itself —
  only `CompanyContent`'s holding sweep consults freshness, per stock.
- `refreshOnlineData(page, {stockIds?})` — the same load, named for callers that force a reload.
- `refreshAllOnlineData()` — reloads every active stock, page by page.

Cache invalidation watchers run **once** in `AppIndex.vue` (not per call site — it is the app shell, so its watchers
live for the whole session, where a route component's exist only while that route is mounted):

```typescript
watch(() => settings.activeAccountId, () => runtime.clearStocksPages())
watch(() => settings.stocksPerPage,   () => runtime.clearStocksPages())

// Both of these need more than invalidation — see §12.1. They share one
// onRatesOutdated() (and its abort controller): whichever fires last wins.
watch(displayCurrency, async () => {
    if (!isInitialized.value) return          // the first load follows
    await externalData.onRatesOutdated()
})
watch(() => settings.service, async () => {
    fetchAdapter.clearCache?.()
    runtime.clearStocksPages()
    if (!isInitialized.value) return
    await externalData.onRatesOutdated()
    // Info-bar values the first load left out while the provider was "none".
    if (!runtime.isExternalDataPending) await externalData.onSelectionChanged()
})

// onRatesOutdated(): await appAdapter.refreshExchangeRates(...), which clears
// the stocks pages itself, in the same synchronous step as each divisor write.
```

---

### 12. Browser Storage & Settings

`browser.storage.local` holds user preferences as flat key-value pairs. All keys and their defaults are defined in
`domain/constants` as `BROWSER_STORAGE`:

| Key constant         | Default                  | Meaning                                       |
|----------------------|--------------------------|-----------------------------------------------|
| `ACTIVE_ACCOUNT_ID`  | `-1`                     | Currently selected account                    |
| `SKIN`               | `"ocean"`                | UI theme                                      |
| `SERVICE`            | `"wstreet"`              | Data provider                                 |
| `CURRENCY`           | `"EUR"`                  | Default currency for new accounts (see §12.1) |
| `BOOKINGS_PER_PAGE`  | `9`                      | Pagination                                    |
| `STOCKS_PER_PAGE`    | `9`                      | Pagination                                    |
| `DIVIDENDS_PER_PAGE` | `9`                      | Pagination                                    |
| `WIN_LOSS_PER_PAGE`  | `9`                      | Pagination                                    |
| `SUMS_PER_PAGE`      | `11`                     | Pagination                                    |
| `EXCHANGES`          | `["EURUSD"]`             | Displayed exchange rates                      |
| `INDEXES`            | `["dax", "dow"]`         | Displayed market indexes                      |
| `MATERIALS`          | `["au", "brent"]`        | Displayed commodity prices                    |
| `MARKETS`            | `["Frankfurt", "XETRA"]` | Displayed markets                             |
| `LAST_EXPORT`        | `0`                      | Time of the last export (epoch ms), for the backup reminder |
| `LAST_FX_RATES`      | `{}`                     | Last fetched base exchange rates (see §12.1)  |
| `DEBUG_LOGS`         | `false`                  | Runtime override for `log()`'s production gate (Options page "Diagnostics" tab) |

The startup PIN is stored under `sStartupPin` (`domain/startupPin.ts`), outside `BROWSER_STORAGE`: it has no default, is
not in the settings store and never in a backup. The settings reset (Ctrl+Alt+R) keeps it.

`storageAdapter.installStorageLocal()` writes all defaults on first install (or after an extension update that adds new
keys). This is called by the background script's `onInstalled` handler.

#### 12.1 Currency

**Currency is a property of the account, not of the UI language.** These are independent facts about a user — someone
can run an English-language browser and hold euros — and the app used to conflate them, deriving the currency from
`browserAdapter.getUserLocale()`. That put every eurozone user whose browser was not German onto USD and converted
their EUR quotes by the USD/EUR rate to get there.

Three pieces:

| Piece                      | Where                                | Role                                                                                       |
|----------------------------|--------------------------------------|--------------------------------------------------------------------------------------------|
| `AccountDb.cCurrency`      | per account, edited in `AccountForm` | What that account's booking amounts **are**, and the target a quote is converted into      |
| `BROWSER_STORAGE.CURRENCY` | app-level, edited in `OptionsIndex`  | Default for a newly created account; display fallback when no account is active            |
| `resolveDisplayCurrency()` | `domain/logic.ts`                    | The single definition combining the two — active account wins, app default is the fallback |

All three consumers read that one function, so the conversion target and the printed symbol cannot drift apart:

- `useOnlineStockData` — divides the fetched quote by the FX rate unless the quote is already in that currency.
- `appAdapter.fetchExternalData` — requests exactly the two pairs (`${currency}USD`, `${currency}EUR`) that the divisor
  chain can consume; the self-pair is dropped and its rate seeded to 1.
- `appAdapter.refreshExchangeRates` — the same pair derivation and write-back, callable on its own (both share
  `resolveBaseExchangePairs` / `applyBaseExchangeResult`, so the rule has one definition). See below for why.
- `appAdapter.updateExchangeRates` — current rates for the same display currency, before "Update quotes" loads the
  prices. Never resets a rate: a failed fetch keeps the one in use, and the degraded-fetch banner names its date.
- `plugins/currencySync.ts` — rewrites the i18n `currency`/`currency3` number formats via `mergeNumberFormat`, so all
  ~13 `n(value, "currency")` call sites stay correct without knowing about any of this.

**The divisors must be re-fetched when the display currency changes, not only at boot.** `runtime.curUsd`/`curEur` are
written by `fetchExternalData`, which runs once after the app is shown — so the pairs it fetches
come from whichever currency was active *then*, and the self-pair is seeded to `1`. Switching to an account with the
other `cCurrency` therefore left one divisor a stale rate and the other a `1` that no longer applied, and a EUR-quoted
stock displayed its EUR price verbatim as USD (or the mirror image). Silently: a stale rate looks like a valid one
downstream, and `currencySync` had already relabeled every figure with
the new symbol — so the label was right and the number was wrong.

`AppIndex` closes this with a watcher on `resolveDisplayCurrency(...)` — the same expression `currencySync` watches, so
the conversion target and the printed symbol cannot drift apart. Three details are load-bearing:

- **Both** divisors are reset on every resolve: the self-pair to `1`, the other one to `0`, "no rate". A failed fetch
  must not leave the previous currency's rate converting. Without a rate, whatever the quote currency,
  `useOnlineStockData` asks for it once more with each quote load, and if it is still missing keeps the previous
  prices and names the companies. While `refreshExchangeRates` runs
  (`runtime.areRatesPending`), quotes wait for it. Prices in the previous currency never survive the change: an account
  switch reloads the stocks, and `updateAccountUsecase` drops the prices when `cCurrency` changed.
- A pair fx-rate.net did not deliver (a rate of 0 counts as not delivered) falls back, in this order, to:
  1. the **ECB's daily euro reference rates** (`providers/ecb.ts`: one XML file, rates per 1 EUR, other pairs
     derived through EUR). Requested only after an fx-rate.net failure, and awaited *before* the divisor write, so
     the write stays one synchronous step. Daily, published on working days around 16:00 CET; not saved.
  2. the rate last fetched from fx-rate.net for **that same pair**, if at most `CACHE_POLICY.FX_LAST_GOOD_MAX_AGE_MS`
     (7 days) old. Each successful base-rate fetch is saved with its time in `storage.local`
     (`BROWSER_STORAGE.LAST_FX_RATES`, key `sLastFxRates`; pure helpers `readLastFxRates` / `rememberFxRates` /
     `fallbackFxRates` in `domain/logic.ts`). Only an exact pair match counts, so the previous currency's rate is
     never borrowed.

  `baseRatesOk` stays `false` either way, so the degraded-fetch banner still shows, and `runtime.baseRatesFallback`
  (`{source: "ecb" | "saved", asOf}`) gives it the source and date of the rate in use.
- `clearStocksPages()` runs **inside `refreshExchangeRates`, in the same synchronous step as each divisor write** (the
  reset, and the fetched or remembered result — the latter only when a divisor actually moved: after a failed
  fetch with no usable remembered rate the divisors do not move, the watcher does not fire again, and a second clear would discard the re-fetch it started after
  the reset). Not after the caller's `await`: by the time an `await` resumes, Vue's pre-flush
  has already run `CompanyContent`'s divisor watcher (below), whose re-fetch claimed its stocks — a later clear
  wiped those claims, the re-fetch's write-back was discarded, and the visible rows never repainted. Clearing first means
  that watcher's re-fetch is the one that counts. The clear is also what supersedes in-flight loads, since it clears every stock's claim (generations come from one
  store-wide counter that is never reset, so an in-flight load's number can match neither the missing entry nor any
  later re-claim, and its write-back is discarded). It only **invalidates freshness markers**, though — see the
  correction below for what actually repaints an already-mounted `CompanyContent`.
- The watcher is gated on `isInitialized`, because Phase 2 loading the accounts is itself a currency change and the first
  load already reads the value after it. While that load is running, a change starts it over.
- The `settings.service` watcher shares this same `onRatesOutdated()` (and its abort controller) rather than only
  invalidating caches: `"none"` is a selectable provider, and neither FX writer fetches while it's active (`refreshExchangeRates` only
  matches the rates to the display currency, from the saved ones), so
  switching to a real provider needs the same re-fetch the currency watcher gets, not just a cache bust.

**`clearStocksPages()` does not itself make anything repaint.** It clears freshness markers a *future*
`CompanyContent.onBeforeMount` (or a future `onCurrentItems` page/sort change) will consult — it does not touch
whatever is already rendered. A quote converted with the previous currency's now-stale rate stays on screen,
marked fresh, until something else triggers a fetch. If the user simply stays on the Company view — no pagination, no
re-sort — nothing else does. `CompanyContent.vue` closes that gap with its own `watch(() => [runtime.curUsd,
runtime.curEur, settings.service], ...)` (handled by `quoteLoader.onDivisorsChanged`, from
`adapters/ui/composables/companyQuoteLoader.ts`), gated on having already loaded once, that re-fetches the currently rendered rows whenever the
divisors or the provider change while the view is mounted — and then sweeps every other holding page that isn't fresh
(`sweepHoldingPages`), because the depot chip sums all holdings, not just the visible ones. If a page change or sort
aborts that re-fetch, the sweep follows the newer fetch instead (`finishVisible`). Holdings that appear while the view
is open, because an undo brought back a booking or an account, are loaded too (`onHoldingsAdded`). `updateAccountUsecase`'s own `clearStocksPages()` call
for a `cCurrency` edit relies on the same watcher for a live repaint; without it, invalidating only prepares a correct
re-fetch for whenever the view next mounts.

The **locale still owns formatting** — separators, grouping, symbol placement — which is what a locale should own.
`Intl.NumberFormat` takes locale and currency independently: `en-US` + EUR renders `€1,234.56`, `de-DE` + EUR renders
`1.234,56 €`.

`CURRENCIES.SUPPORTED` is `["EUR", "USD"]` and deliberately short: conversion needs a live rate, and only those two are
fetched at start. A quote in a third currency (`providerUtils` resolves CAD/AUD/NZD/HKD/SGD/CHF/GBP) is converted with
a rate fetched per load; if that rate is missing, the stock keeps its previous prices and a message names it. A quote in
any other currency (pence, NOK, …) is taken as euros, and a message names the stock. Widen the list only together with the rate-fetching
side.

**Stored booking amounts are never converted.** `cDebit`/`cCredit` and the five tax/fee fields (`cSoli`, `cTax`,
`cFee`, `cSourceTax`, `cTransactionTax` — each a single signed column since schema 30, sign encoding debit vs. credit)
are persisted exactly as entered, and `cCurrency` records which currency that was. Converting on write would destroy the
transaction's real
amount (breaking reconciliation against a broker statement, and German reporting, which wants the rate at the
*transaction* date), would be irreversible, and would do so at whatever spot rate happened to be live — `runtime.curUsd`
is `0` while no rate is known, and then a write path could not convert at all.

---

### 13. Backup & Restore

#### Export

`exportDatabaseUsecase` serializes all four entity stores and the user's settings (`pickBackupSettings`) to a
JSON file (`ModernBackupData` format) and triggers a browser download. If the user sets a password, the file is
encrypted with it (`adapters/driven/backupCrypto.ts`); the password is not stored.

#### Import

`importDatabaseUsecase` is the most complex use case. It runs five phases:

1. **Read & validate** — reads the JSON file, decrypts it with the user's password if it is encrypted, validates the top-level structure and schema version.
2. **Oversell check** — refuses a backup with an oversold sale. There is no data-integrity check: every backup
   comes from this app's export, which runs `validateDataIntegrity` on the file it writes and refuses one that fails it.
3. **Confirm** — shows a confirmation dialog (`confirmProceed`).
4. **Atomic write** — calls `atomicImport(backup)`, which uses
   `executeAtomic()` to replace all four stores transactionally. On success, clears the stocks page cache and the HTTP
   cache. On failure, the transaction rolls back automatically.
5. **Settings** — applies the backup's settings without asking. Backups written before 2026-12-23 have none and
   change nothing.

`useExportDialog.ts` (`useExportDatabaseDialogController`) and
`useImportDialog.ts` (`useImportDatabaseDialogController`) wrap the export and import use cases respectively.
`useImportDialog.ts` adds UI-level snapshot / rollback (`createRollbackPoint` / `restoreFromRollback`): after the last
confirmation and right before the write, it reads all records from IndexedDB (the stores hold only the active account's)
and writes them back if the import fails.

---

### 14. Alert System

Alerts are the mechanism for all user-facing feedback (success, info, warning, confirmation dialogs, and errors).

```
alertAdapter.feedbackSuccess(title, message, options?)
        │
        └─ alert sink                ← configured once in plugins/pinia.ts
                │                      (configureAlertSink), returns useAlertsStore(pinia)
                └─ alerts store: success(title, message, duration) → queue
                        │
                        └─ AlertOverlay.vue
                               renders the store's current alert (v-alert)
                               or confirmation (v-dialog) reactively
```

`alertAdapter` rate-limits duplicate messages (1.5 s window) to prevent flooding the user when an error is repeated in a
fast loop. Confirmations are never suppressed.

`feedbackConfirm` returns a `Promise<boolean>` that resolves when the user clicks OK or Cancel, enabling
`await alertAdapter.feedbackConfirm(…)` idiom in use cases.

---

### 15. Routing & Views

The router uses **hash history** (`createWebHashHistory`), which works without a server and is compatible with
WebExtension URL schemes.

| Route   | Path       | Default view     | Named slots                                     |
|---------|------------|------------------|-------------------------------------------------|
| Home    | `/`        | `HomeContent`    | `TitleBar`, `HeaderBar`, `FooterBar`            |
| Company | `/company` | `CompanyContent` | `TitleBar`, `HeaderBar`, `InfoBar`, `FooterBar` |
| Privacy | `/privacy` | `PrivacyContent` | `TitleBar`, `HeaderBar`, `FooterBar`            |
| Help    | `/help`    | `HelpContent`    | `TitleBar`, `HeaderBar`, `FooterBar`            |

`AppIndex.vue` renders five `<RouterView>` outlets: `title`, `header`, `info`,
`default`, and `footer`. Named outlets allow different views to share the same chrome without duplication.

The layout follows the window's size, not the platform (`composables/useCompactLayout.ts`), so a phone and a small
desktop window look the same:

| Flag      | When              | Effect                                                                                                     |
|-----------|-------------------|------------------------------------------------------------------------------------------------------------|
| `compact` | narrower than 840 | `HeaderBar` moves most actions into a menu, the account select gets its own row, tables scroll sideways    |
| `narrow`  | narrower than 600 | Dialogs fill the screen, form fields are stacked                                                           |
| `short`   | lower than 500    | The bars scroll with the page instead of staying in place, dialogs fill the screen                         |

The router's `afterEach` hook syncs `runtime.currentView` so stores and composables can react to navigation without
coupling to `useRoute()`.

---

### 16. Key Architectural Patterns

#### Ports & adapters in use cases

Use cases depend on **port interfaces** (`ports.ts`), not on stores directly.
`portAdapters.ts` contains adapter functions that translate a Pinia store into the matching port interface:

```typescript
// ports.ts
export interface RecordsPort {
    accounts: RecordsAccountsPort;   // items, add, update, remove
    stocks: RecordsStocksPort;
    // bookings, bookingTypes, clean, init
}

// portAdapters.ts
export function toRecordsPort(records: RecordsLike): RecordsPort {
}

// use site (a dialog composable)
await addStockUsecase({records: toRecordsPort(records), /* … */}, payload)
```

This keeps use cases testable without Pinia: pass any object that satisfies the port interface.

#### Write rules live in the use case, not the call site

Every write to a stock or booking has two consequences of the row itself: the dialog teleport is reset, and the
stock page freshness cache is invalidated (`RuntimePort.clearStocksPages`). Both belong to the *operation*, not to
whichever UI happens to trigger it, so they live in the use case.

This matters because each entity has more than one entry point — a stock can be added from `AddStock.vue`, edited from
`UpdateStock.vue`, reactivated from `FadeInStock.vue`, and deleted from the dot menu (`useMenu.ts`). Every one of those
paths goes through the matching use case, so none of them can forget a consequence. Preconditions work the same way:
`addStockUsecase` rejects a stock whose `cAccountNumberID` is unset rather than trusting each dialog to check first.

The one deliberate asymmetry is that `addBookingUsecase` does **not** reset the teleport, because `AddBooking.vue` keeps
its dialog open for the next entry; this is commented at the use case and covered by a test.

#### PersistDeps — shared use-case dependency bundle

Most use cases that write accounts, bookings, booking types or stocks need the same three ports. Rather than repeating
the inline type, `ports.ts` exports:

```typescript
export type PersistDeps = {
    repositories: RepositoriesPort;
    records: RecordsPort;
    runtime: RuntimePort;
};
```

#### Structural typing for store adapters

`RecordsLike` in `portAdapters.ts` is a duck-type interface, not an import of the concrete store type. Any object with
the right `.items` arrays and methods satisfies it. This keeps the app layer free of Pinia imports.

#### Single composition root

`container.ts` (with `containerBackground.ts` for the background) is the **only** place that imports concrete adapter
implementations. This is enforced by the architecture
test. All other files receive adapters via `useAdapters()` or the Pinia DI symbol.

---

### 17. Adding a Feature — Checklist

**New entity (e.g. a new database store):**

1. Add types to `src/domain/types/`.
2. Add constants (store name, defaults) to `src/domain/constants/`.
3. Write a repository in `src/adapters/driven/database/repositories/`.
4. Register the repository in `repositoryFactory.ts` and expose it from `databaseAdapter.ts`.
5. Add a Pinia store in `src/adapters/ui/stores/`.
6. Add the store to `recordsHub.ts` (init / clean lifecycle).
7. Extend `RecordsLike` and `RecordsPort` in `portAdapters.ts` / `ports.ts`.
8. Write use cases in `src/app/usecases/`.
9. Build Vue components in `src/adapters/ui/components/`.

**New settings preference:**

1. Add a key/default to `BROWSER_STORAGE` in `domain/constants/`.
2. Call `installStorageLocal` (already called on install; just add the new key).
3. Add state + getter + setter to `src/adapters/ui/stores/settings.ts`.
4. Expose a UI control in `OptionsIndex.vue`.

**New data provider (stock quotes):**

1. Add a provider file in `src/adapters/driven/fetch/providers/`.
2. Register it in `src/adapters/driven/fetchAdapter.ts`.
3. Add the provider key to `FETCH.PROVIDERS` in `domain/constants/`. `ServiceSelector`
   generates its `<v-radio>` list automatically from `Object.keys(FETCH.PROVIDERS)`, so no separate UI change is
   needed. Its label comes from the entry's `NAME`; only the `none` pseudo-provider is translated, via
   `createServiceLabelOverrides` in `domain/constants/ui/options.ts` — real providers are brand names and stay
   untranslated in every locale.

**New market-data source (commodities/indexes) or dates source**: these have one source each and no setting, so a
second source needs more than a provider file: a `providers/wstreetMaterials.ts`-shaped file, a provider parameter on
`fetchMaterialData`/`fetchIndexData` (or `fetchDateData`), a `BROWSER_STORAGE` key and settings-store ref, a selector
on the options page's **Services** tab, and its host in `manifest.json`. Do not reuse a key from
`RETIRED_STORAGE_KEYS` (`sMarketDataService`, `sDatesService`): `installStorageLocal` deletes those on every update.

**Testing conventions:**

- Inject test doubles via `createAdapters(overrides)` or `attachStoreDeps(pinia, overrides)`.
- Mock `useAdapters()` with `vi.mock("@/adapters/context", …)` when testing composables that call `useAdapters()`
  directly.
- Use `setActiveTestPinia()` from `tests/unit/support/pinia.ts` as the standard Pinia setup in every unit test.

---

*Architecture section merged into this README from `src/ARCHITECTURE.md`: 2026-08-13.*

## Directory Structure

### Directories

- `adapters/`
- `app/`
- `domain/`

### Files

- `vue-shims.d.ts`: (default)

