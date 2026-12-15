import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { defineExtension, defineTool, MemoryStorage, UsageDoc } from "@earendil-works/pi-durable"
import { obj, str } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import { AgentHarness } from "../src/harness.ts"
import { createRunLimits } from "../src/limits.ts"
import { nodeSqlite } from "../src/node.ts"
import { fauxAssistantMessage as answer, createTestModels, fauxToolCall } from "../src/testing.ts"

const call = (name: string, args = {}) => answer(fauxToolCall(name, args), { stopReason: "toolUse" })

it("charges nested native tasks, refuses before execution, resets on new input and scopes conversations", async () => {
	let leaves = 0
	const leaf = defineTool({
		name: "leaf",
		description: "leaf",
		parameters: obj({}),
		execute: async () => {
			leaves++
			return {}
		}
	})
	const outer = defineTool({
		name: "outer",
		description: "outer",
		parameters: obj({}),
		execute: async (_args, api, context) => {
			const results = await Promise.all([api.executeTool("leaf", {}, context), api.executeTool("leaf", {}, context)])
			expect(results.filter((r) => r.isError)).toHaveLength(1)
			return {}
		}
	})
	const limits = createRunLimits({ maxToolCalls: 2, retention: 2 })
	const fixture = createTestModels([call("outer"), answer("done"), call("outer"), answer("done"), call("outer"), answer("done")])
	const h = await AgentHarness.open(new MemoryStorage(), { ...fixture, extensions: [limits.extension, defineExtension({ name: "tools", tools: [leaf, outer] })] })
	const view = limits.bind(h.engine)
	try {
		const chat = await h.root()
		await (await chat.send("first", "first")).wait(ctx)
		await h.engine.waitForIdle(ctx)
		const first = await view.status(chat.raw.id, ctx)
		expect(first.admitted).toBe(2)
		expect(first.records.length).toBeLessThanOrEqual(2)
		expect(leaves).toBe(1)
		await (await chat.send("second", "second")).wait(ctx)
		await h.engine.waitForIdle(ctx)
		const second = await view.status(chat.raw.id, ctx)
		expect(second.runId).not.toBe(first.runId)
		expect(second.admitted).toBe(2)
		const other = await h.createConversation()
		await (await other.send("third", "third")).wait(ctx)
		await h.engine.waitForIdle(ctx)
		expect((await view.status(other.raw.id, ctx)).runId).not.toBe(second.runId)
		expect(leaves).toBe(3)
	} finally {
		await h.close()
	}
})

it("deadline is checked before new nested calls; diagnostics never copy arguments or thrown text", async () => {
	let now = 1000,
		leaves = 0
	const secret = "Bearer secret-password-provider-body"
	const leaf = defineTool({
		name: "leaf",
		description: "leaf",
		parameters: obj({ text: str() }),
		execute: async () => {
			leaves++
			return {}
		}
	})
	const outer = defineTool({
		name: "outer",
		description: "outer",
		parameters: obj({ text: str() }),
		execute: async (_args, api, context) => {
			now = 1010
			expect((await api.executeTool("leaf", { text: secret }, context)).isError).toBe(true)
			throw new Error(secret)
		}
	})
	const limits = createRunLimits({ maxToolCalls: 10, maxRunMs: 10, now: () => now })
	const fixture = createTestModels([call("outer", { text: secret }), answer(secret)])
	const h = await AgentHarness.open(new MemoryStorage(), { ...fixture, now: () => now, extensions: [limits.extension, defineExtension({ name: "tools", tools: [leaf, outer] })] })
	const view = limits.bind(h.engine)
	try {
		const chat = await h.root()
		await (await chat.send(secret, "request")).wait(ctx)
		await h.engine.waitForIdle(ctx)
		const status = await view.status(chat.raw.id, ctx)
		expect(leaves).toBe(0)
		expect(status.records.map((r) => r.reason)).toEqual(["deadline", "tool_error"])
		expect(status.startedAt).toBe(1000)
		expect(status.deadline).toBe(1010)
		expect(JSON.stringify(status)).not.toContain(secret)
		expect(status.usage.scope).toBe("conversation")
		expect(Number.isFinite(status.usage.tokens)).toBe(true)
	} finally {
		await h.close()
	}
})

it("SQLite restart preserves admission and run identity; admitted safe replay is not charged twice", async () => {
	const dir = await mkdtemp(join(tmpdir(), "harness-limits-"))
	let entered!: () => void
	const gate = new Promise<void>((resolve) => {
		entered = resolve
	})
	let executions = 0,
		leaves = 0
	const leaf = defineTool({
		name: "leaf",
		description: "leaf",
		parameters: obj({}),
		execute: async () => {
			leaves++
			return {}
		}
	})
	const held = defineTool({
		name: "held",
		description: "held",
		parameters: obj({}),
		replay: "safe",
		execute: async (_args, api, context) => {
			executions++
			if (executions === 1) {
				entered()
				await new Promise<void>((_resolve, reject) => {
					const signal = context.abortSignal!
					if (signal.aborted) reject(signal.reason)
					else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
				})
			}
			expect((await api.executeTool("leaf", {}, context, { key: "stable" })).isError).toBe(true)
			return {}
		}
	})
	const tools = defineExtension({ name: "tools", tools: [held, leaf] })
	const fixture = createTestModels([call("held"), answer("finished")])
	let h: AgentHarness | undefined
	try {
		let limits = createRunLimits({ maxToolCalls: 1 })
		h = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), { ...fixture, extensions: [limits.extension, tools] })
		let view = limits.bind(h.engine)
		const chat = await h.root()
		const submission = await chat.send("start", "stable-input")
		await gate
		const before = await view.status(chat.raw.id, ctx)
		expect(before.admitted).toBe(1)
		await h.close()
		limits = createRunLimits({ maxToolCalls: 100 }) // active policy stays pinned
		h = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), { ...fixture, extensions: [limits.extension, tools] })
		view = limits.bind(h.engine)
		await h.resume()
		const recovered = await h.engine.submission(submission.id, ctx)
		await recovered!.wait(ctx)
		await h.engine.waitForIdle(ctx)
		const after = await view.status(chat.raw.id, ctx)
		expect(after.runId).toBe(before.runId)
		expect(after.admitted).toBe(1)
		expect(after.maxToolCalls).toBe(1)
		expect(executions).toBe(2)
		expect(leaves).toBe(0)
		expect(after.records.some((r) => r.reason === "tool_limit")).toBe(true)
	} finally {
		await h?.close()
		await rm(dir, { recursive: true, force: true })
	}
})

it("native maxTurns stops repeated model/tool rounds and diagnostics project exact native usage", async () => {
	let executions = 0
	const base = answer("").usage
	const usage = { ...base, input: 7, output: 3, totalTokens: 10, cost: { ...base.cost, total: 0.01 } }
	const tool = defineTool({
		name: "clock",
		description: "Clock fixture",
		parameters: obj({}),
		execute: async () => {
			executions++
			return { usage }
		}
	})
	const fixture = createTestModels([call("clock"), call("clock"), call("clock")])
	const limits = createRunLimits({ maxToolCalls: 24 })
	const harness = await AgentHarness.open(new MemoryStorage(), { ...fixture, agent: { ...fixture.agent, maxTurns: 2 }, extensions: [defineExtension({ name: "tools", tools: [tool] }), limits.extension] })
	const diagnostics = limits.bind(harness.engine)
	try {
		const chat = await harness.root()
		expect((await (await chat.send("Keep calling", "turn-bound")).wait(ctx)).status).toBe("unanswered")
		const status = await diagnostics.status(chat.id, ctx)
		expect(status.failureReason).toBe("turn_limit")
		expect(fixture.faux.state.callCount).toBe(2)
		expect(executions).toBe(2)
		const native = (await harness.engine.snapshot(UsageDoc, chat.id, ctx))!
		const modelTokens = Object.values(native.models).reduce((total, value) => total + value.totalTokens, 0)
		const modelCost = Object.values(native.models).reduce((total, value) => total + value.cost.total, 0)
		expect(modelTokens).toBeGreaterThan(0)
		expect(status.usage.tokens).toBe(modelTokens + 20)
		expect(status.usage.cost).toBeCloseTo(modelCost + 0.02)
	} finally {
		await harness.close()
	}
})

it("provider failures expose only a fixed native reason, never provider error bodies", async () => {
	const secret = "FAKE-provider-body-and-credential"
	const fixture = createTestModels([answer("", { stopReason: "error", errorMessage: secret })])
	const limits = createRunLimits({ maxToolCalls: 1 })
	const harness = await AgentHarness.open(new MemoryStorage(), { ...fixture, extensions: [limits.extension], settings: { retry: { maxRetries: 0 } } })
	const diagnostics = limits.bind(harness.engine)
	try {
		const chat = await harness.root()
		await (await chat.send("fail", "provider-error")).wait(ctx)
		const status = await diagnostics.status(chat.id, ctx)
		expect(status.failureReason).toBe("model_error")
		expect(JSON.stringify(status)).not.toContain(secret)
	} finally {
		await harness.close()
	}
})

it("validates portable bounds", () => {
	for (const maxToolCalls of [-1, NaN, Infinity, 0.5, 100001]) expect(() => createRunLimits({ maxToolCalls })).toThrow()
	expect(() => createRunLimits({ maxToolCalls: 0, maxRunMs: 0 })).toThrow()
	expect(() => createRunLimits({ maxToolCalls: 0, retention: 201 })).toThrow()
})
