# Test Helpers (`tests/unit/support`)

This folder contains small helpers used by unit tests.

## Pinia Test Setup

[`pinia.ts`](pinia.ts) provides `setActiveTestPinia()`:

- creates a fresh Pinia instance
- wires default store dependencies via `attachStoreDeps(...)`
- sets the Pinia instance as active for the test

Tests can override injected deps by calling `attachStoreDeps(pinia, overrides)` again after `setActiveTestPinia()`.

## Usecase Test Helpers

[`usecases.ts`](usecases.ts) provides:

- small factories for `AccountDb` / `BookingDb` / `StockDb` / `BookingTypeDb`
- typed mocks for usecase ports (`RecordsPort`, `RepositoriesPort`, `RuntimePort`, etc.)

## Component Mount Helper

[`mount.ts`](mount.ts) mounts a real `.vue` component with real Vuetify, real i18n (English), a
fresh Pinia and the adapters (W14):

- `mountWithApp(component, {adapters, props, beforeMount, inLayout})`: `beforeMount` runs with
  Pinia active, so stores can be seeded before the component's setup; `inLayout` wraps it in a
  `v-layout` for layout parts such as `v-app-bar`.
- `createTestAdapters(overrides)`: the real `taskAdapter`, inert stand-ins for the rest. The forms
  import their validation rules directly, so those are always the real ones.
- `typeInto`, `pickInSelect`, `typeAmount`, `fieldByLabel`: drive fields by their visible label,
  the way a user does, so Vuetify hands the form the same strings it gets in the app. A missing
  label throws, so a hidden field cannot be skipped silently.

A test file using it must call `vi.unmock("vuetify")` before its imports: `vitest-setup.js`
replaces the bare `vuetify` module for every file.

## Running Tests

From the repo root:

- `npm run test:unit` (Vitest)
- `npm run test:typescript` (vue-tsc, no emit)
