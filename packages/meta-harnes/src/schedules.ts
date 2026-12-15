import { type Context, withAbortSignal } from "@earendil-works/chord/context"
import type { JsonValue } from "@earendil-works/chord/json"
import { canonicalJson } from "./json.js"

export { canonicalJson } from "./json.js"

import { type Conversation, defineDoc, defineExtension, defineTask, type Harness, LiveDoc, type SubmissionId, type TaskId, type Tx } from "@earendil-works/pi-durable"

import { receiptArchive } from "./queue.js"
const Retired = receiptArchive<Receipt>("harness.past-schedule")
export type ScheduleSpec = {
	/** Stable, conversation-scoped creation key; cannot be reused with another payload. */
	requestId: string
	title: string
	text: string
	parent?: string
	/** First deadline, Unix milliseconds (same clock as HarnessOptions.now). */
	at: number
} & (
	| { kind: "once" }
	| { kind: "interval"; everyMs: number }
	| {
			kind: "poll"
			check: string
			version: string
			args: JsonValue
			everyMs: number
			maxChecks: number
			timeoutMs: number
	  }
)
export type HostCheck = {
	version: string
	/** Trusted, read-only, replay-safe host code, NOT a model tool or sandbox.
	 * Observe signal for timeout AND context for harness cancellation. Never detach work.
	 * Return true only when the condition is actually satisfied; throws stop the poll.
	 */
	run(args: JsonValue, context: Context, signal: AbortSignal): Promise<boolean>
}
export type ScheduleDelivery = { id: TaskId<null>; spec: ScheduleSpec; status: Status; checks: number; at: number }
type Status = "due" | "matched" | "exhausted" | "timeout" | "check_failed" | "check_unavailable"
type State =
	| { phase: "wait"; at: number; checks: number }
	| { phase: "fire"; at: number; checks: number }
	| { phase: "deliver"; at: number; checks: number; status: Status; attempt?: number }
	| { phase: "settle"; at: number; submissionId: SubmissionId; deadline: number }
type Receipt = { requestId: string; payload: string; taskId: TaskId<null>; lastSubmission?: SubmissionId; status?: Status }

/** Creation keys and latest delivery receipt only; task lifecycle remains Pi's task record. */
export const SchedulesDoc = defineDoc<{ items: Receipt[] }>({
	kind: "harness.schedules",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
})

/** Validate and detach a caller's spec before any commit. @param spec Requested schedule. */
export function validateSchedule(spec: ScheduleSpec): ScheduleSpec {
	const copy = JSON.parse(canonicalJson(spec)) as ScheduleSpec
	const integer = (n: number, min: number, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max
	if (!copy || typeof copy !== "object" || !["once", "interval", "poll"].includes(copy.kind)) throw new TypeError("Invalid schedule kind")
	for (const key of ["requestId", "title", "text"] as const) if (typeof copy[key] !== "string" || !copy[key].trim()) throw new TypeError(`Invalid ${key}`)
	if (copy.parent !== undefined && (typeof copy.parent !== "string" || copy.parent.length > 200)) throw new Error("Invalid source")
	if (copy.requestId.length > 200 || copy.title.length > 120 || copy.text.length > 16000 || canonicalJson(copy).length > 32768) throw new RangeError("Schedule payload too large")
	if (!integer(copy.at, 0)) throw new RangeError("Invalid at")
	if (copy.kind !== "once" && !integer(copy.everyMs, 1000)) throw new RangeError("everyMs must be >=1000")
	if (copy.kind === "poll") {
		if (typeof copy.check !== "string" || !copy.check || typeof copy.version !== "string" || !copy.version) throw new TypeError("Invalid check/version")
		canonicalJson(copy.args)
		if (!integer(copy.maxChecks, 1, 1000) || !integer(copy.timeoutMs, 1, 60000)) throw new RangeError("Invalid poll bounds")
	}
	return copy
}

/** First interval strictly after now, with no catch-up burst.
 * @param previous Last scheduled deadline. @param everyMs Fixed interval. @param now Current clock.
 */
export function nextOccurrence(previous: number, everyMs: number, now: number): number {
	if (!Number.isSafeInteger(everyMs) || everyMs < 1000 || !Number.isSafeInteger(now)) throw new RangeError("Invalid interval/clock")
	const next = previous + Math.max(1, Math.floor((now - previous) / everyMs) + 1) * everyMs
	if (!Number.isSafeInteger(next)) throw new RangeError("Deadline overflow")
	return next
}

/** Construct BEFORE Harness.open, install extension, then bind the opened harness.
 * @param options Trusted versioned checks and optional clock (must agree with HarnessOptions.now).
 */
export function createScheduler(
	options: {
		checks?: Record<string, HostCheck>
		/** For one-shot and poll deliveries to a host outbox. Must deduplicate by requestId. Return a future instant to defer. */
		deliver?: (delivery: ScheduleDelivery, signal: AbortSignal) => Promise<number | void>
		started?: (spec: ScheduleSpec, id: TaskId<null>) => Promise<void>
		cancelled?: (spec: ScheduleSpec) => Promise<void>
		maxActive?: number
		progress?: (spec: ScheduleSpec, at: number, checks: number) => Promise<void>
		now?: () => number
		settlementTimeoutMs?: number
	} = {},
) {
	if (options.maxActive !== undefined && (!Number.isInteger(options.maxActive) || options.maxActive < 1 || options.maxActive > 1000))
		throw new Error("Invalid active schedule limit")
	const settlementTimeoutMs = options.settlementTimeoutMs ?? 3_600_000
	if (!Number.isSafeInteger(settlementTimeoutMs) || settlementTimeoutMs < 1000 || settlementTimeoutMs > 86_400_000) throw new Error("Invalid settlement timeout")
	const checks = new Map(Object.entries(options.checks ?? {}).map(([k, v]) => [k, { ...v }]))
	const task = defineTask<ScheduleSpec, State, null>({
		name: "harness.schedule",
		version: 1,
		initial: (input) => ({ phase: "wait", at: input.at, checks: 0 }),
		phases: {
			wait: async (t, r, ctx) => {
				await options.started?.(t.input, t.id)
				return r.sleepUntil(t.state.checkpoint.at, { ...t.state.checkpoint, phase: "fire" }, ctx)
			},
			fire: async (t, r, ctx) => {
				const s = t.input,
					cp = t.state.checkpoint
				let status: Status = "due"
				if (s.kind === "poll") {
					const check = checks.get(s.check)
					if (!check || check.version !== s.version) status = "check_unavailable"
					else {
						const controller = new AbortController()
						const abort = () => controller.abort(r.signal.reason)
						const abortContext = () => controller.abort(ctx.abortSignal?.reason)
						r.signal.addEventListener("abort", abort, { once: true })
						ctx.abortSignal?.addEventListener("abort", abortContext, { once: true })
						if (r.signal.aborted) abort()
						if (ctx.abortSignal?.aborted) abortContext()
						let timedOut = false
						const stop = r.setTimer(() => {
							timedOut = true
							controller.abort(new Error("Check timeout"))
						}, s.timeoutMs)
						try {
							const matched = await check.run(s.args, withAbortSignal(controller.signal, ctx), controller.signal)
							r.signal.throwIfAborted()
							ctx.abortSignal?.throwIfAborted()
							if (typeof matched !== "boolean") throw new TypeError("Check must return boolean")
							status = timedOut ? "timeout" : matched ? "matched" : "exhausted"
							if (!timedOut && !matched && cp.checks + 1 < s.maxChecks) {
								const at = nextOccurrence(cp.at, s.everyMs, options.now?.() ?? r.now())
								await options.progress?.(s, at, cp.checks + 1)
								await r.sleepUntil(at, { phase: "fire", at, checks: cp.checks + 1 }, ctx)
								return
							}
						} catch (error) {
							if (r.signal.aborted) throw error
							status = timedOut ? "timeout" : "check_failed"
							if (!timedOut) r.report(error)
						} finally {
							stop()
							r.signal.removeEventListener("abort", abort)
							ctx.abortSignal?.removeEventListener("abort", abortContext)
						}
					}
				}
				await r.commit(() => ({ status: "running", checkpoint: { ...cp, phase: "deliver", checks: cp.checks + 1, status } }), ctx)
			},
			deliver: async (t, r, ctx) => {
				if (options.deliver && t.input.kind !== "interval") {
					const cp = t.state.checkpoint
					let next: number | void
					try {
						next = await options.deliver({ spec: t.input, id: t.id, checks: cp.checks, at: cp.at, status: cp.status }, r.signal)
					} catch (error) {
						if (r.signal.aborted || ctx.abortSignal?.aborted) throw error
						const attempt = (cp.attempt ?? 0) + 1
						if (attempt >= 6) {
							await options.cancelled?.(t.input)
							return r.commit(() => ({ status: "terminal", outcome: { status: "failed", error: { message: "Check-in delivery could not be confirmed" } } }), ctx)
						}
						return r.sleepUntil(r.now() + Math.min(60000, 1000 * 2 ** (attempt - 1)), { ...cp, attempt }, ctx)
					}
					if (next !== undefined) {
						if (!Number.isSafeInteger(next) || next <= r.now()) throw new Error("Invalid retry deadline")
						return r.sleepUntil(next, cp, ctx)
					}
					return r.commit(async (tx) => {
						const item = (await tx.doc(SchedulesDoc, r.conversationId)).items.find((i) => i.taskId === t.id)
						if (!item) throw new Error("Schedule receipt missing")
						item.status = cp.status
						return { status: "terminal", outcome: { status: "completed", result: null } }
					}, ctx)
				}
				const chat = await r.conversation(r.conversationId, ctx)
				if (!chat) throw new Error("Schedule conversation missing")
				const cp = t.state.checkpoint
				await r.commit(async (tx) => {
					// Admission MUST precede every table write, including the task checkpoint.
					const id = await chat.submit(tx, {
						type: "input",
						whenBusy: "followUp",
						requestId: `harness.schedule:${t.id}:${cp.at}`,
						content: `[Scheduled: ${t.input.title}]\nStatus: ${cp.status}${t.input.kind === "poll" ? ` (checks: ${cp.checks}; only matched means condition satisfied)` : ""}\n${t.input.text}`,
					})
					const receipt = (await tx.doc(SchedulesDoc, r.conversationId)).items.find((i) => i.taskId === t.id)
					if (!receipt) throw new Error("Schedule receipt missing")
					receipt.lastSubmission = id
					receipt.status = cp.status
					return t.input.kind === "interval"
						? { status: "running", checkpoint: { phase: "settle", at: cp.at, submissionId: id, deadline: r.now() + settlementTimeoutMs } }
						: { status: "terminal", outcome: { status: "completed", result: null } }
				}, ctx)
			},
			settle: async (t, r, ctx) => {
				// Bound settlement AND after-run waiting; no invocation or alarm loop lives forever.
				await r.commit(async (tx) => {
					const cp = t.state.checkpoint
					const prior = await tx.submission(cp.submissionId)
					if (!prior) throw new Error("Schedule submission missing")
					const live = await tx.doc(LiveDoc, r.conversationId)
					const now = options.now?.() ?? r.now()
					if (prior.status === "unanswered") return { status: "terminal", outcome: { status: "failed", error: { message: "Scheduled run unanswered; interval stopped" } } }
					if (prior.status !== "done" || live.run !== undefined) {
						if (now >= cp.deadline)
							return {
								status: "terminal",
								outcome: { status: "failed", error: { message: "Scheduled run settlement timed out; interval stopped without cancelling delivered work" } },
							}
						return { status: "sleeping", until: Math.min(now + 5000, cp.deadline), checkpoint: cp }
					}
					if (t.input.kind !== "interval") throw new Error("Invalid interval checkpoint")
					const at = nextOccurrence(cp.at, t.input.everyMs, now)
					return { status: "sleeping", until: at, checkpoint: { phase: "fire", at, checks: 0 } }
				}, ctx)
			},
		},
		abort: async (t, r, ctx) => {
			if (options.cancelled) await options.cancelled(t.input)
			return r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx)
		},
	})
	return {
		extension: defineExtension({ name: "harness.schedules", tasks: [task] }),
		/** Pi 1.5.2's executable task token (called Task, not TaskToken in that release). */
		scheduleTask: task,
		/** Bind host operations.
		 * @param harness Upstream engine using this installed extension (AgentHarness.engine).
		 * @param beforeWork Host recovery-alarm guard (e.g. () => agentHarness.beforeWork()).
		 * Awaited before every schedule/cancel mutation, including retries; rejection prevents the mutation.
		 */
		bind(harness: Harness, beforeWork: () => Promise<void> = async () => undefined) {
			return {
				/** Idempotently create; returns the original task even after completion/cancellation.
				 * @param conversation Owning conversation. @param spec Schedule payload. @param context Cancellation context.
				 */
				async schedule(conversation: Conversation, spec: ScheduleSpec, context: Context): Promise<TaskId<null>> {
					const input = validateSchedule(spec),
						payload = canonicalJson(input)
					await beforeWork()
					const id = await conversation.commit(async (tx) => {
						const doc = await tx.doc(SchedulesDoc, conversation.id)
						const found = doc.items.find((i) => i.requestId === input.requestId) ?? (await tx.doc(Retired, conversation.id, input.requestId, null)).receipt
						if (found) {
							if (found.payload !== payload) throw new Error("Schedule requestId payload conflict")
							return found.taskId
						}
						if (doc.items.length >= Math.min(128, options.maxActive ?? 1000)) {
							for (const old of [...doc.items]) {
								if ((await tx.task(old.taskId))?.state.status !== "terminal") continue
								;(await tx.doc(Retired, conversation.id, old.requestId, null)).receipt = { ...old }
								doc.items.splice(
									doc.items.findIndex((x) => x.taskId === old.taskId),
									1,
								)
							}
						}
						if (doc.items.length >= (options.maxActive ?? 1000)) throw new Error("Active schedule limit reached")
						const taskId = await tx.createTask(task, input, { ownership: { kind: "conversation" }, background: true })
						doc.items.push({ requestId: input.requestId, payload, taskId })
						return taskId
					}, context)
					harness.resume()
					return id
				},
				/** Stop future deliveries, NOT an already admitted run (even queued).
				 * Task IDs and conversation ownership are immutable, so the checked record cannot move before abort admission.
				 * @param conversation Authorized owner. @param id Schedule task ID. @param context Cancellation of this operation, not delivered work.
				 */
				async cancel(conversation: Conversation, id: TaskId<null>, context: Context) {
					await beforeWork()
					const valid = await harness.commit(async (tx) => {
						const record = await tx.task(id)
						return record?.kind === task.definition.name && record.conversationId === conversation.id
					}, context)
					if (!valid) throw new Error("Unknown schedule task")
					await harness.abortTask(id, context)
				},
				/** Read receipts plus authoritative task state, including fault/abort status.
				 * @param conversation Owner to list. @param context Read cancellation.
				 */
				async list(conversation: Conversation, context: Context): Promise<Array<Receipt & { task: Awaited<ReturnType<Tx["task"]>> }>> {
					const doc = await harness.snapshot(SchedulesDoc, conversation.id, context)
					return harness.commit(async (tx) => Promise.all((doc?.items ?? []).map(async (item) => ({ ...item, task: await tx.task(item.taskId) }))), context)
				},
			}
		},
	}
}
