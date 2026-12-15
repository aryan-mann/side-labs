import { describe, expect, it } from "vitest"
import {
	AgentHarness,
	BACKGROUND_CONTEXT as ctx,
	createCommandQueue,
	defineExtension,
	descriptionMarker,
	memoryStorage,
	observeDiscovery,
	promptSections,
	promptUsage,
	readDiscovery,
	recordNestedDiscovery,
	recoverQueue,
	searchToolCatalog,
	selectToolContracts,
	stableToolOrder,
	withdrawQueued
} from "../src/index.js"
import { createTestModels, fauxAssistantMessage as answer } from "../src/testing.js"

const names = { list: "browse", describe: "inspect" }
const catalog = ["item", "get_item", "get_items", "delete"].map((toolName) => ({ toolName, group: "Stock", label: "Inventory " + toolName }))

describe("progressive discovery", () => {
	it("ranks before paging and treats glob metacharacters literally except * and ?", () => {
		expect(searchToolCatalog(catalog, { query: "item", limit: 1 })).toEqual({ items: [catalog[0]], nextOffset: 1, total: 3 })
		expect(searchToolCatalog(catalog, { query: "stock get", limit: 1, offset: 1 })).toEqual({ items: [catalog[2]], nextOffset: null, total: 2 })
		expect(() => searchToolCatalog(catalog, { limit: 0 })).toThrow()
		expect(selectToolContracts(catalog, ["get_items", "unknown"], ["get_?tem*", ".*", "*a".repeat(50)])).toEqual({
			tools: [catalog[2], catalog[1]],
			missingNames: ["unknown"],
			unmatchedGlobs: [".*", "*a".repeat(50)]
		})
		expect(() => selectToolContracts([...catalog, ...catalog], ["item"])).toThrow("Duplicate")
	})

	it("rejects unrelated producers and stale or unversioned descriptions", async () => {
		const tool = { toolName: "item", schema: { x: 1, y: 2 } }
		const marker = await descriptionMarker([tool], () => "a")
		expect(await descriptionMarker([{ schema: { y: 2, x: 1 }, toolName: "item" }], () => "a")).toEqual(marker)
		expect(await descriptionMarker([tool], () => "b")).not.toEqual(marker)
		expect(await descriptionMarker([{ ...tool, schema: { x: 3 } }], () => "a")).not.toEqual(marker)
		const state = { listed: false, described: new Map<string, string>() }
		observeDiscovery(state, names, "external", { toolDiscovery: marker })
		observeDiscovery(state, names, names.describe, { toolDiscovery: { kind: "describe", names: ["item"] } })
		expect(state.described.size).toBe(0)
		observeDiscovery(state, names, names.describe, { toolDiscovery: marker })
		expect(state.described.get("item")).toBe(marker.revisions[0]!.revision)
	})

	it("isolates nested evidence by turn and invalidates on real manual compaction", async () => {
		const fixture = createTestModels(Array.from({ length: 12 }, () => answer("details ".repeat(120))))
		const app = await AgentHarness.open(memoryStorage, { ...fixture, settings: { compaction: { enabled: false, keepRecentTokens: 10, reserveTokens: 100 } } })
		try {
			const chat = await app.root()
			for (let i = 0; i < 4; i++) await (await chat.send("question " + i + "context ".repeat(100), "request" + i)).wait(ctx)
			const args = [app.engine, chat.id, names, ctx] as const
			await app.engine.commit(async (tx) => {
				await tx.appendEntry(chat.id, {
					kind: "fixture.orphan",
					model: [{ role: "toolResult", toolCallId: "orphan", toolName: names.list, content: [], details: { toolDiscovery: { kind: "list" } }, timestamp: 1, isError: false }]
				})
			}, ctx)
			expect((await readDiscovery(...args)).listed).toBe(false)
			await recordNestedDiscovery(...args, "first", names.list, { toolDiscovery: { kind: "list" } })
			expect((await readDiscovery(...args, "first")).listed).toBe(true)
			expect((await readDiscovery(...args, "other")).listed).toBe(false)
			expect((await readDiscovery(...args)).listed).toBe(false)
			const result = await app.engine.waitForTask(await chat.compact(), ctx)
			if (result.state.outcome.status !== "completed") throw new Error("Compaction failed")
			const submission = await app.engine.submission(result.state.outcome.result.submissionId!, ctx)
			expect((await submission!.wait(ctx)).status).toBe("done")
			expect((await readDiscovery(...args, "first")).listed).toBe(false)
		} finally {
			await app.close()
		}
	})
})

describe("cache-friendly prompt preparation", () => {
	it("renders once per request and sends only changed sections", async () => {
		let renders = 0
		const sections = promptSections(["policy", "memory"], async () => ({ policy: "Fixed", memory: ["Old", "New", undefined][renders++] }))
		const fixture = createTestModels([answer("one"), answer("two"), answer("three")])
		const app = await AgentHarness.open(memoryStorage, { ...fixture, extensions: [defineExtension({ name: "app.instructions", sections })] })
		try {
			const chat = await app.root()
			for (const id of ["a", "b", "c"]) await (await chat.send("hello", id)).wait(ctx)
			const messages = (await chat.raw.context(ctx)).messages
			expect(messages.flatMap((m) => (m.role === "system" ? [m.sections] : []))).toEqual([{ policy: "Fixed", memory: "Old" }, { memory: "New" }, { memory: null }])
			expect(renders).toBe(3)
			expect(promptUsage({ input: 12, cacheRead: 60, cacheWrite: 28 })).toEqual({ total: 100, cached: 60, written: 28, hitRate: 0.6 })
			expect(stableToolOrder([{ name: "b" }, { name: "a" }]).map((t) => t.name)).toEqual(["a", "b"])
		} finally {
			await app.close()
		}
	})
})

describe("ordered recovery", () => {
	it("repairs an ambiguous write and out-of-order hydration without rereading committed content", async () => {
		const ids = Array.from({ length: 2048 }, (_, i) => String(i))
		const committed = new Set<string>()
		let reads = 0,
			active = 0,
			peak = 0
		const options = {
			source: [...ids, ...ids],
			known: committed,
			concurrency: 8,
			/** Simulate different hydration latencies. @param id - Source receipt. */
			async load(id: string) {
				expect(committed.has(id)).toBe(false)
				reads++
				peak = Math.max(peak, ++active)
				if (Number(id) % 2 === 0) await Promise.resolve()
				await Promise.resolve()
				active--
				return id
			},
			/** Drop the first acknowledgement after durable placement. @param id - Stable identity. */
			async admit(id: string) {
				if (committed.has(id)) throw new Error("double write")
				committed.add(id)
				if (id === "103") throw new Error("lost ack")
			}
		}
		await expect(recoverQueue(options)).rejects.toThrow("lost ack")
		expect([...committed]).toEqual(ids.slice(0, 104))
		expect(await recoverQueue(options)).toEqual({ admitted: 1944, skipped: 2152 })
		expect([...committed]).toEqual(ids)
		expect(peak).toBe(8)
		expect(reads).toBe(ids.length)
	})

	it("stops at a failed read, honors cancellation, and continues after a rejected command", async () => {
		const order: string[] = []
		const run = createCommandQueue()
		const options = {
			source: ["a", "b", "c"],
			known: new Set<string>(),
			load: async (id: string) => {
				if (id === "b") throw new Error("missing")
				return id
			},
			admit: async (id: string) => order.push(id)
		}
		const failed = run(() => recoverQueue(options))
		const next = run(async () => order.push("next"))
		await expect(failed).rejects.toThrow("missing")
		await next
		await expect(recoverQueue({ ...options, signal: AbortSignal.abort() })).rejects.toThrow()
		expect(order).toEqual(["a", "next"])
	})

	it("resolves withdrawal by scoped placement even on replay", async () => {
		const fixture = createTestModels([answer("ok")])
		const app = await AgentHarness.open(memoryStorage, fixture)
		try {
			const chat = await app.root()
			const other = await app.createConversation()
			const ticket = await chat.send("hello", "root")
			await ticket.wait(ctx)
			expect(await withdrawQueued(app.engine, chat.id, ticket.id, ctx)).toBe("placed")
			await expect(withdrawQueued(app.engine, other.id, ticket.id, ctx)).rejects.toThrow("Missing scoped")
		} finally {
			await app.close()
		}
	})
})
