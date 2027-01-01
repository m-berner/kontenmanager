# Startup PIN

Implemented on 2027-01-01 as described below. The end-to-end tests are green.

## Short answer

- Yes, both parts are possible, without a new dependency or a new permission.
- **No PIN yet:** the app asks at startup whether to create one, like it asks for a backup.
- **PIN created:** the app shows only a PIN field at startup. The database is opened after the correct PIN.
- The PIN has exactly 4 digits.

## What it protects

A 4-digit PIN is a screen lock, not encryption.

- Protected: someone at your unlocked computer clicks the icon and wants to look at your accounts.
- **Not protected:** the database file in the browser profile. Anyone who can open the developer tools or copy the profile
  can read the data without the PIN, or delete the stored PIN.
- Encrypting the database with this PIN would not help: there are only 10,000 PINs, and a program tries them all quickly.
  Real protection needs a long password and a much larger change.

The dialog should say this in one sentence, and also: do not use the PIN of your bank card.

## Behavior

### Asking for a PIN

After a successful start, if all of these are true:

1. No PIN exists.
2. At least one account exists (same rule as for the backup reminder).
3. The backup reminder is not due. So the backup comes first, and there are never two questions at once. This matters
   because a forgotten PIN can only be solved with a backup.

The question has two buttons: "Create PIN" opens the dialog, "Later" closes it until the next start.

### Creating, changing and removing

- Create: enter the PIN twice. Only `^[0-9]{4}$` is accepted. Stored as text, so that `0042` keeps its zeros.
- Change and remove: on the options page, in a new tab "Startup PIN". Both need the current PIN, because the options page
  can be opened without unlocking the app. It shows settings only, no account data.

### Starting with a PIN

- The PIN field has the focus and checks after the fourth digit. On Android it opens the number keyboard.
- Every new load of the page asks again: new tab, reload, browser restart. An open tab stays unlocked.
- After 5 wrong PINs there is a wait of 30 seconds. Each further wrong PIN doubles it, up to 15 minutes. The counter is
  stored, so a reload does not reset it. The correct PIN clears it.

### PIN forgotten

"PIN forgotten?" on the lock screen deletes **all** data and the PIN, after a confirmation in which the user types a word.
Afterwards the user imports the last backup. There is no way in that keeps the data, because that way would be open to
everybody. An encrypted backup still needs its own password; the PIN has nothing to do with it.

## Implementation

### 1. Stored value

New key `sStartupPin` in `browser.storage.local`. If it is absent, there is no PIN.

```ts
type StartupPin = {
    salt: string;         // base64, 16 random bytes
    hash: string;         // base64, PBKDF2-SHA-256 of the PIN
    failures: number;     // wrong PINs in a row
    lockedUntil: number;  // epoch ms, 0 = no wait
};
```

The hash only keeps the PIN from being readable in the storage. It does not stop anyone from trying all PINs.

The key stays out of `BROWSER_STORAGE` and the settings store. So `installStorageLocal` creates no default, and the PIN
never gets into a backup (`pickBackupSettings` copies only known settings) or a log.

### 2. Files

| File                                                    | Change                                                                        |
|---------------------------------------------------------|-------------------------------------------------------------------------------|
| `src/domain/startupPin.ts` (new)                        | Pure rules: PIN format, wait time, whether the record is valid                |
| `src/adapters/driven/pinAdapter.ts` (new)               | `status`, `create`, `verify`, `change`, `remove`; hashing with WebCrypto      |
| `src/adapters/ui/components/PinFields.vue` (new)        | The two fields for a new PIN, used by the dialog and the options page          |
| `src/adapters/ui/components/StartupPinSettings.vue` (new)| The options tab: create, change, remove                                      |
| `src/adapters/ui/components/LockScreen.vue` (new)       | PIN field, remaining wait time, "PIN forgotten?"                              |
| `src/adapters/ui/components/dialogs/CreatePin.vue` (new)| The dialog behind "Create PIN"                                                |
| `src/adapters/ui/views/AppIndex.vue`                    | Lock before the start, question after it                                      |
| `src/adapters/ui/views/OptionsIndex.vue`, `createTabs`  | New tab "Startup PIN"                                                         |
| `src/adapters/ui/composables/useResetStorage.ts`        | Keep `sStartupPin`. Otherwise Ctrl+Alt+R would remove the PIN without asking  |
| `src/adapters/driven/database/`                         | New function that deletes the whole database, for "PIN forgotten"             |
| `gui.json` (de, en)                                     | New texts, plus a sentence in the help and the privacy page                   |

### 3. Lock and question in `AppIndex.vue`

`start()` reads the PIN status before `runInitialization()`. `initializeApp` opens the database, so no account data is in
memory while the app is locked. If the status cannot be read, the error card is shown, and its Retry runs `start()` again,
so it cannot go around the PIN. The question comes after the start, only if `remindToBackUp()` found no backup due.

### 4. Details that are easy to get wrong

- A damaged `sStartupPin` counts as locked, not as "no PIN". "PIN forgotten?" still works then.
- `verify` saves the increased counter **before** it reports the result. Otherwise a quick reload gives free attempts.
- If the computer's clock was set back, the wait is limited to 15 minutes from now.
- "PIN forgotten?" deletes the database first and the PIN last. If it is interrupted, the app is still locked.
- It must also work with a database that this version cannot open, so it deletes the database without opening it.

### 5. Tests

- Unit: PIN format, wait times, damaged record, hashing, change and remove with a wrong PIN.
- `AppIndex`: `initializeApp` is not called while locked, nor after a storage error, nor by Retry; when the app asks.
- `useResetStorage`: the PIN survives.
- End-to-end, run by you: create a PIN, reload, wrong PIN, correct PIN.

## Decisions (2027-01-01)

1. The PIN is optional.
2. Without a PIN, the app asks at every start.
3. "PIN forgotten" deletes everything; the user then imports the last backup.
4. The app does not lock itself again after some minutes without input.
