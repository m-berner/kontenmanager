# Domain (`tests/unit/domain/`)

Unit tests for `src/domain/` — the framework-independent business-rule layer (see `src/domain/README.md`
for its principles). `errors.test.ts`, `logic.test.ts` and `startupPin.test.ts` cover the top-level
modules of the same names directly; everything else mirrors a `src/domain/` subdirectory 1:1 (`importExport/`, `mapping/`,
`utils/`, `validation/`). `constants/` and `types/` have no tests
here — the former is static configuration, the latter is type-only.

## Directory Structure

### Directories

- `importExport/`
- `mapping/`
- `utils/`
- `validation/`

### Files

- `errors.test.ts`
- `logic.test.ts`
- `startupPin.test.ts`
