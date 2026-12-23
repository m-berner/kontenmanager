# ISSUES — what could still be improved, 2026-12-23

The three database reviews of the same day are finished and fixed. The last one is in git:
`git show af002b9:ISSUES.md`.

## Scope & method

- **The question:** the app is in good shape. What is still worth improving?
- **Branch and commit:** `dev-810` at `af002b9`.
  - **Status:** I1 to I5, I7 to I10, I12 and I13 are fixed, one commit each. Of I11, Vuetify 4 is
    done; TypeScript 7 has to wait for other tools.
    I13 was found while fixing I8.
- **Focus:** what the earlier code audits covered least: privacy, permissions, accessibility, ease
  of use, backups, tests, dependencies and releases. This was not another full read of the code.
- **How it was checked:**
  - reading the screens, dialogs, texts and configuration;
  - `npm audit`, `npm outdated` and a coverage run (1,332 unit tests, all passed);
  - a small test extension in a throwaway profile of Firefox 162.
- **Not done:** the e2e tests were not run, and the app was not tried with a screen reader.

## Verdict

The app is in good shape. Nothing here is urgent, and nothing puts data at risk. Most entries are
improvements, not bugs; only I2 was simply wrong. The four small ones worth doing first, I1 to I4,
are fixed.

| #   | Value  | Effort | Area          | Improvement                                                        |
|-----|--------|--------|---------------|--------------------------------------------------------------------|
| I1  | High   | Small  | Privacy       | "Deactivated" should also stop the date queries (**fixed**)        |
| I2  | Medium | Small  | Help text     | The help describes the row menu in the wrong place (**fixed**)     |
| I3  | High   | Small  | Ease of use   | Save a dialog with the Enter key (**fixed**)                       |
| I4  | Medium | Small  | Accessibility | Name the icon buttons, set the page language (**fixed**)           |
| I5  | Medium | Small  | Permissions   | Drop the `tabs` permission (**fixed**)                             |
| I7  | Medium | Medium | Backup        | Include the settings in the backup (**fixed**)                     |
| I8  | Medium | Medium | Tests         | One short test of the real extension in Firefox (**fixed**)        |
| I9  | Medium | Medium | Tests         | Unit tests for the account and stock forms (**fixed**)             |
| I10 | Medium | Small  | Releases      | Show the build in the app, and a git tag per release (**fixed**)   |
| I11 | Low    | Large  | Dependencies  | Move to Vuetify 4 (**fixed**) and TypeScript 7 (waiting)           |
| I12 | Low    | Medium | Code          | Shorten comments that tell the history of the code (**fixed**)     |
| I13 | Medium | Small  | Startup       | Show the data before the exchange rates have loaded (**fixed**)    |

## Details

### I1 — "Deactivated" does not stop every query about your stocks

With the quote service set to "Deactivated", the app still asks onvista for the dates of annual
meetings and quarterly figures, and sends the ISIN. The privacy page says so openly: these queries
cannot be turned off. Someone who deactivates the service most likely wants no site to learn which
stocks they hold.

**Where:** `useOnlineStockData.ts:236-239` calls `fetchDateData` whatever the service is.

**Fixed:** with the service deactivated, no dates are asked for either. The privacy text says so. The
lookup of logos, exchange rates, indexes and materials is unchanged; it names no stocks.

### I2 — the help describes the row menu in the wrong place

The help says the three-dot menu is at the **end** of each booking row. It is in the **first**
column. The help also leaves out that the search finds company names.

**Fixed:** both languages now say "at the start of each row" and mention the company search.

### I3 — Enter does not save

In the dialogs, only a click on the check mark saves. Enter does nothing: the button is outside
the form, and the form ignores the submit. The booking dialog stays open so that several bookings
can be entered in a row, and there it costs a reach for the mouse each time.

**Where:** `DialogPort.vue`, `BaseDialogForm.vue`.

**Fixed:** Enter does the same as the check mark in the eight dialogs for adding and updating, never
for deleting, importing or exporting.

- An amount still being typed is taken over first, as with a click.
- After saving a booking, the cursor is back in the first field. If something is missing, it returns
  to the field it was in.
- While a message is shown, Enter does nothing, so nothing is saved twice by accident.
- In the bank logo search, Enter does not save, because the logo is only looked up after typing.

### I4 — screen readers cannot name the icon buttons

- The buttons in the header, the check mark and cross in every dialog, the close button of
  messages, and the add and remove buttons in the settings lists have only an icon. The tooltip does
  not name them: Vuetify links it as a description. `DotMenu` and `UndoSnackbar` already do it right.
- The pages do not state their language, so a screen reader may read German text with English
  pronunciation. `app.html` and `options.html` have no `lang`, and nothing sets it later.

**Fixed:** all these buttons now have a name, and the remove buttons also say which entry they
remove. The page language is set at startup. A new test fails if a button in the header, a dialog, a
message or a settings list has no name. Not yet tried with a real screen reader.

### I5 — the `tabs` permission was unnecessary

`tabs` lets an extension see the addresses of all open tabs, which is a lot for a finance app. The
app only looks for its own tab.

**Fixed:** the permission is gone. The real app was compared with and without it in a throwaway profile
of Firefox 162: opening and focusing it with the toolbar button, "Duplicate Tab" (three times) and
opening its address in a second tab. Both behaved the same; a second tab closed itself after about
0.1 seconds.

The reaction to new tabs in `background.ts` is removed as well. It never took effect, even with the
permission, because Firefox reports a duplicated tab as `about:blank` at first.

### I7 — settings are missing from the backup

A backup holds accounts, stocks, booking types and bookings, but not the color scheme, the quote
service, the default currency or the lists of exchanges, indexes, materials and exchange rates.
After a move to a new computer, these have to be set by hand.

**Fixed:** every backup now contains the settings, and importing it applies them without asking. The
import message lists them.

- Not included: the active account, the time of the last export, the cached exchange rates and the
  debug switch, because they belong to one browser profile.
- Older backups stay importable; they change no settings.
- Settings are applied only after the data has been written. Unknown values are skipped.

### I8 — no test runs the real extension

The e2e tests load the app as an ordinary web page with a simulated `browser` object. They cannot
notice problems that exist only in the installed extension: permissions, persistent storage, the
single-tab check or the reload after going back.

**Fixed:** `npm run test:extension` installs the finished `.xpi` in the installed Firefox, headless and
in a throwaway profile. It takes about 17 seconds, needs no additional package and contacts no
website. GitHub runs it after building the package.

- It checks that the app starts from the toolbar button, writes its settings, has persistent storage,
  stays the only app tab and starts afresh after going back.
- It fails, as it should, on packages without the permissions for storage or unlimited storage,
  without the single-tab check and without the reload after going back.

### I9 — the account and stock forms have no unit tests

Coverage is 72.7 % of all lines, but most components are at 0 %. The e2e tests do use them, though
not every rule. The forms matter most: earlier audits found serious errors in form validation, such
as an account that could no longer be edited.

**Fixed:** 40 new tests for `AccountForm` and `StockForm` with their add and update dialogs: every rule
with its message, the company lookup by ISIN, the logo search, and that records with a missing or
invalid IBAN, SWIFT, ISIN or symbol stay editable. Coverage is now 79.4 % of all lines, 42.9 % for
components (before: 15.7 %, measured on December 20). The limits in `vite.config.js` are raised.

### I10 — different builds share one version number

Two different builds were both called 2026.810 today (10:24 and 10:44). Only the build time showed
which one had all the fixes. The repository also has no git tags, so it is hard to tell which code a
released version contains.

**Fixed:** the options page shows the version, the build time and the commit below the
tabs, and says when a build contains uncommitted changes.

The release is tagged `v2026.810`. Every further release gets a tag of its own.

### I11 — two larger updates are waiting

`npm audit` reports no known vulnerabilities, and the other updates are small. Two major versions
are available: Vuetify 4 (installed: 3.13) and TypeScript 7 (installed: 6.0). Neither is urgent.
Vuetify affects every screen, so it should get its own branch and a full e2e run.

**Fixed (Vuetify 4):** the app uses Vuetify 4.4.2, on the branch `vuetify-4`. The screens were compared
with pictures taken before and after. Three of Vuetify's new defaults were kept: the settings tabs are
no longer in capital letters, the settings, help and privacy pages are narrower, and lists are
indented. With a dialog or message open, the browser's Back button now stays on the page. The e2e
tests still have to be run before the branch is merged.

**Waiting (TypeScript 7):** tried with 7.1.2. The two tools that check the code cannot use it yet:
`vue-tsc` 3.4.4 and `typescript-eslint` 8.77.0, both the newest versions, stop with an error. TypeScript
stays at 6.0.3 until they support version 7.

### I12 — many comments tell the history of the code

About a third of the lines in `src/` are comments. Many are valuable because they explain why
something must stay as it is. Others describe what the code used to do, which git already records,
and make the files longer to read.

**Fixed:** about 200 comments in `src/` now state only the rule that applies today and its reason. An
automatic comparison of the code without its comments shows that nothing else changed. The comments in
`tests/` are untouched.

### I13 — a network that does not answer delays the start by up to a minute

The app shows its data only after the exchange rates, indexes and materials have been loaded or have
failed. Without a network the requests fail quickly, and the app starts after about 6 seconds. If
they get no answer at all, two timeouts of 30 seconds each add up: in the test, the app showed only
the loading circle for 60 seconds, although all accounts and bookings are stored locally.

**Where:** `fetchExternalData` in `appAdapter.ts`, awaited by `initializeApp`; the 30 seconds are
`TIMEOUT_MS` in `httpClient.ts`.

**Fixed:** the app appears as soon as the database has been read. Exchange rates, indexes and materials
follow in the background.

- Stock quotes wait for the exchange rates, so that no US dollar price is shown as if it were in euros.
- The message about missing market data appears only after the background load has ended.
- If the currency, the quote service or the selection changes meanwhile, the load starts over.
- `npm run test:extension` now uses a network that never answers. The app starts in under 3 seconds
  there; the previous build fails this test.

## Ideas for new features

Only worth doing if you would use them:

- **Filter bookings** by period and booking type (**done**).
- **CSV export** of the bookings, for a spreadsheet or the tax return.
- **Charts** of the account balance and the depot value over time.

## Looked at and fine

- **Dependencies:** no known vulnerabilities.
- **Size:** the installation file is about 0.5 MB.
- **Automatic checks on GitHub:** linting, types, unit tests with coverage limits, the build,
  Mozilla's add-on check, e2e tests and a security scan are all set up.
- **Safety net for data:** undo after deleting a booking or an account, and a backup reminder after
  30 days.
