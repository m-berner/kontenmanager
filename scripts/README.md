# Scripts (`scripts/`)

This directory contains various utility scripts for development, maintenance, and build processes.

## Key Scripts

- `i18n-lint.mjs`: Validates i18n JSON files for consistency and completeness. Besides literal
  keys (`t("…")`, `tm`, `getMessage`, `TRANSLATION_KEYS`, `xx_*` codes) it checks:
  - **Dynamically built keys** such as ``t(`components.dialogs.${props.mode}BookingType.title`)``.
    Each `${expression}` is looked up in the script's `DYNAMIC_KEY_VALUES`, which points at a
    string-literal union type (e.g. `FormModeType`); every combination must exist in every
    locale. An expression not declared there is checked only as a pattern (at least one match,
    the same matches in every locale) and printed as a notice: declare it.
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

