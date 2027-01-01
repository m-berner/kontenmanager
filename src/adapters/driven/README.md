# Secondary Adapters Layer (`src/adapters/driven/`)

This directory contains the **infrastructure adapters** of the application. The secondary adapters layer is responsible
for interacting with external systems (IndexedDB, WebExtension APIs, external web APIs) and coordinating the flow of
data between the [Domain Layer](/src/domain/README.md) and the application/UI layers.

Adapters are created per-extension-context:

- app/options: `src/adapters/container.ts` (full DI surface)
- background: `src/adapters/containerBackground.ts` (minimal surface to keep the background bundle small)

Adapters are exposed to runtime UI code via Vue DI (`provideAdapters` / `useAdapters` in
`src/adapters/context.ts`).

## Role and Responsibilities

The mission of the secondary adapters layer is to:

- **Infrastructure Abstraction**: Provide a clean interface for complex technical APIs like IndexedDB or `fetch`.
- **Side Effect Management**: Handle all asynchronous operations and external communications.
- **Orchestration**: Coordinate multistep operations that involve both domain logic and infrastructure (e.g.,
  application initialization or backup/restore).
- **Data Integrity**: Enforce data persistence rules and set up the database schema (no data migrations; a
  database older than `INDEXED_DB.MIN_SUPPORTED_VERSION` is refused).

## Key Adapters

### 🗄️ `database/` (`databaseAdapter`)

The core persistence engine based on IndexedDB, implemented as a functional module.

- **Modular Architecture**: Adapter functionality is split into specialized modules for connection, transactions, and
  repositories.
- **Repository Pattern**: Specialized functions create repositories for CRUD operations.
- **Transaction Management**: Orchestrates atomic operations and ensures data consistency.
- **Health & Maintenance**: Functional implementation of health checks and automated repair routines.
- **Batch Processing**: Supports high-performance bulk data operations.

Notes:

- Runtime code should not import a database singleton. Use DI (`useAdapters().databaseAdapter`).
- Repositories are cached on the DI surface as `useAdapters().repositories` for consistent access.

### 🚀 `appAdapter.ts` (`appAdapter`)

A functional module handling the application lifecycle and initialization.

- Orchestrates the startup sequence (storage → database → store hydration).
- Manages the initial fetch of market data (exchanges, indexes, materials).
- Loads the exchange rates again after a currency or provider change (`refreshExchangeRates`) and before
  "Update quotes" loads the prices (`updateExchangeRates`).

### 🌐 `fetchAdapter.ts` (`fetchAdapter`)

Thin orchestrator for all external network requests. Provider-specific scraping logic lives in `fetch/providers/`.

- **Providers** (`fetch/providers/`): One file per stock-quote data source (`ard`, `goyax`, `tgate`, `wstreet`).
  Each exports a single fetcher function that scrapes and normalizes quote data (rate, min, max, currency) for that
  portal. `wstreetMaterials.ts` and `wstreetIndexes.ts` are a separate pair: the only source of commodity prices and
  index levels (see `/src/README.md`'s "Fetch Adapter & Online Data" section), a different shape (name/value pairs,
  no currency conversion) than the four quote fetchers. `ecb.ts` reads the ECB's daily euro reference rates, the
  fallback FX source when fx-rate.net fails (see `/src/README.md`'s currency section).
- **HTTP utilities** (`fetch/httpClient.ts`): `fetchWithCache`, `fetchTextNoCache` and
  `fetchTextWithCacheFollowRedirect` (each with a timeout and exponential backoff), `parseHTML`.
- **Cache** (`fetch/httpCache.ts`): In-memory TTL cache shared across all providers.
- **Shared helpers** (`fetch/providerUtils.ts`): Constants (`DEFAULT_VALUE`, `DEFAULT_CURRENCY`,
  `DEFAULT_CURRENCY_SYMBOL`) and pure helpers (`detectCurrency`, `resolveQuoteCurrency`,
  `calculateMidQuote`) used across providers. `resolveQuoteCurrency` takes a quote in an unknown currency as euros
  and marks it (`isCurrencyAssumed`), so the user is told.

### 🖼️ `faviconAdapter.ts` (`faviconAdapter`)

Functional utility for generating and fetching favicon URLs.

- Supports multiple providers (Google S2, DuckDuckGo) with a built-in fallback chain.
- Ensures consistent UI representation for accounts and companies.

### 🧩 `browserAdapter.ts` (`browserAdapter`)

Thin wrapper around the WebExtension APIs (`tabs`, `downloads`, `notifications`, `i18n`, etc.) used by UI and adapters.

### ⚙️ `taskAdapter.ts` (`taskAdapter`)

Functional utility for managing asynchronous operations.

- **Retry Logic**: Implements robust retry-with-backoff for operations that may fail transiently.
- **Connection Guards**: Provides standardized checks for database connectivity.

### 🔔 `alertAdapter.ts` (`alertAdapter`)

Centralized functional alert orchestration.

- Normalizes unknown errors into user-facing strings.
- Applies consistent defaults (duration, confirm options).
- Adds rate limiting for duplicate messages.
- Logs structured technical context while delegating rendering to the alerts store.

### 📂 `importExportAdapter.ts` (`importExportAdapter`)

Functional bridge for data portability.

- Handles File I/O for JSON backups.
- Encrypts and decrypts password-protected backups (`backupCrypto.ts`, WebCrypto: PBKDF2 + AES-GCM).
- Orchestrates the validation and transformation of imported data using functional domain helpers.

`importExportAdapter` is created via `createImportExportAdapter()` and provided via the DI container (it is not a global
singleton).

### 💾 `storageAdapter.ts` (`storageAdapter`)

Adapter wrapper around `browser.storage.local` that provides a typed API, default installation, and consistent error
handling.

### 🔒 `pinAdapter.ts` (`createPinAdapter`)

Stores and checks the startup PIN (rules: `src/domain/startupPin.ts`). Counts wrong PINs before it reports them, and
checks none during a wait. The PIN is a screen lock: the database itself is not encrypted.

## Directory Structure

### Directories

- `database/`
- `fetch/`

### Files

- `alertAdapter.ts`: AlertAdapter, AlertSink, createAlertAdapter
- `appAdapter.ts`: AppAdapter, AppAdapterDeps, AppStores, createAppAdapter
- `base64.ts`: toBase64, fromBase64
- `backupCrypto.ts`: encryptBackupText, decryptBackupText
- `browserAdapter.ts`: BrowserAdapter, createBrowserAdapter
- `faviconAdapter.ts`: FaviconAdapter, createFaviconAdapter
- `fetchAdapter.ts`: FetchAdapter, createFetchAdapter, clearCache, getCache, ...
- `importExportAdapter.ts`: validateBackupData, readJsonFile, decryptBackup, stringifyDatabase, verifyExportIntegrity,
  createImportExportAdapter, ...
- `pinAdapter.ts`: PinAdapter, createPinAdapter
- `storageAdapter.ts`: storageAdapter
- `taskAdapter.ts`: ensureConnected, createTaskAdapter, TaskAdapter
- `types.ts`

