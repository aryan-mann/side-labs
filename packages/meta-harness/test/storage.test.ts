import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/chord/context"
import { describe, expect, it, vi } from "vitest"
import { AgentHarness, defineExtension, memoryStorage, type StorageProvider } from "../src/index.js"
import { nodeJsonl, nodeSqlite, openNodeSqliteDatabase } from "../src/node.js"
import { sqliteStorage } from "../src/sqlite.js"
import { createTestModels, registerStorageConformance } from "../src/testing.js"

/** Exercise any backend in a private directory that is cleaned even on a failed assertion.
 * @param run - Consumer of the isolated temporary directory.
 */
async function inDirectory(run: (dir: string) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), "meta-harness-"))
	try {
		await run(dir)
	} finally {
		await rm(dir, { recursive: true, force: true })
	}
}

/** Verify restart, deduplication and application-level storage ownership.
 * @param provider - Opens the same exclusive session on each call.
 */
async function checkReopen(provider: StorageProvider) {
	const app = await AgentHarness.open(provider, createTestModels())
	let receipt
	try {
		const chat = await app.root()
		receipt = await chat.send("persist", "key")
		expect((await receipt.wait(ctx)).status).toBe("done")
	} finally {
		await app.close()
	}
	const next = createTestModels([])
	const reopened = await AgentHarness.open(provider, next)
	try {
		const chat = await reopened.root()
		expect((await chat.send("persist", "key")).id).toBe(receipt.id)
		await expect(chat.send("different", "key")).rejects.toThrow("different payload")
		expect(next.faux.state.callCount).toBe(0)
	} finally {
		await reopened.close()
	}
}

it("reopens both built-in file stores", () => inDirectory(async (dir) => {
	await checkReopen(nodeSqlite(join(dir, "session.sqlite")))
	await checkReopen(nodeJsonl(join(dir, "log")))
}))

it("keeps two host-owned prefixes and application data separate in a shared database", () => inDirectory(async (dir) => {
	const path = join(dir, "host.sqlite")
	const host = await openNodeSqliteDatabase(path)
	await host.exec("CREATE TABLE app (value TEXT); INSERT INTO app VALUES ('untouched')")
	await host.close()
	const connect = vi.fn(() => openNodeSqliteDatabase(path))
	await checkReopen(sqliteStorage(connect, { prefix: "first_" }))
	const other = await AgentHarness.open(sqliteStorage(connect, { prefix: "second_" }), createTestModels())
	try {
		const receipt = await (await other.root()).send("different", "key")
		expect((await receipt.wait(ctx)).status).toBe("done")
	} finally {
		await other.close()
	}
	expect(connect).toHaveBeenCalledTimes(3)
	const db = await openNodeSqliteDatabase(path)
	try {
		expect(await db.get("SELECT value FROM app")).toEqual({ value: "untouched" })
	} finally {
		await db.close()
	}
}))

it("opens lazily, closes injected storage on cancellation and binds cleanup to a live context", async () => {
	const provider = vi.fn(memoryStorage)
	const duplicate = defineExtension({ name: "same" })
	await expect(AgentHarness.open(provider, { ...createTestModels(), extensions: [duplicate, duplicate] })).rejects.toThrow("Duplicate extension")
	expect(provider).not.toHaveBeenCalled()
	const controller = new AbortController()
	const context = withAbortSignal(controller.signal, ctx)
	const store = memoryStorage()
	const close = vi.spyOn(store, "close")
	const cancelled: StorageProvider = (opening) => {
		expect(opening).toBe(context)
		controller.abort()
		return store
	}
	await expect(AgentHarness.open(cancelled, createTestModels(), context)).rejects.toThrow()
	expect(close).toHaveBeenCalledExactlyOnceWith(ctx)
	await expect(AgentHarness.open(provider, createTestModels(), context)).rejects.toThrow()
	expect(provider).not.toHaveBeenCalled()
})

registerStorageConformance({ describe, expect, it }, "host-supplied SQLite", async (use) => {
	const provider = sqliteStorage(() => openNodeSqliteDatabase(":memory:"), { prefix: "custom_" })
	const store = await provider(ctx)
	try {
		await use(store)
	} finally {
		await store.close(ctx)
	}
})
