import type { Context } from "@earendil-works/chord/context"
import { type SqliteDatabase, SqliteStorage, type SqliteStorageOptions } from "@earendil-works/pi-durable/storage/sqlite"
import type { StorageProvider } from "./storage.js"

export type { SqliteDatabase, SqliteExecutor, SqliteStorageOptions, SqliteValue } from "@earendil-works/pi-durable/storage/sqlite"

/**
 * Use Pi's schema, transactions and migrations with a host-supplied SQLite driver.
 * @param connect - Provide an exclusive SQLite connection or lease. Its close method releases it.
 * @param options - Optional stable prefix for all Pi tables and indexes.
 */
export function sqliteStorage(connect: (context: Context) => SqliteDatabase | Promise<SqliteDatabase>, options: SqliteStorageOptions = {}): StorageProvider {
	const { prefix } = options
	return async (context) => SqliteStorage.open(await connect(context), { prefix })
}
