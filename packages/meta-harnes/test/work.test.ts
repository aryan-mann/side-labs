import { it, expect } from "vitest"
import { createTestModels } from "../src/testing.ts"
import {
	AgentHarness,
	BACKGROUND_CONTEXT as ctx,
	memoryStorage,
	createScheduler,
	createSubagents,
	historyWindow,
	queueOrder,
	approvalFingerprint,
	phaseTimer,
	summarizeWork,
} from "../src/index.ts"

it("bounds concurrent children, matches the exact result, isolates owners and never submits to the parent", async () => {
	const children = createSubagents({
		maxActive: 2,
		run: async (request, previous, signal) => {
			if (request.title === "held") await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
			return (previous ?? "") + request.instruction
		},
	})
	const fixture = createTestModels()
	const app = await AgentHarness.open(memoryStorage, { ...fixture, extensions: [children.extension] })
	try {
		const chat = (await app.root()).raw
		const other = (await app.createConversation()).raw
		const service = children.bind(app.engine)
		const a = { title: "held", instruction: "first", requestId: "1" }
		const one = await service.start(chat, a, ctx)
		expect(await service.start(chat, a, ctx)).toBe(one)
		await expect(service.start(chat, { ...a, instruction: "replacement" }, ctx)).rejects.toThrow(/conflict/)
		const two = await service.start(chat, { ...a, requestId: "2" }, ctx)
		await expect(service.start(chat, { ...a, requestId: "3" }, ctx)).rejects.toThrow(/limit/)
		await expect(service.stop(other, one, ctx)).rejects.toThrow(/Unknown/)
		await service.stop(chat, two, ctx)
		expect((await service.wait(chat, [one, two], "any", ctx)).map((row) => row.status)).toEqual(["running", "aborted"])
		const three = await service.start(chat, { ...a, requestId: "3", title: "work" }, ctx)
		await service.stop(chat, one, ctx)
		const rows = await service.wait(chat, [one, three], "all", ctx)
		expect(rows[1]?.text).toBe("first")
		const four = await service.start(chat, { title: "message", requestId: "4", instruction: " again", previous: three }, ctx)
		expect((await service.wait(chat, [four], "all", ctx))[0]?.text).toBe("first again")
		expect(fixture.faux.state.callCount).toBe(0)
		expect(await service.start(chat, a, ctx)).toBe(one)
	} finally {
		await app.close()
	}
})
it("queues a follow-up behind a child and stops it cleanly when the predecessor fails", async () => {
	let count = 0
	const children = createSubagents({
		run: async (_, __, signal) => {
			count++
			return await new Promise<string>((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }))
		},
	})
	const h = await AgentHarness.open(memoryStorage, { ...createTestModels(), extensions: [children.extension] })
	try {
		const api = children.bind(h.engine),
			chat = (await h.root()).raw
		const spec = { requestId: "one", title: "analysis", instruction: "first" }
		const one = await api.start(chat, spec, ctx)
		const two = await api.start(chat, { ...spec, requestId: "two", previous: one }, ctx)
		await api.stop(chat, one, ctx)
		expect((await api.wait(chat, [one, two], "all", ctx)).map((row) => row.status)).toEqual(["aborted", "failed"])
		expect(count).toBeLessThanOrEqual(1)
	} finally {
		await h.close()
	}
})
it("retries ambiguous delivery with the same key without repeating the condition", async () => {
	let checks = 0
	const keys: string[] = []
	const scheduler = createScheduler({
		checks: {
			ready: {
				version: "1",
				run: async () => {
					checks++
					return true
				},
			},
		},
		deliver: async ({ spec }) => {
			keys.push(spec.requestId)
			if (keys.length === 1) throw new Error("lost acknowledgment")
		},
	})
	const h = await AgentHarness.open(memoryStorage, { ...createTestModels(), extensions: [scheduler.extension] })
	try {
		const id = await scheduler
			.bind(h.engine)
			.schedule(
				(await h.root()).raw,
				{ kind: "poll", check: "ready", version: "1", args: {}, timeoutMs: 500, everyMs: 1000, maxChecks: 2, at: 1, title: "test", text: "hello", requestId: "stable" },
				ctx,
			)
		expect((await h.engine.waitForTask(id, ctx)).state.outcome.status).toBe("completed")
		expect(checks).toBe(1)
		expect(keys).toEqual(["stable", "stable"])
	} finally {
		await h.close()
	}
})
it("keeps retired schedule keys authoritative after 1,024 admissions and caps only live work", async () => {
	const deliveries = new Set<string>()
	const scheduler = createScheduler({
		maxActive: 3,
		deliver: async ({ spec }) => {
			deliveries.add(spec.requestId)
		},
	})
	const app = await AgentHarness.open(memoryStorage, { ...createTestModels(), extensions: [scheduler.extension] })
	try {
		const api = scheduler.bind(app.engine)
		const chat = (await app.root()).raw
		const spec = { kind: "once" as const, title: "test", text: "tick", at: 1, requestId: "0" }
		let first
		for (let i = 0; i < 1024; i++) {
			const id = await api.schedule(chat, { ...spec, requestId: String(i) }, ctx)
			first ??= id
			expect((await app.engine.waitForTask(id, ctx)).state.outcome.status).toBe("completed")
		}
		expect(await api.schedule(chat, spec, ctx)).toBe(first)
		await expect(api.schedule(chat, { ...spec, text: "change" }, ctx)).rejects.toThrow(/conflict/)
		expect(deliveries.size).toBe(1024)
		expect((await api.list(chat, ctx)).length).toBeLessThanOrEqual(3)
	} finally {
		await app.close()
	}
}, 30000)
it("keeps tool groups intact, detects stale queue and policy and isolates timing failures", async () => {
	expect(historyWindow(["a", "文", "c"], 6, (a, b) => a === "文" && b === "c").items).toEqual(["a"])
	expect(historyWindow(["文", "c"], 1, () => true).items).toEqual(["文", "c"])
	expect(() => queueOrder(["a"], ["b"], ["a"])).toThrow()
	expect(() => queueOrder(["a", "b"], ["a", "b"], ["b", "b"])).toThrow()
	expect(await approvalFingerprint([1], { b: 2, a: 1 })).toBe(await approvalFingerprint([1], { a: 1, b: 2 }))
	expect(await approvalFingerprint([2], { a: 1 })).not.toBe(await approvalFingerprint([1], { a: 1 }))
	expect(
		await phaseTimer(() => {
			throw Error()
		})("open", async () => 3),
	).toBe(3)
	expect(
		summarizeWork([
			{ kind: "child", id: "a", title: "child" },
			{ kind: "scheduled", id: "b", title: "wake", dueAt: 40 },
		]),
	).toMatchObject({ children: 1, scheduled: 1, next: { dueAt: 40 } })
})
