import { type Context, withAbortSignal } from "@earendil-works/chord/context"
import { type Conversation, type Harness, type TaskId, defineTask, defineExtension, defineDoc } from "@earendil-works/pi-durable"
import { receiptArchive, requestDigest } from "./queue.js"

export type ChildRequest = { requestId: string; title: string; instruction: string; parent?: string; previous?: TaskId<string> }
type Ticket = { id: TaskId<string>; requestId: string; digest: string }
const Children = defineDoc<{ items: Ticket[] }>({
	kind: "harness.children",
	scope: "conversation",
	version: 1,
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
})
const Past = receiptArchive<Ticket>("harness.previous-child")
export type ChildResult = { id: TaskId<string>; status: "running" | "completed" | "failed" | "aborted"; text?: string }
export type ChildOptions = {
	maxActive?: number
	/** Supply only replay-safe capabilities. A crash during generation can repeat inference. */
	run(input: ChildRequest, previous: string | undefined, signal: AbortSignal): Promise<string>
	/** Idempotent host projection. May be repeated during recovery. */
	publish?(input: ChildRequest, state: ChildResult): Promise<void>
}

/** Independent, conversation-owned Pi tasks, each with a durable submission and exact terminal result.
 * @param options Host execution, projection and limits. Bind to one harness before admitting work.
 */
export function createSubagents(options: ChildOptions) {
	const limit = options.maxActive ?? 4
	if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw new Error("Invalid child limit")
	const task = defineTask<ChildRequest, { phase: "run" } | { phase: "publish"; text: string | null }, string>({
		name: "harness.child",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			/** Execute only after the requested predecessor succeeds. @param t Child. @param r Runtime. @param ctx Cancellation. */
			async run(t, r, ctx) {
				await options.publish?.(t.input, { id: t.id, status: "running" })
				let previous: string | undefined
				if (t.input.previous) {
					const prior = await r.waitForTask(t.input.previous, ctx)
					if (prior.conversationId !== r.conversationId || prior.kind !== t.kind || prior.state.outcome.status !== "completed")
						return r.commit(() => ({ status: "running", checkpoint: { phase: "publish", text: null } }), ctx)
					previous = prior.state.outcome.result
				}
				r.signal.throwIfAborted()
				let text: string | null = null
				try {
					const result = await options.run(t.input, previous, r.signal)
					if (typeof result === "string" && result.length <= 64000) text = result
				} catch (error) {
					if (r.signal.aborted || ctx.abortSignal?.aborted) throw error
				}
				await r.commit(() => ({ status: "running", checkpoint: { phase: "publish", text } }), ctx)
			},
			/** Project the saved answer separately from inference. @param t Child. @param r Runtime. @param ctx Cancellation. */
			async publish(t, r, ctx) {
				const text = t.state.checkpoint.text
				await options.publish?.(t.input, { id: t.id, ...(text === null ? { status: "failed" as const } : { status: "completed" as const, text }) })
				await r.commit(
					() => ({ status: "terminal", outcome: text === null ? { status: "failed", error: { message: "Child execution failed" } } : { status: "completed", result: text } }),
					ctx,
				)
			},
		},
		/** Stop a child without changing its parent. @param t Child. @param r Runtime. @param ctx Cancellation. */
		async abort(t, r, ctx) {
			await options.publish?.(t.input, { id: t.id, status: "aborted" })
			await r.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx)
		},
	})
	return {
		extension: defineExtension({ name: "harness.children", tasks: [task] }),
		/** Scope calls to a single authorized owner. @param engine Pi engine. @param beforeWork Platform recovery guard. */
		bind(engine: Harness, beforeWork: () => Promise<void> = async () => {}) {
			/** Verify ownership even for a guessed numeric ID. @param chat Owner. @param id Native child. @param ctx Cancellation. */
			async function result(chat: Conversation, id: TaskId<string>, ctx: Context): Promise<ChildResult> {
				const record = await engine.getTask(id, ctx)
				if (!record || record.conversationId !== chat.id || record.kind !== task.definition.name) throw new Error("Unknown child")
				const outcome = record.state.outcome
				if (!outcome) return { id, status: "running" }
				return outcome.status === "completed" ? { id, status: "completed", text: outcome.result } : { id, status: outcome.status === "aborted" ? "aborted" : "failed" }
			}
			/** Start or continue a child with a new immutable instruction and optional predecessor.
			 * @param chat Parent. @param request Detached request and stable identity. @param ctx Cancellation.
			 */
			async function start(chat: Conversation, request: ChildRequest, ctx: Context) {
				const input = structuredClone(request)
				if (
					!input.requestId.trim() ||
					input.requestId.length > 200 ||
					!input.instruction.trim() ||
					input.instruction.length > 16000 ||
					!input.title.trim() ||
					input.title.length > 120 ||
					(input.parent?.length ?? 0) > 200
				)
					throw new Error("Invalid child request")
				const digest = await requestDigest(input)
				await beforeWork()
				const id = await chat.commit(async (tx) => {
					const doc = await tx.doc(Children, chat.id)
					const found = doc.items.find((x) => x.requestId === input.requestId) ?? (await tx.doc(Past, chat.id, input.requestId, null)).receipt
					if (found) {
						if (found.digest !== digest) throw new Error("Child request conflict")
						return found.id
					}
					if (input.previous !== undefined) {
						const prior = await tx.task(input.previous)
						if (
							!prior ||
							prior.conversationId !== chat.id ||
							prior.kind !== task.definition.name ||
							(prior.state.status === "terminal" && prior.state.outcome.status !== "completed")
						)
							throw new Error("Invalid or failed child predecessor")
					}
					for (const ticket of [...doc.items]) {
						if ((await tx.task(ticket.id))?.state.status === "terminal") {
							;(await tx.doc(Past, chat.id, ticket.requestId, null)).receipt = { ...ticket }
							doc.items.splice(
								doc.items.findIndex((x) => x.id === ticket.id),
								1,
							)
						}
					}
					if (doc.items.length >= limit) throw new Error("Active child limit reached")
					const id = await tx.createTask(task, input, { ownership: { kind: "conversation" }, background: true })
					doc.items.push({ requestId: input.requestId, digest, id })
					return id
				}, ctx)
				engine.resume()
				return id
			}
			return {
				start,
				result,
				/** Explicit join only. A detached child never resumes a parent or answers a human question.
				 * @param chat Owner. @param ids Chosen children. @param mode Join policy. @param ctx Parent call lifetime.
				 */
				async wait(chat: Conversation, ids: readonly TaskId<string>[], mode: "any" | "all", ctx: Context) {
					if (!ids.length || ids.length > 32 || new Set(ids).size !== ids.length) throw new Error("Invalid child selection")
					await Promise.all(ids.map((id) => result(chat, id, ctx)))
					const controller = new AbortController()
					const cancel = () => controller.abort()
					ctx.abortSignal?.addEventListener("abort", cancel, { once: true })
					try {
						ctx.abortSignal?.throwIfAborted()
						const waits = ids.map((id) => engine.waitForTask(id, withAbortSignal(controller.signal, ctx)))
						if (mode === "any") await Promise.race(waits)
						else await Promise.all(waits)
						return await Promise.all(ids.map((id) => result(chat, id, ctx)))
					} finally {
						ctx.abortSignal?.removeEventListener("abort", cancel)
						controller.abort()
					}
				},
				/** Stop only the selected child. @param chat Owner. @param id Child. @param ctx Command lifetime. */
				async stop(chat: Conversation, id: TaskId<string>, ctx: Context) {
					await result(chat, id, ctx)
					await beforeWork()
					await engine.abortTask(id, ctx)
				},
			}
		},
	}
}
