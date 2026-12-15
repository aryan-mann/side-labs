import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context"
import { describe, expect, it, vi } from "vitest"
import { canonicalJson, createScheduler, nextOccurrence, validateSchedule } from "../src/schedules.ts"

const once = { requestId: "a", title: "Reminder", text: "Hello", at: 1000, kind: "once" } as const
const poll = { ...once, kind: "poll", check: "ready", version: "v1", args: {}, everyMs: 1000, maxChecks: 2, timeoutMs: 100 } as const

// Phase-level fixture, not an alternative scheduler/storage implementation. Runtime unavailable
// in this worker: parent can run these against installed 1.5.2 dependencies.
function fixture(input: any = once, options: any = {}) {
	const scheduler = createScheduler(options)
	const def = scheduler.scheduleTask.definition
	const receipt: any = { taskId: 7 }
	let clock = 1000
	let state: any
	let timer: (() => void) | undefined
	const order: string[] = []
	const submit = vi.fn(async (_tx: unknown, _draft: unknown) => {
		order.push("submit")
		return 9
	})
	const tx = {
		doc: vi.fn(async () => {
			order.push("doc")
			return { items: [receipt] }
		}),
		submission: vi.fn(async () => ({ status: "done" }))
	}
	const controller = new AbortController()
	const waitForIdle = vi.fn(async () => {
		order.push("idle")
	})
	const runtime: any = {
		conversationId: 1,
		signal: controller.signal,
		now: () => clock,
		conversation: async () => ({ submit, waitForIdle }),
		report: vi.fn(),
		setTimer: (fn: () => void) => {
			timer = fn
			return () => {
				timer = undefined
			}
		},
		sleepUntil: vi.fn(async (at: number, checkpoint: any) => {
			state = { status: "sleeping", until: at, checkpoint }
		}),
		commit: vi.fn(async (fn: any) => {
			state = await fn(tx)
			order.push("checkpoint")
		})
	}
	return {
		receipt,
		runtime,
		tx,
		submit,
		order,
		controller,
		waitForIdle,
		state: () => state,
		clock: (n: number) => {
			clock = n
		},
		timeout: () => timer?.(),
		async phase(checkpoint: any) {
			const handler = (def.phases as any)[checkpoint.phase]
			await handler({ id: 7, input, state: { status: "running", checkpoint } }, runtime, BACKGROUND_CONTEXT)
		},
		async abort() {
			await def.abort({} as any, runtime, BACKGROUND_CONTEXT)
		}
	}
}

describe("schedules", () => {
	it("validates bounds and strict JSON before storage", () => {
		expect(validateSchedule(poll)).toEqual(poll)
		for (const patch of [{ everyMs: 999 }, { maxChecks: 1001 }, { timeoutMs: 60001 }, { args: undefined }]) {
			expect(() => validateSchedule({ ...poll, ...patch } as any)).toThrow()
		}
		expect(() => canonicalJson({ n: Infinity })).toThrow()
		expect(() => canonicalJson(new Date())).toThrow()
		expect(() => canonicalJson(Array(2))).toThrow()
		const cycle: any = {}
		cycle.self = cycle
		expect(() => canonicalJson(cycle)).toThrow()
	})
	it("compares JSON independent of key order and detaches caller mutations", () => {
		expect(canonicalJson({ b: 2, a: 1 })).toBe(canonicalJson({ a: 1, b: 2 }))
		const input = { ...poll, args: { x: 1 } }
		const copied = validateSchedule(input)
		input.args.x = 2
		expect((copied as any).args.x).toBe(1)
	})
	it("skips every missed interval and detects overflow", () => {
		expect(nextOccurrence(1000, 1000, 9500)).toBe(10000)
		expect(nextOccurrence(1000, 1000, 10000)).toBe(11000)
		expect(() => nextOccurrence(Number.MAX_SAFE_INTEGER, 1000, Number.MAX_SAFE_INTEGER)).toThrow()
	})
	it("uses durable sleep, then admits and checkpoints a receipt in one commit", async () => {
		const f = fixture()
		await f.phase({ phase: "wait", at: 1000, checks: 0 })
		expect(f.state().until).toBe(1000)
		await f.phase(f.state().checkpoint)
		await f.phase(f.state().checkpoint)
		expect(f.order.slice(-3)).toEqual(["submit", "doc", "checkpoint"])
		expect(f.submit.mock.calls[0]?.[1]).toMatchObject({ whenBusy: "followUp", requestId: "harness.schedule:7:1000" })
		expect(f.receipt.lastSubmission).toBe(9)
		expect(f.state().status).toBe("terminal")
	})
	it("does not enqueue an interval while its previous run is unsettled", async () => {
		const f = fixture({ ...once, kind: "interval", everyMs: 1000 })
		f.tx.submission.mockResolvedValue({ status: "queued" })
		const cp = { phase: "settle", at: 1000, submissionId: 9, deadline: 60000 }
		f.clock(9500)
		await f.phase(cp)
		expect(f.state()).toMatchObject({ status: "sleeping", until: 14500, checkpoint: cp })
		expect(f.submit).not.toHaveBeenCalled()
		expect(f.waitForIdle).not.toHaveBeenCalled()
		f.tx.submission.mockResolvedValue({ status: "done" })
		await f.phase(cp)
		expect(f.waitForIdle).not.toHaveBeenCalled()
		expect(f.state()).toMatchObject({ until: 10000, checkpoint: { phase: "fire", at: 10000 } })
	})
	it("bounds settlement waits instead of polling forever", async () => {
		const f = fixture({ ...once, kind: "interval", everyMs: 1000 })
		f.tx.submission.mockResolvedValue({ status: "queued" })
		f.clock(60001)
		await f.phase({ phase: "settle", at: 1000, submissionId: 9, deadline: 60000 })
		expect(f.state().outcome.status).toBe("failed")
		expect(f.state().outcome.error.message).toContain("timed out")
		expect(f.submit).not.toHaveBeenCalled()
	})
	it("stops an interval visibly after an unanswered run", async () => {
		const f = fixture({ ...once, kind: "interval", everyMs: 1000 })
		f.tx.submission.mockResolvedValue({ status: "unanswered" })
		await f.phase({ phase: "settle", at: 1000, submissionId: 9 })
		expect(f.state().outcome.status).toBe("failed")
	})
	it("exhausts bounded polls and wakes once with honest status", async () => {
		const run = vi.fn(async () => false)
		const f = fixture(poll, { checks: { ready: { version: "v1", run } } })
		await f.phase({ phase: "fire", at: 1000, checks: 0 })
		expect(f.state().status).toBe("sleeping")
		f.clock(2000)
		await f.phase(f.state().checkpoint)
		expect(f.state().checkpoint.status).toBe("exhausted")
		await f.phase(f.state().checkpoint)
		expect(f.submit).toHaveBeenCalledTimes(1)
		expect(run).toHaveBeenCalledTimes(2)
	})
	it.each(["missing", "throw", "timeout", "match"])("terminal check path: %s", async (mode) => {
		let f: ReturnType<typeof fixture>
		const run = vi.fn(async (_args: unknown, ctx: { abortSignal?: AbortSignal }, signal: AbortSignal) => {
			expect(ctx.abortSignal).toBeDefined()
			if (mode === "throw") throw new Error("failure")
			if (mode === "timeout") {
				f.timeout()
				expect(signal.aborted).toBe(true)
			}
			return true
		})
		f = fixture(poll, { checks: { ready: { version: mode === "missing" ? "v2" : "v1", run } } })
		await f.phase({ phase: "fire", at: 1000, checks: 0 })
		expect(f.state().checkpoint.status).toBe(({ missing: "check_unavailable", throw: "check_failed", timeout: "timeout", match: "matched" } as any)[mode])
		await f.phase(f.state().checkpoint)
		expect(f.submit).toHaveBeenCalledTimes(1)
	})
	it("creation reuses keys, rejects conflicts, and creates background conversation-owned tasks", async () => {
		const items: any[] = []
		const createTask = vi.fn(async () => 7)
		const tx = { doc: async () => ({ items }), createTask }
		const chat: any = { id: 1, commit: async (fn: any) => fn(tx) }
		const harness: any = { resume: vi.fn() }
		const api = createScheduler().bind(harness)
		expect(await api.schedule(chat, once, BACKGROUND_CONTEXT)).toBe(7)
		expect(await api.schedule(chat, once, BACKGROUND_CONTEXT)).toBe(7)
		await expect(api.schedule(chat, { ...once, text: "Changed" }, BACKGROUND_CONTEXT)).rejects.toThrow("conflict")
		expect(createTask).toHaveBeenCalledTimes(1)
		expect(createTask).toHaveBeenCalledWith(expect.anything(), once, { ownership: { kind: "conversation" }, background: true })
	})
	it("awaits the recovery guard before schedule/cancel mutations and propagates guard failures", async () => {
		const events: string[] = []
		const beforeWork = vi.fn(async () => {
			events.push("armed")
		})
		const tx: any = { doc: async () => ({ items: [] }), createTask: async () => 7, task: async () => ({ kind: "harness.schedule", conversationId: 1 }) }
		const commit = async (fn: any) => {
			events.push("commit")
			return fn(tx)
		}
		const harness: any = {
			commit,
			resume: () => undefined,
			abortTask: async () => {
				events.push("abort")
			}
		}
		const api = createScheduler().bind(harness, beforeWork)
		const id = await api.schedule({ id: 1, commit } as any, once, BACKGROUND_CONTEXT)
		await api.cancel({ id: 1 } as any, id, BACKGROUND_CONTEXT)
		expect(events).toEqual(["armed", "commit", "armed", "commit", "abort"])
		beforeWork.mockRejectedValue(new Error("alarm failed"))
		await expect(api.schedule({ id: 1, commit } as any, once, BACKGROUND_CONTEXT)).rejects.toThrow("alarm failed")
		await expect(api.cancel({ id: 1 } as any, id, BACKGROUND_CONTEXT)).rejects.toThrow("alarm failed")
		expect(events).toHaveLength(5)
	})
	it("abort only terminates the schedule; it never aborts the delivered submission", async () => {
		const f = fixture()
		await f.abort()
		expect(f.state()).toEqual({ status: "terminal", outcome: { status: "aborted" } })
		expect(f.submit).not.toHaveBeenCalled()
	})
})
