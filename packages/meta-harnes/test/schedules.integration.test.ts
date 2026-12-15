import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { MemoryStorage, type Wake } from "@earendil-works/pi-durable"
import { expect, it } from "vitest"
import { AgentHarness } from "../src/harness.ts"
import { nodeSqlite } from "../src/node.ts"
import { createScheduler } from "../src/schedules.ts"
import { createTestModels, fauxAssistantMessage } from "../src/testing.ts"

it("a sleeping SQLite wake survives reopen and admits one idempotent input", async () => {
	const dir = await mkdtemp(join(tmpdir(), "harness-schedule-"))
	let now = 1000
	let notify: (wake: Wake) => void = () => undefined
	const scheduler = createScheduler({ now: () => now })
	const fixture = createTestModels([fauxAssistantMessage("awoken")])
	const options = { ...fixture, extensions: [scheduler.extension], now: () => now, onWake: (wake: Wake) => notify(wake) }
	let harness: AgentHarness | undefined
	try {
		harness = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), options)
		const chat = await harness.root()
		const schedules = scheduler.bind(harness.engine)
		const sleeping = new Promise<void>((resolve) => {
			notify = (wake) => {
				if (wake.at === 5000) resolve()
			}
		})
		const spec = { kind: "once", requestId: "wake-1", title: "Check in", text: "hello", at: 5000 } as const
		const taskId = await schedules.schedule(chat.raw, spec, ctx)
		await sleeping
		expect(await schedules.schedule(chat.raw, spec, ctx)).toBe(taskId)
		await expect(schedules.schedule(chat.raw, { ...spec, text: "different" }, ctx)).rejects.toThrow("conflict")
		await harness.close()
		now = 6000
		harness = await AgentHarness.open(nodeSqlite(join(dir, "test.sqlite")), options)
		await harness.resume()
		expect((await harness.engine.waitForTask(taskId, ctx)).state.outcome.status).toBe("completed")
		await harness.engine.waitForIdle(ctx)
		const reopened = await harness.root()
		const records = await scheduler.bind(harness.engine).list(reopened.raw, ctx)
		expect(records[0]?.status).toBe("due")
		const receipt = await harness.engine.submission(records[0]!.lastSubmission!, ctx)
		expect((await receipt!.wait(ctx)).status).toBe("done")
		harness.engine.resume()
		expect((await reopened.raw.entries({}, 100, undefined, ctx)).items.filter((entry) => entry.kind === "pi.user")).toHaveLength(1)
		expect(fixture.faux.state.callCount).toBe(1)
	} finally {
		await harness?.close()
		await rm(dir, { recursive: true, force: true })
	}
})

it("a registered read-only poll wakes with matched status; cancellation never executes a future check", async () => {
	let checks = 0
	const scheduler = createScheduler({
		checks: {
			ready: {
				version: "v1",
				async run() {
					checks++
					return true
				}
			}
		}
	})
	const fixture = createTestModels([fauxAssistantMessage("ready")])
	const harness = await AgentHarness.open(new MemoryStorage(), { ...fixture, extensions: [scheduler.extension], onWake: () => undefined })
	try {
		const chat = await harness.root()
		const schedules = scheduler.bind(harness.engine)
		const spec = { kind: "poll", requestId: "poll-1", title: "Readiness", text: "Check result", at: 0, check: "ready", version: "v1", args: {}, everyMs: 1000, maxChecks: 2, timeoutMs: 1000 } as const
		const id = await schedules.schedule(chat.raw, spec, ctx)
		await harness.engine.waitForTask(id, ctx)
		await harness.engine.waitForIdle(ctx)
		expect(checks).toBe(1)
		expect((await schedules.list(chat.raw, ctx))[0]?.status).toBe("matched")
		const future = await schedules.schedule(chat.raw, { ...spec, at: Date.now() + 60000, requestId: "cancelled" }, ctx)
		const other = await harness.createConversation()
		await expect(schedules.cancel(other.raw, future, ctx)).rejects.toThrow("Unknown schedule")
		await schedules.cancel(chat.raw, future, ctx)
		expect((await harness.engine.waitForTask(future, ctx)).state.outcome.status).toBe("aborted")
		expect(checks).toBe(1)
	} finally {
		await harness.close()
	}
})
