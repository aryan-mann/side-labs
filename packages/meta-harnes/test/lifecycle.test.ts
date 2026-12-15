import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { nodeSqlite } from "../src/node.ts"
import { obj, str } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import {
	AgentHarness, ApprovalsDoc, BACKGROUND_CONTEXT as ctx, createExtensionRegistry, createToolIntent, createToolPermissions,
	defineExtension, defineTool, memoryStorage, type AuthorizationPhase, type ConversationId,
} from "../src/index.ts"
import { createTestModels, fauxAssistantMessage as answer, fauxToolCall } from "../src/testing.ts"

/** Resolve by publication even when the decision was persisted before subscription.
 * @param app Active owner. @param id Conversation with the waiting tool.
 */
async function pending(app: AgentHarness, id: ConversationId) {
	const watch = await app.engine.watchDoc(ApprovalsDoc, id, ctx)
	if (!watch) throw new Error("Approval document was not initialized")
	try {
		const existing = watch.value.items.find(item => item.status === "pending")
		if (existing) return existing.id
		return await new Promise<string>(resolve => {
			watch.start(async update => {
				if (update.kind !== "value") return
				const item = update.value.items.find(row => row.status === "pending")
				if (item) resolve(item.id)
			})
		})
	} finally { await watch.stop() }
}

it("publishes composed tools once and invalidates old registrations without disturbing unrelated sources", async () => {
	const stable = defineExtension({ name: "stable" })
	const actions: unknown[] = []
	const tool = defineTool({
		name: "read", description: "Read fixture", parameters: obj({ key: str() }),
		/** Record actual inputs. @param args Authorized arguments. */
		async execute(args) { actions.push(args); return {} },
	})
	const phases: AuthorizationPhase[] = []
	const guard = createToolPermissions({
		/** Verify authorization sees only the prepared call. @param call Host arguments. @param phase Authorization boundary. */
		authorize(call, phase) {
			phases.push(phase)
			expect(call.args).toEqual({ key: "value" })
			return { kind: "allow", revision: "source-1" }
		},
	})
	const registry = createExtensionRegistry([stable], sources => {
		const catalog = sources.flatMap(source => source.tools ?? [])
		return [createToolIntent(catalog), ...sources, guard.forTools(catalog)]
	})
	const fixture = createTestModels([
		answer(fauxToolCall("read", { key: "value", intent: "Read fixture" }), { stopReason: "toolUse" }), answer("finished"),
	])
	const app = await AgentHarness.open(memoryStorage, { ...fixture, registry })
	guard.bind(app.engine)
	const pin = registry.capture(stable)
	const seen: number[] = []
	const unsubscribe = registry.subscribe(() => seen.push(registry.snapshot().tools().length))
	try {
		const source = defineExtension({ name: "source", tools: [tool] })
		await app.install(source)
		const first = registry.capture(source)
		const chat = await app.root()
		await (await chat.send("try", "key")).wait(ctx)
		await chat.raw.waitForIdle(ctx)
		expect(actions).toEqual([{ key: "value" }])
		expect(phases).toEqual(["initial", "execution"])
		const bad = defineExtension({ name: "source", tools: [tool, tool] })
		await expect(app.install(bad)).rejects.toThrow()
		first.assertCurrent()
		const second = defineExtension({ name: "source" })
		await app.install(second)
		expect(first.signal.aborted).toBe(true)
		await expect(app.uninstall(source)).rejects.toThrow(/installed/)
		await app.install(source)
		expect(() => first.assertCurrent()).toThrow()
		const latest = registry.capture(source)
		await app.uninstall(source)
		expect(latest.signal.aborted).toBe(true)
		pin.assertCurrent()
		expect(seen).toEqual([1, 0, 1, 0])
	} finally {
		unsubscribe()
		await app.close()
	}
})

for (const change of ["never", "initial", "after-approval", "execution"] as const) {
	it("checks current permissions and redacts arguments when authority changes at " + change, async () => {
		let calls = 0
		const tools = [defineTool({
			name: "send", description: "Synthetic action", parameters: obj({ body: str() }),
			/** Count effects without using a network. */
			async execute() { calls++; return {} },
		})]
		const phases: AuthorizationPhase[] = []
		const guard = createToolPermissions({
			/** Change authority at a controlled phase. @param _call Native call. @param phase Authorization boundary. */
			authorize(_call, phase) {
				phases.push(phase)
				if (change === "initial") return { kind: "deny" }
				return { kind: "ask", summary: "Confirm action", ttlMs: 60_000, revision: change === phase ? "changed" : "first" }
			},
		})
		const fixture = createTestModels([answer(fauxToolCall("send", { body: "private content" }), { stopReason: "toolUse" }), answer("done")])
		const app = await AgentHarness.open(memoryStorage, {
			...fixture, extensions: [defineExtension({ name: "source", tools }), guard.forTools(tools)],
			/** Allocate the watchable document on creation. @param tx Native commit. @param record Native conversation. */
			async conversationCreated(tx, record) { await tx.doc(ApprovalsDoc, record.id) },
		})
		const api = guard.bind(app.engine)
		try {
			const chat = await app.root()
			const request = await chat.send("try", "run")
			if (change !== "initial") {
				const id = await pending(app, chat.id)
				expect(JSON.stringify(await api.list(chat.raw, ctx))).not.toContain("private content")
				await api.decide(chat.raw, id, "allow-once", ctx)
			}
			expect((await request.wait(ctx)).status).toBe("done")
			expect(calls).toBe(change === "never" ? 1 : 0)
			expect(phases).toEqual(change === "initial" ? ["initial"] : change === "after-approval" ? ["initial", "after-approval"] : ["initial", "after-approval", "execution"])
		} finally { await app.close() }
	})
}

it("rechecks a safe replay against the stored policy revision after a SQLite restart", async () => {
	const dir = await mkdtemp(join(tmpdir(), "meta-replay-"))
	const storage = nodeSqlite(join(dir, "session.sqlite"))
	let revision = "original"
	let attempts = 0
	let signal!: () => void
	const started = new Promise<void>(resolve => { signal = resolve })
	const phases: AuthorizationPhase[] = []
	const tools = [defineTool({
		name: "work", description: "Synthetic cancellable task", parameters: obj({}), replay: "safe",
		/** Hold the first invocation until close. @param _args Empty. @param _api Invocation. @param context Cancellation. */
		async execute(_args, _api, context) {
			if (++attempts === 1) {
				signal()
				await new Promise<void>(resolve => context.abortSignal?.addEventListener("abort", () => resolve(), { once: true }))
			}
			return {}
		},
	})]
	/** Reconstruct the whole policy instance so no memo can survive in a closure. */
	async function open() {
		const permissions = createToolPermissions({
			/** Return current authority. @param _call Invocation. @param phase Policy boundary. */
			authorize(_call, phase) {
				phases.push(phase)
				return { kind: "ask", summary: "Run work", ttlMs: 60_000, revision }
			},
		})
		const fixture = createTestModels(attempts ? [answer("recovered")] : [answer(fauxToolCall("work", {}), { stopReason: "toolUse" })])
		const app = await AgentHarness.open(storage, {
			...fixture, extensions: [defineExtension({ name: "source", tools }), permissions.forTools(tools)],
			/** Make pending decisions observable. @param tx Creation. @param record Native identity. */
			async conversationCreated(tx, record) { await tx.doc(ApprovalsDoc, record.id) },
		})
		return { app, service: permissions.bind(app.engine) }
	}
	const first = await open()
	try {
		const chat = await first.app.root()
		const ticket = await chat.send("start", "key")
		await first.service.decide(chat.raw, await pending(first.app, chat.id), "allow-once", ctx)
		await started
		await first.app.close()
		revision = "new-account"
		const next = await open()
		try {
			await next.app.resume()
			const original = await next.app.engine.submission(ticket.id, ctx)
			expect((await original!.wait(ctx)).status).toBe("done")
			expect(phases).toEqual(["initial", "after-approval", "execution", "execution"])
			expect(attempts).toBe(1)
			const history = await (await next.app.root()).raw.context(ctx)
			expect(history.messages.some(message => message.role === "toolResult" && message.isError)).toBe(true)
		} finally { await next.app.close() }
	} finally {
		await first.app.close()
		await rm(dir, { recursive: true, force: true })
	}
})
