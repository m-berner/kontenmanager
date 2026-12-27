# Audit of `src/`, 2026-12-27 (at `bc5a81c`)

## Scope & method

No source had changed since the seventh round of 2026-12-24, so this was a targeted pass, read inline
without subagents: domain logic, utils, mapping, validation, all usecases, backup import/export, the
booking form and currency inputs, accounting, home and company views, and the settings, alerts, undo,
bookings and portfolio stores. Suspicions were run against the real code. Locale files: `lint:i18n`,
key sets and placeholders of `de`/`en` agree (364 + 23 keys).

## Findings

### F1 (High) Amounts typed with an unexpected separator are saved wrong by a factor of up to 1000

- **File**: `src/adapters/ui/composables/currencyParsing.ts`, `parseCurrency`
- **Issue**: a leading separator was skipped, and the locale's group separator was removed even where it
  can only be the decimal one.
- **Failure scenario**: `,50` in German is saved as 50.00. With an English browser, `12,50` is saved as
  1250.00 and `1.234,50` as 1.23. After Enter the dialog saves at once, so nothing shows the change.
- **Suggested fix**: read a separator as decimal when it cannot be grouping.
- **Status**: fixed

### F2 (Low) An amount of zero is shown as "-0,00 €", sometimes in red

- **File**: `src/domain/utils/utils.ts` (`round2`), `src/domain/logic.ts` (`resolveAccountingTotal`),
  `src/adapters/ui/stores/portfolio.ts` (`mChange`)
- **Issue**: `round2` returned `-0` for a tiny negative float residue, and two sums were not rounded.
- **Failure scenario**: credits of 100.10 and debits of 70.05 and 30.05 show the balance "-0,00 €", and
  a red "-0,00 €" as the sum in the accounting dialog.
- **Suggested fix**: never return `-0`; round both sums.
- **Status**: fixed

## Checked and confirmed correct

- Enter in a currency field saves the typed amount: `BaseDialogForm` leaves the field first.
- `isDuplicateAccountIban` compares without normalizing; its caller passes the stored form.
- `toNumber(",50")` (quotes) gives 0.5; F1 is only in the form's own parser.

## Coverage gaps / caveats

- Not reread: quote providers, database adapter, entrypoints, plugins and the smaller components. They
  are unchanged since the earlier rounds.
- `12.345` (German) and `12,345` (English) stay thousands, by design: they are ambiguous.
- e2e was not run.
