/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

import type {
    AccountDb,
    AppMetadata,
    BackupData,
    BackupSettings,
    BackupValidationResult,
    BookingDb,
    BookingTypeDb,
    EncryptedBackup,
    HandleUserAlertOptions,
    RecordsDbData,
    StockDb,
    StorageValueType
} from "@/domain/types";

export type TxOptions = { tx?: IDBTransaction };

export interface AccountRepositoryPort {
    save: (_data: AccountDb | Omit<AccountDb, "cID">, _options?: TxOptions) => Promise<number>;
}

export interface AlertPort {
    feedbackSuccess: (
        _title: string,
        _msg: unknown,
        _options?: HandleUserAlertOptions
    ) => Promise<number | void>;
    feedbackInfo: (
        _title: string,
        _msg: unknown,
        _options?: HandleUserAlertOptions
    ) => Promise<number | void>;
    feedbackError: (
        _title: string,
        _msg: unknown,
        _options: HandleUserAlertOptions
    ) => Promise<number | void>;
    feedbackConfirm?: (
        _title: string,
        _msg: unknown,
        _options?: HandleUserAlertOptions
    ) => Promise<boolean | void>;
}

export interface BookingRepositoryPort {
    save: (_data: BookingDb | Omit<BookingDb, "cID">, _options?: TxOptions) => Promise<number>;
    delete: (_id: number, _options?: TxOptions) => Promise<void>;
    /**
     * Declared for the oversell guard in `addBookingUsecase` and
     * `updateBookingUsecase`, which replays a stock's full trade history. Read
     * from the repository rather than `records.bookings.items` for the same
     * reason `BookingTypeRepositoryPort.findByAccount` is: the store is a
     * projection, and a guard built on it can only be as complete as it is.
     */
    findByStock: (_stockId: number, _options?: TxOptions) => Promise<BookingDb[]>;
    /**
     * Declared for the same guard: an update that moves a booking to another
     * stock must also re-check the stock it leaves, so the guard needs the
     * stored version's `cStockID`.
     */
    findById: (_id: number, _options?: TxOptions) => Promise<BookingDb | null>;
}

export interface BookingTypeRepositoryPort {
    save: (_data: BookingTypeDb | Omit<BookingTypeDb, "cID">, _options?: TxOptions) => Promise<number>;
    delete: (_id: number, _options?: TxOptions) => Promise<void>;
    /**
     * Declared here because two role-uniqueness guards need an account-scoped
     * read that is correct for *any* account (`updateAccountUsecase`'s
     * `existingRoles`, `updateBookingTypeUsecase`'s role-conflict check):
     * `records.bookingTypes.items` holds only the **active** account's types.
     */
    findByAccount: (_accountId: number, _options?: TxOptions) => Promise<BookingTypeDb[]>;
    /**
     * Declared here for `deleteBookingTypeUsecase`'s role guard, which needs the
     * `cRole` of the record it is about to delete. Read from the repository
     * rather than `records.bookingTypes.items` for the same reason
     * `findByAccount` is: the store holds only the **active** account's types,
     * so a guard built on it would silently fail *open* for any other account.
     * Also read by the booking usecases, to check that a booking's type exists.
     */
    findById: (_id: number, _options?: TxOptions) => Promise<BookingTypeDb | null>;
}

export interface BrowserPort {
    manifest: () => { version: string };
    /**
     * Resolves `true` once the download has completed, `false` when the user
     * canceled it (or it never finished); throws when it was interrupted.
     * Resolves `"unconfirmed"` when the browser cannot tell how the download
     * ended (Firefox for Android): then only the user knows.
     */
    writeBufferToFile: (_buffer: string, _filename: string) => Promise<boolean | "unconfirmed">;
}

export interface DatabaseAccountsPort {
    transactionManager: TransactionManagerPort;
    deleteAccountRecords: (_accountId: number) => Promise<void>;
    getAccountRecords: (_accountId: number) => Promise<RecordsDbData>;
}

/**
 * A faithful whole-database read, in ONE readonly transaction.
 *
 * Its own port because the difference from four separate
 * `repository.findAll()` calls is a correctness property: each `findAll()`
 * without a `tx` opens its own transaction, so the stores could be observed
 * at different points in time, and `findExportConsistencyIssues` would check
 * a torn snapshot.
 *
 * Note `getAccountRecords` is NOT interchangeable here: it returns every account
 * but only the *active* account's bookings/bookingTypes/stocks.
 */
export interface DatabaseSnapshotPort {
    getAllRecords: () => Promise<RecordsDbData>;
}

export interface ImportExportPort {
    validateBackup: (_data: unknown) => BackupValidationResult;
    readJsonFile: (_blob: Blob) => Promise<BackupData>;
    stringifyDatabase: (
        _sm: AppMetadata,
        _accounts: AccountDb[],
        _stocks: StockDb[],
        _bookingTypes: BookingTypeDb[],
        _bookings: BookingDb[],
        _settings: BackupSettings
    ) => string;
    verifyExportIntegrity: (_exportedData: string) => { valid: boolean; errors: string[] };
    /** The text of a password-protected file, already proven to be readable again. */
    encryptBackup: (_json: string, _password: string) => Promise<string>;
    /** `null`: wrong password or damaged file, which cannot be told apart. */
    decryptBackup: (_file: EncryptedBackup, _password: string) => Promise<BackupData | null>;
}

/**
 * Every leaf store's `add` takes an optional `prepend` flag (stores/accounts.ts,
 * stores/stocks.ts, stores/bookingTypes.ts, stores/bookings.ts), declared on
 * all four here so `toRecordsPort` passes it through.
 */
export interface RecordsAccountsPort {
    /**
     * The currency lets `updateAccountUsecase` detect that it changed; the depot option decides
     * whether `deleteBookingTypeUsecase` protects the Buy/Sell/Dividend types.
     */
    items: Array<Pick<AccountDb, "cID"> & Partial<Pick<AccountDb, "cCurrency" | "cWithDepot">>>;
    add: (_account: AccountDb, _prepend?: boolean) => void;
    update: (_account: AccountDb) => void;
    remove: (_accountId: number) => void;
}

export interface RecordsBookingTypesPort {
    items: Array<Pick<BookingTypeDb, "cID" | "cAccountNumberID" | "cRole">>;
    add: (_bt: BookingTypeDb, _prepend?: boolean) => void;
    update: (_bt: BookingTypeDb) => void;
    remove: (_id: number) => void;
}

export interface RecordsBookingsPort {
    items: Array<Pick<BookingDb, "cID">>;
    add: (_booking: BookingDb, _prepend?: boolean) => void;
    update: (_booking: BookingDb) => void;
    remove: (_id: number) => void;
}

export interface RecordsPort {
    accounts: RecordsAccountsPort;
    bookingTypes: RecordsBookingTypesPort;
    bookings: RecordsBookingsPort;
    stocks: RecordsStocksPort;
    clean: (_hard?: boolean) => void;
    init: (_db: RecordsDbData, _messages: { title: string; message: string }) => Promise<void> | void;
}

export interface RecordsStocksPort {
    /** The ISIN and date fields let `updateStockUsecase` detect an ISIN correction. */
    items: Array<Pick<StockDb, "cID"> & Partial<Pick<StockDb, "cISIN" | "cMeetingDay" | "cQuarterDay">>>;
    add: (_stock: StockDb, _prepend?: boolean) => void;
    update: (_stock: StockDb) => void;
    /** Drops the fetched prices of every loaded stock. */
    clearQuotes: () => void;
    remove: (_id: number) => void;
}

export interface RepositoriesPort {
    accounts: AccountRepositoryPort;
    bookings: BookingRepositoryPort;
    bookingTypes: BookingTypeRepositoryPort;
    stocks: StockRepositoryPort;
}

/** Common deps bundle for use cases that persist to DB, update in-memory records, and reset the UI state. */
export type PersistDeps = {
    repositories: RepositoriesPort;
    records: RecordsPort;
    runtime: RuntimePort;
};

export interface RuntimePort {
    resetTeleport: () => void;
    /**
     * Invalidates every stock's online-data freshness marker (and in-flight claim).
     *
     * Any write that adds, removes, or edits a stock — or a booking, which is
     * what drives a stock's holdings — can change which page a stock lands on:
     * `portfolio.active` is a flat list sorted by `cFirstPage` then
     * `mPortfolio`, then sliced into pages. Because paging is positional, one
     * write can shift every stock after it, so the whole freshness cache is
     * invalidated rather than a single page.
     */
    clearStocksPages: () => void;
}

export interface SettingsPort {
    /** Readable and writable — usecases may update this to persist the active account. */
    activeAccountId: number;
    /**
     * Announces a `setStorage` write this context is about to make, so the
     * settings store drops its late `storage.onChanged` echo instead of
     * applying it over a newer value. Optional: a port without it (tests, a
     * plain object) just gets the store's value-equality filter.
     */
    expectStorageEcho?: (_key: string, _value: StorageValueType) => void;
    /** Withdraws an `expectStorageEcho` whose write failed (no echo will come). */
    cancelStorageEcho?: (_key: string, _value: StorageValueType) => void;
}

export interface StockRepositoryPort {
    save: (_data: StockDb | Omit<StockDb, "cID">, _options?: TxOptions) => Promise<number>;
    delete: (_id: number, _options?: TxOptions) => Promise<void>;
    findById: (_id: number, _options?: TxOptions) => Promise<StockDb | null>;
}

export interface StoragePort {
    setStorage: (_key: string, _value: StorageValueType) => Promise<void>;
}

export interface TransactionManagerPort {
    execute: <T>(
        _storeNames: string[],
        _mode: IDBTransactionMode,
        _cb: (_tx: IDBTransaction) => Promise<T>
    ) => Promise<T>;
}