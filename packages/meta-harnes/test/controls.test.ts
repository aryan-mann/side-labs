import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { obj } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import { AgentHarness, BACKGROUND_CONTEXT as ctx, defineDoc, defineExtension, defineTool, memoryStorage, type StorageProvider } from "../src/index.ts"
import { nodeSqlite } from "../src/node.ts"
import { createTestModels, fauxAssistantMessage as answer, fauxToolCall } from "../src/testing.ts"

/** Wait at a real cancellable tool boundary. @param storage Isolated session storage. */
async function running(storage: StorageProvider = memoryStorage) {
	let release!: () => void
	const ready = new Promise<void>(resolve => { release = resolve })
	const hold = defineTool({
		name: "hold", description: "Wait for cancellation", replay: "safe", parameters: obj({}),
		/** Notify the fixture and wait until the owner is stopped. @param _args Empty arguments. @param _api Tool task. @param context Cancellation. */
		async execute(_args, _api, context) {
			release()
			await new Promise<void>(resolve => {
				context.abortSignal?.throwIfAborted()
				context.abortSignal?.addEventListener("abort", () => resolve(), { once: true })
			})
			return {}
		},
	})
	const block = answer(fauxToolCall("hold", {}), { stopReason: "toolUse" })
	const fixture = createTestModels([block, answer("selected"), answer("remaining")])
	const app = await AgentHarness.open(storage, { ...fixture, extensions: [defineExtension({ name: "fixture", tools: [hold] })] })
	const chat = await app.root()
	const active = await chat.send("active", "a")
	await ready
	return { app, chat, active, block, fixture }
}

it("holds edited drafts across restart and resumes only once", async () => {
	const dir = await mkdtemp(join(tmpdir(), "meta-queue-"))
	const storage = nodeSqlite(join(dir, "store.sqlite"))
	const { app, chat, active } = await running(storage)
	try {
		const draft = await chat.enqueue("draft", "b")
		const { items, runId } = await chat.queue.snapshot()
		await chat.queue.edit(items[0]!, "edited")
		await expect(chat.queue.edit(items[0]!, "stale")).rejects.toThrow(/changed/)
		await chat.stop({ queue: "hold", runId })
		expect((await active.wait(ctx)).status).toBe("unanswered")
		expect((await draft.status(ctx)).status).toBe("queued")
		await app.close()
		const fresh = createTestModels([answer("resumed")])
		const next = await AgentHarness.open(storage, fresh)
		try {
			const reopened = await next.root()
			await next.resume()
			expect((await reopened.queue.snapshot()).items[0]?.content).toBe("edited")
			const ticket = await reopened.queue.resume("resume")
			expect((await ticket.wait(ctx)).status).toBe("done")
			expect((await reopened.queue.resume("resume")).id).toBe(ticket.id)
			await expect(reopened.queue.resume("empty")).rejects.toThrow(/No queued/)
			expect(fresh.faux.state.callCount).toBe(1)
		} finally {
			await next.close()
		}
	} finally {
		await app.close()
		await rm(dir, { recursive: true, force: true })
	}
})

it("force-sends chosen drafts in displayed order with images and retains the remaining input", async () => {
	const { app, chat, active } = await running()
	try {
		const image = { type: "image" as const, data: "YWJj", mimeType: "image/png" }
		const b = await chat.enqueue([{ type: "text", text: "first" }, image], "b")
		const c = await chat.enqueue("second", "c")
		const d = await chat.enqueue("later", "d")
		const { items, runId } = await chat.queue.snapshot()
		await chat.queue.reorder(items, [c.id, b.id, d.id])
		await chat.queue.edit(items[0]!, "edited")
		await expect(chat.queue.send(runId, items.slice(0, 2), "bad")).rejects.toThrow(/changed/)
		expect((await chat.queue.snapshot()).runId).toBe(runId)
		const chosen = (await chat.queue.snapshot()).items.slice(0, 2)
		const [one, two] = await Promise.all([chat.queue.send(runId, chosen, "force"), chat.queue.send(runId, chosen, "force")])
		expect(one.id).toBe(two.id)
		expect((await one.wait(ctx)).status).toBe("done")
		expect((await active.wait(ctx)).status).toBe("unanswered")
		expect((await c.wait(ctx)).status).toBe("done")
		expect(await b.wait(ctx)).toMatchObject({ status: "unanswered", reason: "combined" })
		expect((await d.wait(ctx)).status).toBe("done")
		const messages = (await chat.raw.context(ctx)).messages.filter(m => m.role === "user")
		expect(messages.map(m => m.content)).toEqual(["active", [{ type: "text", text: "second" }, { type: "text", text: "edited" }, image], "later"])
		await expect(chat.queue.send(runId, chosen.slice(1), "force")).rejects.toThrow(/different payload/)
	} finally { await app.close() }
})

it("a late stop and a repeated interrupt cannot kill a newer run", async () => {
	const { app, chat, fixture, block } = await running()
	try {
		const original = (await chat.queue.snapshot()).runId!
		fixture.faux.setResponses([block])
		const ticket = await chat.queue.interrupt(original, "instead", "replace")
		const pending = await chat.enqueue("queued", "pending")
		const next = (await chat.queue.snapshot()).runId!
		expect(next).not.toBe(original)
		await expect(chat.stop({ queue: "discard", runId: original })).rejects.toThrow(/changed/)
		expect((await chat.queue.interrupt(original, "instead", "replace")).id).toBe(ticket.id)
		expect((await chat.queue.snapshot()).runId).toBe(next)
		expect((await pending.status(ctx)).status).toBe("queued")
		await chat.stop({ queue: "discard", runId: next })
		expect((await pending.wait(ctx)).status).toBe("unanswered")
	} finally { await app.close() }
})

it("protects host entries even when a client knows their IDs", async () => {
	const { app, chat } = await running()
	try {
		const entry = { kind: "host.control" }
		const ticket = await chat.submit({ type: "input", content: "internal", entry, requestId: "protected" })
		const { items, runId } = await chat.queue.snapshot()
		expect(items).toEqual([])
		await expect(chat.queue.edit({ id: ticket.id, mode: "followUp", entry, content: "internal" }, "edit")).rejects.toThrow(/changed/)
		await expect(chat.queue.interrupt(runId!, "replace", "forced")).rejects.toThrow(/Protected/)
		await chat.stop({ queue: "discard", runId })
		expect((await ticket.status(ctx)).status).toBe("queued")
	} finally { await app.close() }
})

it("commits initialization and admission receipts with native state and rolls back a failed hook", async () => {
	const Info = defineDoc<{ ready: boolean; linked: boolean; submitted: number[] }>({
		kind: "fixture.info", version: 1, scope: "conversation", history: "latest", fork: "initial",
		initial: () => ({ ready: false, linked: false, submitted: [] }), checkpointWhen: () => true,
	})
	let fail = true
	const fixture = createTestModels([answer("ok")])
	const app = await AgentHarness.open(memoryStorage, {
		...fixture,
		/** Attach host state to all chats. @param tx Creation. @param record Native identity. */
		async conversationCreated(tx, record) { (await tx.doc(Info, record.id)).ready = true },
		/** Require the host link. @param tx Current commit. @param request Detached input. */
		async beforeAdmission(tx, request) {
			if (!(await tx.doc(Info, request.conversationId)).linked) throw new Error("missing link")
		},
		/** Roll back after placement on failure. @param tx Commit. @param request Receipt. */
		async onAdmitted(tx, request) {
			;(await tx.doc(Info, request.conversationId)).submitted.push(request.submissionId)
			if (fail) throw new Error("write failed")
		},
	})
	try {
		await expect((await app.root()).send("test", "key")).rejects.toThrow(/missing link/)
		const chat = await app.createConversation({
			/** Link the new chat. @param tx Creation commit. @param id New chat ID. */
			async init(tx, id) { (await tx.doc(Info, id)).linked = true },
		})
		await expect(chat.send("test", "key")).rejects.toThrow(/write failed/)
		expect((await app.engine.snapshot(Info, chat.id, ctx))?.submitted).toEqual([])
		fail = false
		const first = await chat.raw.commit(tx => chat.submitIn(tx, { type: "input", whenBusy: "reject", requestId: "key", content: "test" }), ctx)
		const retry = await chat.send("test", "key")
		expect(retry.id).toBe(first)
		expect((await retry.wait(ctx)).status).toBe("done")
		expect(await app.engine.snapshot(Info, chat.id, ctx)).toMatchObject({ ready: true, linked: true, submitted: [first] })
		expect(fixture.faux.state.callCount).toBe(1)
	} finally { await app.close() }
})
