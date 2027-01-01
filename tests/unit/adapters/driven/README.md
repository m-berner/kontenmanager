# Driven (`tests/unit/adapters/driven/`)

Unit tests for `src/adapters/driven/` — database (IndexedDB), fetch providers, and the individual
adapter implementations (alert, app, browser, favicon, task, storage, startup PIN, import/export and its
encryption). Validation adapter tests
live under `tests/unit/adapters/ui/` alongside `src/adapters/ui/validationAdapter.ts`.

## Directory Structure

### Directories

- `database/`
- `fetch/`

### Files

- `alert.test.ts`
- `alertAdapter.test.ts`
- `appAdapter.test.ts`
- `backupCrypto.test.ts`
- `browserAdapter.test.ts`
- `faviconAdapter.test.ts`
- `fetch.test.ts`
- `importExport.test.ts`
- `importExportAdapter.test.ts`
- `pinAdapter.test.ts`
- `storageAdapter.test.ts`
- `taskAdapter.test.ts`

