# Scripts (`scripts/`)

This directory contains various utility scripts for development, maintenance, and build processes.

## Key Scripts

- `i18n-lint.mjs`: Validates i18n JSON files for consistency and completeness. Besides literal
  keys (`t("…")`, `tm`, `getMessage`, `TRANSLATION_KEYS`, `xx_*` codes) it checks:
  - **Dynamically built keys** such as ``t(`components.dialogs.${props.mode}BookingType.title`)``
    or `t("components.dialogs." + props.mode + "BookingType.title")`, in a call or anywhere a
    template literal or `+` chain starts with a top-level `gui.json` namespace.
    `i18n-key-sources.mjs` asks the TypeScript type checker for the type of each
    `${expression}` (`props.mode` → `FormModeType` → `"add" | "update" | "delete"`); every
    combination must exist in every locale, so a new union member fails the lint until its keys
    exist. An expression whose type is a plain `string` is checked only as a pattern (at least
    one match, the same matches in every locale) and printed as a notice: give it a
    string-literal union type.
  - **Typed key arguments**: a non-literal argument of `t`/`tm`/`getMessage`/`resolveMessage`
    whose type is a union of string literals (e.g. `t(titleKey)` with
    `titleKey: TranslationKeyType`) — every member must exist.
  - **Keys held in variables**: every string literal in code that has the shape of a key
    (`<top-level gui.json namespace>.<segment>…`), whatever it is assigned to, must exist (as a
    leaf or as a subtree `tm()` can return). Comments are not scanned.
  - `.vue` files are type-checked through a virtual copy that keeps the `<script>` blocks in
    place and appends each translation call found in the `<template>`, so template expressions
    are typed in the script's scope (a `v-for`/slot variable is not, and falls back to the
    pattern check).
  - **Keys stored as locale values**: `subTitle`/`content`/`details` fields inside data loaded
    with a literal `tm("…")`, which `ContentCard` resolves as keys at runtime.

README updates across the project are no longer script-generated; follow the `update-documentation`
skill (`skills/update-documentation.md`) instead. Likewise, finding and fixing hardcoded GUI
strings is no longer script-driven; follow the `fix-hardcoded-gui-strings` skill
(`skills/fix-hardcoded-gui-strings.md`) instead.

## Running Scripts

Most scripts can be run directly with `node` or via `npm` commands defined in `package.json`.

Example:
```bash
npm run lint:i18n
```

## Directory Structure

### Files

- `i18n-lint.mjs`
- `i18n-key-sources.mjs` (type-aware key collection used by `i18n-lint.mjs`)

