import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { MemoryStorage, type Storage, type StorageWrite } from "@earendil-works/pi-durable"
import { afterEach, describe, expect, it } from "vitest"
import { AgentHarness } from "../src/harness.ts"
import { createHistoryImport, type HistoryRecord, requireSealedHistory } from "../src/history-import.ts"
import { createTestModels } from "../src/testing.ts"

const identity = { ownerId: "owner-a", importId: "export-v1" }
const opened: AgentHarness[] = []
afterEach(async () => {
	await Promise.all(opened.splice(0).map((app) => app.close()))
})

/** Real memory backend retained across simulated process lifetimes, with one-shot commit failures. */
class ReopenMemory extends MemoryStorage {
	fault: "before" | "after" | undefined
	batches: (readonly StorageWrite[])[] = []
	/** Retain only this isolated test store across harness closes. */
	override async close(): Promise<void> {
		// Keep the isolated in-memory store available to the next simulated process.
	}
	/** Fail before durability or after durability but before acknowledgment. @param args Native storage commit arguments. */
	override async commit(...args: Parameters<Storage["commit"]>): ReturnType<Storage["commit"]> {
		const fault = this.fault
		this.fault = undefined
		if (fault === "before") throw new Error("injected before commit")
		if (fault === "after") {
			await super.commit(
				args[0],
				() => {
					// Simulate a committed write whose durability acknowledgment never arrives.
				},
				args[2]
			)
			throw new Error("injected lost acknowledgment")
		}
		const result = await super.commit(...args)
		this.batches.push(...args[0])
		return result
	}
}
/** Open real Pi with a deterministic, credential-free provider. @param storage Isolated test storage. */
async function open(storage: Storage = new MemoryStorage()) {
	const fixture = createTestModels()
	const app = await AgentHarness.open(storage, { ...fixture, settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } } })
	opened.push(app)
	const chat = await app.root()
	return { app, chat, faux: fixture.faux, history: createHistoryImport(app.engine, chat.id, identity) }
}
/** Build a model-visible passive user record. @param sourceId Host record identity. @param text Converted message. */
function record(sourceId: string, text = sourceId): HistoryRecord {
	return { sourceId, entry: { kind: "host.history", data: { text }, model: [{ role: "user", content: text, timestamp: 0 }] } }
}

describe("passive history import", () => {
	it("atomically maps multiple entries, checkpoints multiple batches, retries, and gates live admission", async () => {
		const storage = new ReopenMemory()
		const { app, chat, history, faux } = await open(storage)
		await expect(app.engine.commit((tx) => requireSealedHistory(tx, chat.id, identity), ctx)).rejects.toThrow()
		await history.begin()
		await history.begin()
		await expect(app.engine.commit((tx) => requireSealedHistory(tx, chat.id, identity), ctx)).rejects.toThrow("not sealed")
		const batch = [record("one"), record("two")]
		const first = await history.batch(0, batch)
		expect(first.map((receipt) => receipt.sourceId)).toEqual(["one", "two"])
		expect(first.every((receipt) => /^[a-f0-9]{64}$/.test(receipt.digest))).toBe(true)
		expect(await history.batch(0, batch)).toEqual(first)
		const stored = storage.batches.find((writes) => writes.filter((write) => write.type === "entry").length === 2)!
		expect(stored).toBeDefined()
		expect(stored.some((write) => write.type === "document.change" || write.type === "document.create")).toBe(true)
		const second = await history.batch(2, [record("three")])
		expect((await history.read()).receipts).toEqual([...first, ...second])
		expect(faux.state.callCount).toBe(0)
		expect((await chat.raw.entries({ order: "ascending" }, 100, undefined, ctx)).items.map((entry) => entry.id)).toEqual([...first, ...second].map((receipt) => receipt.entryId))
		await expect(history.seal(2)).rejects.toThrow("count")
		await history.seal(3)
		await expect(history.batch(3, [record("four")])).rejects.toThrow("sealed")
		// Guard and Pi admission share one commit, not a check-then-act race.
		const submissionId = await app.engine.commit(async (tx) => {
			await requireSealedHistory(tx, chat.id, identity)
			return chat.raw.submit(tx, { type: "input", content: "live", requestId: "live-1" })
		}, ctx)
		expect((await (await app.engine.submission(submissionId, ctx))!.wait(ctx)).status).toBe("done")
		expect(faux.state.callCount).toBe(1)
		await history.seal(3)
		expect(await history.batch(0, batch)).toEqual(first)
	})

	it("rejects payload/order/boundary/source conflicts and wrong owner/import without changing progress", async () => {
		const { app, chat, history } = await open()
		await history.begin()
		const first = await history.batch(0, [record("one"), record("two")])
		await expect(history.batch(0, [record("one", "changed"), record("two")])).rejects.toThrow("conflict")
		await expect(history.batch(0, [record("two"), record("one")])).rejects.toThrow("conflict")
		await expect(history.batch(0, [record("one")])).rejects.toThrow("conflict")
		await expect(history.batch(1, [record("three")])).rejects.toThrow("checkpoint")
		await expect(history.batch(2, [record("new"), record("one")])).rejects.toThrow("already imported")
		await expect(history.batch(2, [record("new"), record("new")])).rejects.toThrow("Duplicate")
		for (const binding of [
			{ ...identity, ownerId: "owner-b" },
			{ ...identity, importId: "export-v2" }
		]) {
			const other = createHistoryImport(app.engine, chat.id, binding)
			await expect(other.begin()).rejects.toThrow("identity")
			await expect(other.batch(0, [record("one"), record("two")])).rejects.toThrow("identity")
			await expect(other.seal(2)).rejects.toThrow("identity")
			await expect(other.read()).rejects.toThrow("identity")
		}
		expect((await history.read()).receipts).toEqual(first)
		expect((await chat.raw.entries({}, 100, undefined, ctx)).items).toHaveLength(2)
	})

	it("detaches caller data and treats object key order as identical", async () => {
		const { history } = await open()
		await history.begin()
		const input = [record("one")]
		const pending = history.batch(0, input)
		input[0]!.entry = { kind: "changed" }
		const first = await pending
		const original = record("one")
		expect(await history.batch(0, [{ entry: { model: original.entry.model!, data: original.entry.data!, kind: original.entry.kind }, sourceId: "one" }])).toEqual(first)
	})

	it("refuses nonfresh targets, forks, foreign appends and unsupported reference fields", async () => {
		const { app, chat, history, faux } = await open()
		await history.begin()
		await expect(history.batch(0, [{ sourceId: "bad", entry: { kind: "pi.reset", head: "self" } }])).rejects.toThrow("Unsupported")
		const receipts = await history.batch(0, [record("one")])
		const fork = await chat.raw.fork(receipts[0]!.entryId, { ownership: { kind: "ownerless" } }, ctx)
		await expect(createHistoryImport(app.engine, fork.id, identity).begin()).rejects.toThrow("fresh/idle")
		await chat.raw.commit((tx) => tx.appendEntry(chat.id, { kind: "foreign" }), ctx)
		await expect(history.batch(1, [record("two")])).rejects.toThrow("modified")
		await expect(history.seal(1)).rejects.toThrow("modified")
		const other = await app.createConversation()
		await other.raw.commit((tx) => tx.appendEntry(other.id, { kind: "existing" }), ctx)
		await expect(createHistoryImport(app.engine, other.id, identity).begin()).rejects.toThrow("fresh/idle")
		expect(faux.state.callCount).toBe(0)
	})

	it("refuses a target with admitted work even before its scheduler starts", async () => {
		const { app, chat, history, faux } = await open()
		await app.engine.commit((tx) => chat.raw.submit(tx, { type: "input", content: "pending", requestId: "pending" }), ctx)
		await expect(history.begin()).rejects.toThrow("fresh/idle")
		expect(faux.state.callCount).toBe(0)
	})

	it.each(["before", "after"] as const)("recovers an atomic batch after %s-durability failure", async (fault) => {
		const storage = new ReopenMemory()
		let current = await open(storage)
		await current.history.begin()
		const first = await current.history.batch(0, [record("one")])
		storage.fault = fault
		await expect(current.history.batch(1, [record("two"), record("three")])).rejects.toThrow("injected")
		await current.app.engine.closed
		current = await open(storage)
		const recovered = await current.history.read()
		expect(recovered.count).toBe(fault === "before" ? 1 : 3)
		expect((await current.chat.raw.entries({}, 100, undefined, ctx)).items).toHaveLength(recovered.count)
		const retried = await current.history.batch(1, [record("two"), record("three")])
		if (fault === "after") expect(retried).toEqual(recovered.receipts.slice(1))
		expect(await current.history.batch(0, [record("one")])).toEqual(first)
		await current.history.seal(3)
		await current.app.close()
		current = await open(storage)
		await current.history.begin()
		await current.history.seal(3)
		expect((await current.history.read()).sealed).toBe(true)
		expect(await current.history.batch(1, [record("two"), record("three")])).toEqual(retried)
		expect(current.faux.state.callCount).toBe(0)
	})

	it("serializes concurrent retries and allows an explicitly empty sealed import", async () => {
		const { app, history } = await open()
		await history.begin()
		const [a, b] = await Promise.all([history.batch(0, [record("one")]), history.batch(0, [record("one")])])
		expect(a).toEqual(b)
		expect((await history.read()).count).toBe(1)
		const empty = await app.createConversation()
		const importer = createHistoryImport(app.engine, empty.id, identity)
		await importer.begin()
		await importer.seal(0)
		await app.engine.commit((tx) => requireSealedHistory(tx, empty.id, identity), ctx)
	})
})
