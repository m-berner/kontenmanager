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
    exist. An expression whose type is a plain `string` fails the lint (give it a string-literal
    union type), unless the template is listed in `UNCHECKED_KEY_SOURCES`; a listed one is
    checked as a pattern (at least one match, the same matches in every locale).
  - **Typed key arguments**: a non-literal argument of `t`/`tm`/`getMessage`/`resolveMessage`
    whose type is a union of string literals (e.g. `t(titleKey)` with
    `titleKey: TranslationKeyType`) — every member must exist.
  - **Keys held in variables**: every string literal in code that has the shape of a key
    (`<top-level gui.json namespace>.<segment>…`), whatever it is assigned to, must exist (as a
    leaf or as a subtree `tm()` can return). Comments are not scanned.
  - `.vue` files are type-checked through a virtual copy that keeps the `<script>` blocks in
    place and appends each translation call found in the `<template>`, so template expressions
    are typed in the script's scope. Every other call in the `<template>` is appended too, so a
    key wrapper called only from the template is seen.
  - **Key wrappers**: a function that passes one of its parameters on as a key (directly or
    through a `const` alias) has every call checked at that parameter's position, recursively —
    e.g. `appError("xx_…")` via `i18nMessage(code)`. A wrapper named like a translation call
    (`getMessage`, `resolveMessage`) is already covered by name. `#`-prefixed error-definition
    codes are skipped: they never reach i18n.
  - **Keys stored as locale values**: `subTitle`/`content`/`details` fields inside data loaded
    with a literal `tm("…")`, which `ContentCard` resolves as keys at runtime.
  - **Fail-closed**: a key argument none of the above resolves (built with `join()`/`replace()`,
    read from an untyped field, passed through an anonymous callback), or a key wrapper used as a
    value (its callers can't be seen), fails the lint unless it is listed with its reason in
    `UNCHECKED_KEY_SOURCES` at the top of `i18n-lint.mjs`. A list entry that no longer matches
    anything fails too. So there is no silent blind spot: every key is checked or documented.

README updates across the project are no longer script-generated; follow the `update-documentation`
skill (`.claude/skills/update-documentation/SKILL.md`) instead. Likewise, finding and fixing hardcoded GUI
strings is no longer script-driven; follow the `fix-hardcoded-gui-strings` skill
(`.claude/skills/fix-hardcoded-gui-strings/SKILL.md`) instead.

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

