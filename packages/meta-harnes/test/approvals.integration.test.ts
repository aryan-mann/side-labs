import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { type Conversation, defineExtension, MemoryStorage, type Wake } from "@earendil-works/pi-durable"
import { obj, str } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import { type Approval, ApprovalsDoc, createApprovals } from "../src/approvals.ts"
import { AgentHarness } from "../src/harness.ts"
import { defineHostTool } from "../src/host-tools.ts"
import { nodeSqlite } from "../src/node.ts"
import { fauxAssistantMessage as answer, createTestModels, fauxToolCall } from "../src/testing.ts"

/** Commit-driven observation, not timing sleeps/polling. Vitest's timeout bounds a failed test. */
async function pending(harness: AgentHarness, chat: Conversation): Promise<Approval> {
	let found!: (approval: Approval) => void
	let failed!: (error: Error) => void
	const waiting = new Promise<Approval>((resolve, reject) => {
		found = resolve
		failed = reject
	})
	const inspect = (items: readonly Approval[]) => {
		const item = items.find((item) => item.status === "pending")
		if (item) found(item)
	}
	// Conversation views contain built-in documents only; custom receipts need an explicit subscription.
	const observation = harness.engine.observeCommits({
		advance(publication) {
			for (const change of publication.changes)
				if (change.type === "document" && change.kind === "change" && change.conversationId === chat.id && change.record.kind === ApprovalsDoc.definition.kind)
					inspect(change.value.items as Approval[])
		},
		end() {
			failed(new Error("Harness closed before approval"))
		},
	})
	try {
		inspect((await harness.engine.snapshot(ApprovalsDoc, chat.id, ctx))?.items ?? [])
		return await waiting
	} finally {
		observation.detach()
	}
}
function fixture(replay: "safe" | "unsafe" = "safe") {
	let effects = 0
	let now = 1000
	let prearms = 0
	let onWake: (wake: Wake) => void = () => undefined
	let revision = "original"
	const approvals = createApprovals({ now: () => now, policy: ({ name }) => (name === "effect" ? { summary: "Perform protected operation", ttlMs: 5000, revision } : undefined) })
	const tool = defineHostTool(
		{
			name: "effect",
			description: "Protected test effect",
			parameters: obj({ secret: str() }),
			replay,
			execute: async () => {
				effects++
				return { output: [{ type: "text", text: "effect finished" }] }
			},
		},
		() => ({ allow: true }),
	)
	const models = createTestModels([answer(fauxToolCall("effect", { secret: "do-not-copy-to-approval" }), { stopReason: "toolUse" }), answer("done")])
	return {
		approvals,
		options: { ...models, extensions: [defineExtension({ name: "test.effects", tools: [tool] }), approvals.extension], now: () => now, onWake: (wake: Wake) => onWake(wake) },
		bind(h: AgentHarness) {
			return approvals.bind(h.engine, async () => {
				prearms++
			})
		},
		revise() {
			revision = "changed"
		},
		get effects() {
			return effects
		},
		get prearms() {
			return prearms
		},
		advance() {
			now = 6000
		},
		onWake(callback: (wake: Wake) => void) {
			onWake = callback
		},
	}
}

it("never redeems a policy revision that changed while waiting", async () => {
	const f = fixture()
	const h = await AgentHarness.open(new MemoryStorage(), f.options)
	try {
		const api = f.bind(h),
			chat = await h.root()
		const ticket = await chat.send("perform operation", "changed")
		const item = await pending(h, chat.raw)
		f.revise()
		await api.decide(chat.raw, item.id, "allow-once", ctx)
		await ticket.wait(ctx)
		expect(f.effects).toBe(0)
	} finally {
		await h.close()
	}
})
for (const decision of ["allow-once", "deny"] as const)
	it(`${decision} is durable, scoped, idempotent and conflicting decisions reject`, async () => {
		const f = fixture()
		const h = await AgentHarness.open(new MemoryStorage(), f.options)
		try {
			const api = f.bind(h),
				chat = await h.root(),
				other = await h.createConversation()
			const input = await chat.send("perform operation", "request")
			const item = await pending(h, chat.raw)
			expect(f.effects).toBe(0)
			expect(JSON.stringify(await api.list(chat.raw, ctx))).not.toContain("do-not-copy")
			expect(item.conversationId).toBe(chat.id)
			await expect(api.decide(other.raw, item.id, decision, ctx)).rejects.toThrow("Unknown approval")
			expect(f.effects).toBe(0)
			await api.decide(chat.raw, item.id, decision, ctx)
			await api.decide(chat.raw, item.id, decision, ctx)
			await expect(api.decide(chat.raw, item.id, decision === "deny" ? "allow-once" : "deny", ctx)).rejects.toThrow("conflict")
			await input.wait(ctx)
			await h.engine.waitForIdle(ctx)
			expect(f.effects).toBe(decision === "allow-once" ? 1 : 0)
			expect((await api.list(chat.raw, ctx))[0]?.status).toBe(decision)
			expect(f.prearms).toBeGreaterThan(0)
		} finally {
			await h.close()
		}
	})

it("native deadline wake expires approval without tool effects", async () => {
	const f = fixture()
	let asleep!: () => void
	const sleeping = new Promise<void>((resolve) => {
		asleep = resolve
	})
	f.onWake((wake) => {
		if (wake.at === 6000) asleep()
	})
	const h = await AgentHarness.open(new MemoryStorage(), f.options)
	try {
		const api = f.bind(h),
			chat = await h.root()
		const input = await chat.send("expire", "request")
		const item = await pending(h, chat.raw)
		await sleeping
		f.advance()
		await h.resume()
		await input.wait(ctx)
		expect(f.effects).toBe(0)
		expect((await api.list(chat.raw, ctx))[0]?.status).toBe("expired")
		await expect(api.decide(chat.raw, item.id, "allow-once", ctx)).rejects.toThrow("conflict")
	} finally {
		await h.close()
	}
})

it("Stop cancels the owned approval and refuses later permission", async () => {
	const f = fixture()
	const h = await AgentHarness.open(new MemoryStorage(), f.options)
	try {
		const api = f.bind(h),
			chat = await h.root()
		await chat.send("stop", "request")
		const item = await pending(h, chat.raw)
		await chat.stop()
		expect((await api.list(chat.raw, ctx))[0]?.status).toBe("cancelled")
		await expect(api.decide(chat.raw, item.id, "allow-once", ctx)).rejects.toThrow("conflict")
		expect(f.effects).toBe(0)
	} finally {
		await h.close()
	}
})

for (const replay of ["safe", "unsafe"] as const)
	it(`${replay} remains BEFORE intent across SQLite reopen while pending`, async () => {
		const dir = await mkdtemp(join(tmpdir(), "harness-approvals-"))
		const f = fixture(replay)
		let h: AgentHarness | undefined
		try {
			h = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), f.options)
			let api = f.bind(h)
			let chat = await h.root()
			await chat.send("restart pending", "request")
			const item = await pending(h, chat.raw)
			const task = await h.engine.getTask(item.toolTaskId, ctx)
			expect(task?.state.status).toBe("running")
			if (task?.state.status === "running") expect(task.state.checkpoint).toEqual({ phase: "call" })
			expect(f.effects).toBe(0)
			await h.close()
			h = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), f.options)
			api = f.bind(h)
			chat = await h.root()
			await h.resume()
			const restored = await pending(h, chat.raw)
			expect(restored).toEqual(item)
			expect(f.effects).toBe(0)
			await api.decide(chat.raw, item.id, "allow-once", ctx)
			await h.engine.waitForIdle(ctx)
			expect(f.effects).toBe(1)
			expect(await api.list(chat.raw, ctx)).toHaveLength(1)
		} finally {
			await h?.close()
			await rm(dir, { recursive: true, force: true })
		}
	})
