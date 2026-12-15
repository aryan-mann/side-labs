import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx, withAbortSignal } from "@earendil-works/chord/context"
import { CompactionEntry, ConversationBusy, ConversationIdle, defineExtension, InboxDoc, MemoryStorage, type Storage } from "@earendil-works/pi-durable"
import { obj, str } from "@earendil-works/pi-schema"
import { afterEach, describe, expect, it } from "vitest"
import { AgentHarness } from "../src/harness.ts"
import { defineHostTool } from "../src/host-tools.ts"
import { nodeSqlite } from "../src/node.ts"
import { fauxAssistantMessage as answer, createTestModels, fauxToolCall } from "../src/testing.ts"

const opened: AgentHarness[] = []
afterEach(async () => {
	await Promise.all(opened.splice(0).map((h) => h.close()))
})

/** Open an isolated test session. @param responses Scripted provider responses. @param storage Isolated storage. */
async function open(responses: Parameters<typeof createTestModels>[0], storage: Storage = new MemoryStorage()) {
	const fixture = createTestModels(responses)
	const harness = await AgentHarness.open(storage, { ...fixture, settings: { compaction: { enabled: false }, retry: { maxRetries: 0 } } })
	opened.push(harness)
	return { harness, chat: await harness.root(), ...fixture }
}

/** Deterministic held response gate. No elapsed-time polling. */
function gate(): { promise: Promise<void>; release: () => void } {
	let release!: () => void
	const promise = new Promise<void>((resolve) => {
		release = resolve
	})
	return { promise, release }
}

describe("portable conversation primitives", () => {
	it("requires identities, deduplicates retries, and writes without invoking the model", async () => {
		const { chat, faux } = await open([answer("hello")])
		await expect(chat.send("bad", "")).rejects.toThrow("requestId")
		const first = await chat.send("hello", "request-1")
		expect((await first.wait(ctx)).status).toBe("done")
		expect((await chat.send("hello", "request-1")).id).toBe(first.id)
		await expect(chat.send("different", "request-1")).rejects.toThrow("different payload")
		const note = await chat.append({ kind: "app.note", data: "saved without a model" }, "note-1")
		expect((await note.wait(ctx)).status).toBe("done")
		expect(faux.state.callCount).toBe(1)
	})

	it("distinguishes send, steer, follow-up and scoped withdrawal", async () => {
		const held = gate()
		const { chat, harness } = await open([
			async () => {
				await held.promise
				return answer("first")
			},
			answer("second")
		])
		await expect(chat.steer("idle steering", "idle")).rejects.toBeInstanceOf(ConversationIdle)
		const first = await chat.send("start", "first")
		try {
			await expect(chat.send("busy", "busy")).rejects.toBeInstanceOf(ConversationBusy)
			const steer = await chat.steer("change direction", "steer")
			const queued = await chat.enqueue("next", "next")
			const withdrawn = await chat.enqueue("remove me", "withdrawn")
			const other = await harness.createConversation()
			expect(await other.withdraw(withdrawn.id)).toBe("not_found")
			expect(await chat.withdraw(withdrawn.id)).toBe("aborted")
			const inbox = await harness.engine.snapshot(InboxDoc, chat.id, ctx)
			expect(inbox?.items.map((i) => i.mode)).toEqual(["steer", "followUp"])
			held.release()
			expect((await first.wait(ctx)).status).toBe("done")
			expect((await steer.wait(ctx)).status).toBe("done")
			expect((await queued.wait(ctx)).status).toBe("done")
			expect((await withdrawn.wait(ctx)).status).toBe("unanswered")
		} finally {
			held.release()
		}
	})

	it("cancelling a waiter does not cancel the durable submission", async () => {
		const held = gate()
		const { chat } = await open([
			async () => {
				await held.promise
				return answer("still working")
			}
		])
		const input = await chat.send("work", "work")
		const controller = new AbortController()
		const waiting = input.wait(withAbortSignal(controller.signal, ctx))
		controller.abort()
		await expect(waiting).rejects.toThrow()
		held.release()
		expect((await input.wait(ctx)).status).toBe("done")
	})

	it("watch reconnect includes committed state and ends cleanly on close", async () => {
		const { chat, harness } = await open([answer("persistent answer")])
		const watch = await chat.watch()
		const updates: number[] = []
		watch.start(async (call) => {
			if (call.kind === "value") updates.push(call.value.entries.length)
		})
		await (await chat.send("hello", "watch")).wait(ctx)
		await chat.raw.waitForIdle(ctx)
		const reconnect = await chat.watch()
		expect(reconnect.value.entries.some((e) => e.kind === "pi.assistant")).toBe(true)
		await harness.close()
		expect((await watch.closed).kind).toBe("ended")
		expect(updates.length).toBeGreaterThan(0)
		expect((await reconnect.closed).kind).toBe("ended")
	})

	it("reopens SQLite, preserves receipts and transcript, then resumes", async () => {
		const dir = await mkdtemp(join(tmpdir(), "agent-harness-"))
		const fixture = createTestModels([answer("before restart"), answer("after restart")])
		const options = { ...fixture, settings: { compaction: { enabled: false } } }
		let current: AgentHarness | undefined
		try {
			current = await AgentHarness.open(nodeSqlite(join(dir, "session.sqlite")), options)
			const first = await current.root()
			const receipt = await first.send("remember me", "persistent")
			await receipt.wait(ctx)
			await current.close()
			current = await AgentHarness.open(nodeSqlite(join(dir, "session.sqlite")), options)
			const again = await current.root()
			expect(again.id).toBe(first.id)
			expect((await again.send("remember me", "persistent")).id).toBe(receipt.id)
			expect((await again.raw.entries({}, 100, undefined, ctx)).items.some((e) => e.kind === "pi.assistant")).toBe(true)
			await current.resume()
			expect((await (await again.send("continue", "second")).wait(ctx)).status).toBe("done")
		} finally {
			await current?.close()
			await rm(dir, { recursive: true, force: true })
		}
	})

	it("manual compaction is observable and preserves raw history", async () => {
		const fixture = createTestModels(Array.from({ length: 12 }, () => answer("details ".repeat(120))))
		const harness = await AgentHarness.open(new MemoryStorage(), { ...fixture, settings: { compaction: { enabled: false, keepRecentTokens: 10, reserveTokens: 100 } } })
		opened.push(harness)
		const chat = await harness.root()
		for (let i = 0; i < 4; i++) await (await chat.send(`question ${i} ${"context ".repeat(100)}`, `q-${i}`)).wait(ctx)
		const before = (await chat.raw.entries({}, 100, undefined, ctx)).items.length
		const task = await chat.compact("Preserve decisions")
		const result = await harness.engine.waitForTask(task, ctx)
		expect(result.state.outcome.status).toBe("completed")
		if (result.state.outcome.status !== "completed") throw new Error("Compaction failed")
		expect(result.state.outcome.result.submissionId).toBeDefined()
		const placed = await harness.engine.submission(result.state.outcome.result.submissionId!, ctx)
		expect((await placed!.wait(ctx)).status).toBe("done")
		const entries = (await chat.raw.entries({}, 100, undefined, ctx)).items
		expect(entries.length).toBeGreaterThan(before)
		expect(entries.some(CompactionEntry.is)).toBe(true)
	})
})

describe("host tools", () => {
	it.each(["safe", "unsafe"] as const)("interrupted %s tool follows its declared replay policy after SQLite reopen", async (replay) => {
		const dir = await mkdtemp(join(tmpdir(), "harness-tool-recovery-"))
		const entered = gate()
		let calls = 0
		const tool = defineHostTool(
			{
				name: "held",
				description: "Held host tool",
				parameters: obj({}),
				replay,
				async execute(_args, api, context) {
					calls++
					if (calls === 1) {
						entered.release()
						await new Promise<void>((_resolve, reject) => {
							const signal = context.abortSignal!
							if (signal.aborted) reject(signal.reason)
							else signal.addEventListener("abort", () => reject(signal.reason), { once: true })
						})
					}
					return { output: [{ type: "text", text: `finished task ${api.taskId}` }] }
				}
			},
			() => ({ allow: true })
		)
		const fixture = createTestModels([answer(fauxToolCall("held", {}), { stopReason: "toolUse" }), answer("run finished"), answer("follow-up finished")])
		const options = { ...fixture, extensions: [defineExtension({ name: "host", tools: [tool] })], settings: { retry: { maxRetries: 0 } } }
		let h: AgentHarness | undefined
		try {
			h = await AgentHarness.open(nodeSqlite(join(dir, "session.sqlite")), options)
			const chat = await h.root()
			const input = await chat.send("run tool", "tool-input")
			await entered.promise
			const followUp = await chat.enqueue("afterward", "queued-input")
			await h.close()
			h = await AgentHarness.open(nodeSqlite(join(dir, "session.sqlite")), options)
			await h.resume()
			expect((await (await h.engine.submission(input.id, ctx))!.wait(ctx)).status).toBe("done")
			expect((await (await h.engine.submission(followUp.id, ctx))!.wait(ctx)).status).toBe("done")
			expect(calls).toBe(replay === "safe" ? 2 : 1)
			const records = await (await h.root()).raw.entries({}, 100, undefined, ctx)
			if (replay === "unsafe") expect(JSON.stringify(records)).toContain("interrupted")
		} finally {
			await h?.close()
			await rm(dir, { recursive: true, force: true })
		}
	})

	it("validates arguments and denies before executing host effects", async () => {
		let executed = 0
		const tool = defineHostTool(
			{
				name: "save",
				description: "Save text",
				parameters: obj({ text: str() }),
				replay: "unsafe",
				async execute() {
					executed++
					return { output: [{ type: "text", text: "saved" }] }
				}
			},
			() => ({ allow: false, reason: "not authorized" })
		)
		const fixture = createTestModels([answer(fauxToolCall("save", { text: "hello" }), { stopReason: "toolUse" }), answer("denied")])
		const h = await AgentHarness.open(new MemoryStorage(), { ...fixture, extensions: [defineExtension({ name: "host", tools: [tool] })] })
		opened.push(h)
		const chat = await h.root()
		await (await chat.send("save", "save")).wait(ctx)
		expect(executed).toBe(0)
		const entries = (await chat.raw.entries({}, 100, undefined, ctx)).items
		expect(JSON.stringify(entries)).toContain("host_denied")
	})

	it("executes allowed typed host tools with stable task identity", async () => {
		const ids: number[] = []
		const tool = defineHostTool(
			{
				name: "echo",
				description: "Echo",
				parameters: obj({ text: str() }),
				replay: "safe",
				async execute(args, api) {
					ids.push(api.taskId)
					return { output: [{ type: "text", text: args.text }] }
				}
			},
			() => ({ allow: true })
		)
		const fixture = createTestModels([answer(fauxToolCall("echo", { text: "hello" }), { stopReason: "toolUse" }), answer("done")])
		const h = await AgentHarness.open(new MemoryStorage(), { ...fixture, extensions: [defineExtension({ name: "host", tools: [tool] })] })
		opened.push(h)
		await (await (await h.root()).send("echo", "echo")).wait(ctx)
		expect(ids).toHaveLength(1)
		expect(ids[0]).toBeGreaterThan(0)
	})
})
