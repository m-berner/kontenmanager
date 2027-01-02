/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this file,
 * one could get a copy at https://mozilla.org/MPL/2.0/.
 */

/**
 * Random sequences of what a user can do with the stored data: add, edit,
 * delete and undo bookings, stocks, booking types and accounts, and switch
 * accounts. In half of them some writes fail, as on a full disk. After every
 * step the stores must hold what the database holds, and in the end a backup
 * must bring back the same data.
 *
 * The usecases, form mappers, stores and the database adapter are real, on a
 * simulated IndexedDB. The sequences are seeded, so a failure repeats: its
 * message names the seed and the steps.
 */

import {IDBFactory, IDBKeyRange, IDBObjectStore} from "fake-indexeddb";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {createDatabaseAdapter} from "@/adapters/driven/database/databaseAdapter";
import {createImportExportAdapter} from "@/adapters/driven/importExportAdapter";
import {useRecordsStore} from "@/adapters/ui/stores/recordsHub";
import {useRuntimeStore} from "@/adapters/ui/stores/runtime";
import {useSettingsStore} from "@/adapters/ui/stores/settings";
import {
    addAccountUsecase, deleteActiveAccountUsecase, restoreAccountUsecase, updateAccountUsecase
} from "@/app/usecases/accounts";
import {exportDatabaseUsecase} from "@/app/usecases/backup/export";
import {importDatabaseUsecase} from "@/app/usecases/backup/import";
import {
    addBookingUsecase, removeBookingUsecase, restoreBookingUsecase, updateBookingUsecase
} from "@/app/usecases/bookings";
import {
    addBookingTypeUsecase, deleteBookingTypeUsecase, updateBookingTypeUsecase
} from "@/app/usecases/bookingTypes";
import {setActiveAccountIdPersisted, toRecordsPort} from "@/app/usecases/portAdapters";
import {
    addStockUsecase, removeStockUsecase, restoreStockUsecase, updateStockUsecase
} from "@/app/usecases/stocks";
import {BOOKING_TYPE_ROLE, DATE} from "@/domain/constants";
import {findOversoldStocks, isStockHeld} from "@/domain/logic";
import {formMapper} from "@/domain/mapping/formMapper";
import {bookingToFormData, stockToFormData} from "@/domain/mapping/recordToForm";
import type {
    AccountDb, BookingDb, BookingFormData, BookingTypeDb, RecordsDbData, StockDb, StockFormData
} from "@/domain/types";
import {setActiveTestPinia} from "@test/pinia";

const SEQUENCES = 150;
const LABELS = {buy: "Kauf", sell: "Verkauf", dividend: "Dividende"};
const MESSAGES = {title: "", message: ""};
const TABLES = ["accountsDB", "bookingsDB", "bookingTypesDB", "stocksDB"] as const;
// Few and partly untidy values, so that duplicates and normalization happen.
const IBANS = ["", " de89 3704 0044 0532 0130 00", "DE02120300000000202051"];
const ISINS = ["DE0007164600", " us0378331005", "DE000BASF111", "CH0038863350"];
const AMOUNTS = [0, 10, 12.34, 99.995, 1000.1, 0.07];

/** A repeatable random number generator (mulberry32), giving 0 <= n < 1. */
function createRandom(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6d2b79f5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * The stored fields of real rows (the placeholder stock has id 0) in a
 * comparable form. Blank and missing are the same: a blank unique field is
 * stored without its key.
 */
function comparable(rows: ReadonlyArray<{ cID?: number }>): string {
    return JSON.stringify(rows
        .filter((row) => (row.cID ?? 0) > 0)
        .sort((a, b) => a.cID! - b.cID!)
        .map((row) => Object.entries(row as Record<string, unknown>)
            .filter(([key, value]) => key.startsWith("c") && value !== "" && value !== undefined)
            .sort(([a], [b]) => a.localeCompare(b))));
}

/** Makes the n-th next write to the database fail; 0 lets all of them through. */
let failingWrite = 0;

/** Runs one sequence; returns what is wrong, or null. */
async function runSequence(seed: number, withFailures: boolean): Promise<string | null> {
    setActiveTestPinia();
    vi.stubGlobal("indexedDB", new IDBFactory());
    const random = createRandom(seed);
    const below = (n: number) => Math.floor(random() * n);
    const pick = <T>(values: readonly T[]): T => values[below(values.length)];

    const databaseAdapter = createDatabaseAdapter("random.db");
    await databaseAdapter.connect();
    const stores = useRecordsStore();
    const settings = useSettingsStore();
    const runtime = useRuntimeStore();
    let isStorageFailing = false;
    const deps = {
        databaseAdapter,
        repositories: databaseAdapter.getAllRepositories(),
        records: toRecordsPort(stores),
        settings,
        runtime,
        stocksPage: 1,
        atomicImport: databaseAdapter.atomicImport,
        setStorage: async () => {
            if (isStorageFailing) throw new Error("storage full");
        }
    };

    const mapper = formMapper();
    const types = () => stores.bookingTypes.items;
    const stocks = () => stores.stocks.items.filter((stock) => stock.cID > 0);

    const account = (id: number) => mapper.mapAccountForm({
        id, swift: " cobadeff ", iban: pick(IBANS), logoUrl: "",
        withDepot: random() < 0.8, currency: pick(["EUR", "USD"])
    }) as AccountDb;
    const stock = (id: number, previous?: StockFormData) => mapper.mapStockForm({
        ...(previous ?? {meetingDay: "", quarterDay: "", url: " https://example.org ", askDates: DATE.ISO}),
        id, isin: pick(ISINS), company: pick([" SAP ", "BASF", "Apple"]), symbol: pick(["sap", "BAS ", "AAPL", ""]),
        fadeOut: random() < 0.2, firstPage: random() < 0.3
    }, settings.activeAccountId) as StockDb;
    const booking = (id: number, previous?: BookingFormData) => {
        const isCredit = random() < 0.5;
        return mapper.mapBookingForm({
            ...(previous ?? {
                description: pick(["", " x ", "Bäcker"]), marketPlace: pick(["", " XETRA "]),
                soliCredit: 0, soliDebit: pick(AMOUNTS), taxCredit: pick(AMOUNTS), taxDebit: 0,
                feeCredit: 0, feeDebit: pick(AMOUNTS), sourceTaxCredit: 0, sourceTaxDebit: pick(AMOUNTS),
                transactionTaxCredit: 0, transactionTaxDebit: pick(AMOUNTS)
            }),
            id,
            selected: pick(types()).cID,
            bookDate: `202${below(5)}-0${1 + below(9)}-1${below(9)}`,
            exDate: pick(["", "2024-05-05"]),
            credit: isCredit ? pick(AMOUNTS) : 0,
            debit: isCredit ? 0 : pick(AMOUNTS),
            stockId: stocks().length > 0 ? pick(stocks()).cID : 0,
            // Vuetify's number field delivers text.
            count: pick<number | string>(["10", 5, "2.5", "0,5", 3]) as number
        }, settings.activeAccountId, DATE.ISO, types()) as BookingDb;
    };

    const undos: Array<() => Promise<unknown>> = [];
    const steps: Record<string, () => Promise<unknown>> = {
        addAccount: () => {
            const accountData = account(0);
            return addAccountUsecase(deps, {
                accountData, withDepot: accountData.cWithDepot, bookingTypeLabels: LABELS, initMessages: MESSAGES
            });
        },
        editAccount: async () => {
            const previous = pick(stores.accounts.items);
            if (!previous) return;
            await updateAccountUsecase(deps, {
                account: account(previous.cID), previousWithDepot: previous.cWithDepot, bookingTypeLabels: LABELS
            });
        },
        deleteAccount: async () => {
            if (settings.activeAccountId < 1) return;
            const {deleted} = await deleteActiveAccountUsecase(deps, {initMessages: MESSAGES});
            undos.push(() => restoreAccountUsecase(deps, {deleted, initMessages: MESSAGES}));
        },
        switchAccount: async () => {
            const next = pick(stores.accounts.items);
            if (!next) return;
            const data = await databaseAdapter.getAccountRecords(next.cID);
            await setActiveAccountIdPersisted(deps, next.cID);
            await stores.init(data, MESSAGES);
        },
        addBooking: async () => {
            if (types().length > 0) await addBookingUsecase(deps, {bookingData: booking(0)});
        },
        editBooking: async () => {
            const previous = pick(stores.bookings.items);
            if (!previous) return;
            await updateBookingUsecase(deps, {booking: booking(previous.cID, bookingToFormData(previous))});
        },
        deleteBooking: async () => {
            const target = pick(stores.bookings.items);
            if (!target) return;
            const {deleted} = await removeBookingUsecase(deps, {bookingId: target.cID});
            if (deleted) undos.push(() => restoreBookingUsecase(deps, {booking: deleted}));
        },
        addStock: async () => {
            if (settings.activeAccountId > 0) await addStockUsecase(deps, {stockData: stock(0)});
        },
        editStock: async () => {
            const previous = pick(stocks());
            if (previous) await updateStockUsecase(deps, {stock: stock(previous.cID, stockToFormData(previous))});
        },
        deleteStock: async () => {
            const target = pick(stocks());
            if (!target) return;
            const result = await removeStockUsecase(deps, {
                stockId: target.cID,
                canDelete: (id) => !stores.bookings.items.some((entry) => entry.cStockID === id)
            });
            if (result.status !== "deleted" || !result.deleted) return;
            const {deleted} = result;
            undos.push(() => restoreStockUsecase(deps, {stock: deleted}));
        },
        addType: async () => {
            if (settings.activeAccountId < 1) return;
            await addBookingTypeUsecase(deps, {
                bookingTypeData: mapper.mapBookingTypeForm({
                    id: 0, name: pick(["Miete ", "Lohn", "kauf", "Strom  A"]),
                    role: pick([BOOKING_TYPE_ROLE.OTHER, BOOKING_TYPE_ROLE.BUY, BOOKING_TYPE_ROLE.SELL])
                }, settings.activeAccountId),
                isDuplicateName: (name) => stores.bookingTypes.isDuplicate(name)
            });
        },
        editType: async () => {
            const previous = pick(types());
            if (!previous) return;
            await updateBookingTypeUsecase(deps, {
                bookingType: mapper.mapBookingTypeForm({
                    id: previous.cID, name: pick(["Gas", "Lohn", "Kauf"]),
                    role: random() < 0.8 ? previous.cRole : BOOKING_TYPE_ROLE.OTHER
                }, settings.activeAccountId) as BookingTypeDb,
                isDuplicateName: (name, id) => stores.bookingTypes.isDuplicate(name, id)
            });
        },
        deleteType: async () => {
            const target = pick(types());
            if (!target) return;
            await deleteBookingTypeUsecase(deps, {
                bookingTypeId: target.cID, canDelete: (id) => !stores.bookings.hasBookingType(id)
            });
        },
        undo: async () => {
            await undos.pop()?.();
        }
    };
    const names = [
        ...Object.keys(steps), "addBooking", "addBooking", "addBooking", "editBooking", "addStock", "undo", "undo"
    ];

    const findProblem = async (): Promise<string | null> => {
        const loaded = await databaseAdapter.getAccountRecords(settings.activeAccountId);
        const inStores: RecordsDbData = {
            accountsDB: stores.accounts.items,
            bookingsDB: stores.bookings.items,
            bookingTypesDB: stores.bookingTypes.items,
            stocksDB: stores.stocks.items
        };
        for (const table of TABLES) {
            const [shown, stored] = [comparable(inStores[table]), comparable(loaded[table])];
            if (shown !== stored) return `${table} differ\n  store:    ${shown}\n  database: ${stored}`;
        }

        const {accountsDB, bookingsDB, bookingTypesDB, stocksDB} = await databaseAdapter.getAllRecords();
        const has = (rows: ReadonlyArray<{ cID: number }>, id: number) => rows.some((row) => row.cID === id);
        const orphan = [...bookingsDB, ...stocksDB, ...bookingTypesDB].find((row) => !has(accountsDB, row.cAccountNumberID))
            ?? bookingsDB.find((row) =>
                !has(bookingTypesDB, row.cBookingTypeID) || (row.cStockID > 0 && !has(stocksDB, row.cStockID)));
        if (orphan) return `refers to a missing record: ${JSON.stringify(orphan)}`;
        const oversold = findOversoldStocks({bookings: bookingsDB, stocks: stocksDB, bookingTypes: bookingTypesDB});
        if (oversold.length > 0) return "more shares sold than bought";
        const hidden = stocksDB.find((row) => row.cFadeOut === 1 && isStockHeld(
            bookingsDB, row.cID, bookingTypesDB.filter((type) => type.cAccountNumberID === row.cAccountNumberID)
        ));
        return hidden ? `stock ${hidden.cID} is hidden but holds shares` : null;
    };

    /** Exports everything and imports it again. */
    const findBackupProblem = async (): Promise<string | null> => {
        const before = await databaseAdapter.getAllRecords();
        if (before.accountsDB.length === 0) return null;
        const importExportAdapter = createImportExportAdapter();
        let backup = "";
        await exportDatabaseUsecase({
            databaseAdapter, importExportAdapter, runtime,
            browserAdapter: {
                manifest: () => ({version: "1.0"}),
                writeBufferToFile: async (text) => {
                    backup = text;
                    return true;
                }
            }
        }, {
            filename: "backup.json", settings: {} as Parameters<typeof exportDatabaseUsecase>[1]["settings"],
            confirmLargeFile: async () => true, notifyEstimatedSize: async () => undefined,
            confirmWritten: async () => true
        });

        const outcome: string[] = [];
        const note = (text: string) => async () => {
            outcome.push(text);
        };
        await importDatabaseUsecase({...deps, importExportAdapter, applySettings: async () => undefined}, {
            fileBlob: new Blob([backup]), initMessages: MESSAGES, onResetFileInput: () => undefined,
            onInvalidBackup: note("invalid"), onPasswordRejected: note("invalid"), onOversoldStocks: note("oversold"),
            confirmUndatedBookings: async () => false, confirmProceed: async () => true,
            prepareRollback: async () => true, onImported: note("imported"),
            onError: async (message) => {
                outcome.push(message);
            }
        });
        if (outcome.join() !== "imported") return `backup not imported: ${outcome.join()}`;

        const after = await databaseAdapter.getAllRecords();
        const changed = TABLES.find((table) => comparable(before[table]) !== comparable(after[table]));
        return changed ? `${changed} changed by the backup` : findProblem();
    };

    const history: string[] = [];
    let problem: string | null = null;
    try {
        await steps.addAccount();
        for (let left = 6 + below(16); left > 0 && problem === null; left--) {
            const name = pick(names);
            history.push(name);
            if (withFailures && random() < 0.25) {
                isStorageFailing = random() < 0.3;
                failingWrite = isStorageFailing ? 0 : 1 + below(3);
                history.push(isStorageFailing ? "(storage fails)" : `(write ${failingWrite} fails)`);
            }
            // A refused or failed step is fine as long as the data still agree.
            await steps[name]().catch(() => history.push("(refused)"));
            failingWrite = 0;
            isStorageFailing = false;
            problem = await findProblem();
        }
        problem ??= await findBackupProblem();
    } catch (err) {
        problem = String(err);
    } finally {
        await databaseAdapter.disconnect();
    }
    return problem === null ? null : `seed ${seed} [${history.join(" ")}]: ${problem}`;
}

describe("stored data, random sequences", () => {
    beforeEach(() => {
        failingWrite = 0;
        vi.stubGlobal("IDBKeyRange", IDBKeyRange);
        for (const method of ["add", "put", "delete"] as const) {
            const original = IDBObjectStore.prototype[method] as (..._args: unknown[]) => IDBRequest;
            vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
                if (failingWrite > 0 && --failingWrite === 0) {
                    throw new DOMException("disk full", "QuotaExceededError");
                }
                return original.apply(this, args);
            } as never);
        }
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it.each([
        {what: "every write succeeds", withFailures: false},
        {what: "some writes fail", withFailures: true}
    ])("keeps stores, database and backup the same when $what", async ({withFailures}) => {
        const problems: string[] = [];
        for (let seed = 1; seed <= SEQUENCES; seed++) {
            const problem = await runSequence(seed, withFailures);
            if (problem !== null) problems.push(problem);
        }

        expect(problems).toEqual([]);
    }, 60_000);
});
