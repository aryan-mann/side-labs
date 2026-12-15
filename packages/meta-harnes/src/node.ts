import { openNodeJsonlStorage, type JsonlStorageOptions } from "@earendil-works/pi-durable/storage/jsonl/node"
import { openNodeSqliteStorage, type NodeSqliteStorageOptions } from "@earendil-works/pi-durable/storage/sqlite/node"
import type { StorageProvider } from "./storage.js"

export type { NodeSqliteStorageOptions } from "@earendil-works/pi-durable/storage/sqlite/node"
export { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node"

/**
 * Create a provider backed by Node's SQLite driver. Only one writer may own a database prefix.
 * @param path - Path to a private database.
 * @param options - Stable table prefix and connection settings.
 */
export function nodeSqlite(path: string, options: Omit<NodeSqliteStorageOptions, "mode"> = {}): StorageProvider {
	const config = { ...options }
	return () => openNodeSqliteStorage(path, config)
}

/**
 * Create a single-writer provider backed by an append-only JSONL directory.
 * @param directory - Private directory owned by this session.
 * @param options - File synchronization policy. Enable fsync for durable writes.
 */
export function nodeJsonl(directory: string, options: Pick<JsonlStorageOptions, "fsync"> = {}): StorageProvider {
	const { fsync = true } = options
	return (context) => openNodeJsonlStorage(directory, context, { fsync })
}
