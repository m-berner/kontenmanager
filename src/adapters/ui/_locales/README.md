# Localization Layer

This directory contains the translation files for the application's internationalization (i18n). It follows the standard
WebExtension `_locales` structure.

## Structure

- `de/`: German localization.
    - `messages.json`: Key-value pairs for all user-facing messages in German (WebExtension `browser.i18n` format).
    - `gui.json`: Key-value pairs for user facing strings that are not messages (Standard JSON format).
- `en/`: English localization.
    - `messages.json`: Key-value pairs for all user-facing messages in English (WebExtension `browser.i18n` format).
    - `gui.json`: Key-value pairs for user facing strings that are not messages (Standard JSON format).

## Role and Responsibilities

- **User Interface Text**: Store all labels, button texts, tooltips, and headings (primarily in `gui.json`).
- **Error Messages**: Provide human-readable descriptions for application error codes (`messages.json`).
- **Notification Messages**: Store strings used for browser notifications.

## Maintenance and Linting

The project includes custom scripts to ensure translation quality:

- **Linting**: Run `npm run lint:i18n` to find missing or inconsistent keys between languages (see
  `scripts/i18n-lint.mjs`).

## Best Practices

1. **Key Naming**: Use descriptive, hierarchical keys (e.g., `components.dialogs.addAccount.title`).
2. **Consistency**: Ensure that a key added to one language is also added to all other supported languages.
3. **Placeholders**: In `gui.json`, use `vue-i18n` style placeholders (e.g., `{name}`). `messages.json` uses none: an
   entry is a plain `message`.

## Usage in Code

### In Vue Components (via `vue-i18n` and `gui.json`)

```vue
<script lang="ts" setup>
import {useI18n} from "vue-i18n";

const {t} = useI18n();
</script>

<template>
  <v-btn>{{ t("views.headerBar.addStock") }}</v-btn>
</template>
```

### In TypeScript (via WebExtension API and `messages.json`)

```typescript
import {useAdapters} from "@/adapters/context";

const {browserAdapter} = useAdapters();
const message = browserAdapter.getMessage("xx_error_code");
```

## Directory Structure

### Directories

- `de/`
- `en/`

