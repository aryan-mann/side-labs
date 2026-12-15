import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { type CommitObservation, ConversationBusy, ConversationIdle, type JsonObject, type ModelRef, type SubmissionId, type TaskId } from "@earendil-works/pi-durable"
import { type AgentHarness, ApprovalsDoc, type createConversationSettings, createScheduler, RunLimitsDoc, type ScheduleSpec, SettingsConflict } from "@side-labs/meta-harness"
import type { exampleGuards } from "./composition.ts"

export type ExampleServices = Partial<ReturnType<ReturnType<typeof exampleGuards>["bind"]>> & {
	settings?: ReturnType<typeof createConversationSettings>
	onSettingsChanged?: (model: ModelRef | undefined) => void
}

/** Shared example transport. Authentication/origin enforcement MUST happen before this handler. @param harness Single authorized session. @param scheduler Installed scheduling extension. @param mode Public mode label; never a credential. */
export async function createExampleApi(harness: AgentHarness, scheduler: ReturnType<typeof createScheduler>, mode: string | (() => string), services: ExampleServices = {}) {
	const chat = await harness.root()
	const schedules = scheduler.bind(harness.engine, () => harness.beforeWork())
	/** Dispatch a bounded same-session request. @param request Authorized request. */
	return async (request: Request): Promise<Response> => {
		const path = new URL(request.url).pathname
		if (request.method === "GET" && path === "/api/events") {
			const watch = await chat.watch()
			const encoder = new TextEncoder()
			let ended = false
			let heartbeat: ReturnType<typeof setInterval> | undefined
			let observation: CommitObservation | undefined
			let latestView = watch.value
			let ready = false
			const extra: Record<string, JsonObject> = {}
			const changed = new Set<string>()
			/** Stop transport keepalives without stopping durable work. */
			const clearHeartbeat = () => {
				if (heartbeat !== undefined) clearInterval(heartbeat)
				heartbeat = undefined
				observation?.detach()
			}
			const stream = new ReadableStream<Uint8Array>({
				/** Publish snapshot then ordered full views; bounded window, not a second transcript. @param controller Stream writer. */
				async start(controller) {
					/** Enqueue a bounded transcript window plus explicitly projected host documents. */
					const emit = () => {
						if (ended || !ready) return
						const view = { ...latestView, docs: { ...latestView.docs, ...extra } }
						if ((controller.desiredSize ?? 0) < -4) {
							ended = true
							clearHeartbeat()
							controller.close()
							void watch.stop()
							return
						}
						controller.enqueue(encoder.encode(`data: ${JSON.stringify({ mode: typeof mode === "function" ? mode() : mode, view })}\n\n`))
					}
					// Native conversation views deliberately include built-in docs only. Observe custom
					// receipts explicitly; never read the engine from inside a synchronous commit callback.
					observation = harness.engine.observeCommits({
						advance(publication) {
							let publish = false
							for (const change of publication.changes) {
								if (change.type !== "document" || change.conversationId !== chat.id) continue
								const kind = change.record.kind
								if (![ApprovalsDoc.definition.kind, RunLimitsDoc.definition.kind, "harness.schedules"].includes(kind)) continue
								changed.add(kind)
								if (change.kind === "retire") delete extra[kind]
								else extra[kind] = kind === "harness.schedules" ? { revision: publication.seq } : change.value
								publish = true
							}
							if (publish) emit()
						},
						end() {
							if (!ended) {
								ended = true
								clearHeartbeat()
								controller.close()
							}
						}
					})
					try {
						await Promise.all([
							harness.engine.snapshot(ApprovalsDoc, chat.id, ctx).then((value) => {
								if (value && !changed.has(ApprovalsDoc.definition.kind)) extra[ApprovalsDoc.definition.kind] = value
							}),
							harness.engine.snapshot(RunLimitsDoc, chat.id, ctx).then((value) => {
								if (value && !changed.has(RunLimitsDoc.definition.kind)) extra[RunLimitsDoc.definition.kind] = value
							})
						])
					} catch {
						ended = true
						clearHeartbeat()
						await watch.stop()
						controller.error(new Error("Stream unavailable"))
						return
					}
					if (ended) return
					ready = true
					emit()
					heartbeat = setInterval(() => {
						if (ended) return
						if ((controller.desiredSize ?? 0) < -4) {
							ended = true
							clearHeartbeat()
							controller.close()
							void watch.stop()
							return
						}
						controller.enqueue(encoder.encode(": keepalive\n\n"))
					}, 15000)
					watch.start(async (call) => {
						if (call.kind === "value") {
							latestView = call.value
							emit()
						}
					})
					void watch.closed.then(() => {
						clearHeartbeat()
						if (!ended) {
							ended = true
							controller.close()
						}
					})
				},
				/** Disconnect stops observation only, never the agent. */
				async cancel() {
					ended = true
					clearHeartbeat()
					await watch.stop()
				}
			})
			return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" } })
		}
		if (request.method === "GET" && path === "/api/schedules") return Response.json(await schedules.list(chat.raw, ctx))
		if (request.method === "GET" && path === "/api/approvals" && services.approvals) return Response.json(await services.approvals.list(chat.raw, ctx))
		if (request.method === "GET" && path === "/api/diagnostics" && services.diagnostics) return Response.json(await services.diagnostics.status(chat.id, ctx))
		if (request.method === "GET" && path === "/api/settings" && services.settings) return Response.json(await services.settings.read(chat.raw, ctx))
		if (request.method !== "POST" || path !== "/api/command") return new Response("Not found", { status: 404 })
		try {
			const body = await readJson(request)
			if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("Expected object")
			const value = body as Record<string, unknown>
			const kind = value.kind
			if (kind === "settings" && services.settings) {
				const result = await services.settings.update(chat.raw, boundedText(value.version, 64), value.settings, ctx)
				services.onSettingsChanged?.(result.current.model)
				return Response.json(result)
			}
			if (kind === "approval" && services.approvals) {
				if (value.decision !== "allow-once" && value.decision !== "deny") throw new Error("Invalid approval decision")
				await services.approvals.decide(chat.raw, boundedText(value.id, 200), value.decision, ctx)
				return Response.json({ ok: true })
			}
			if (kind === "stop") {
				await chat.stop()
				return Response.json({ ok: true })
			}
			if (kind === "compact") return Response.json({ taskId: await chat.compact() })
			if (kind === "withdraw") return Response.json({ result: await chat.withdraw(positiveId(value.id) as SubmissionId) })
			if (kind === "cancelSchedule") {
				const id = positiveId(value.id) as TaskId<null>
				if (!(await schedules.list(chat.raw, ctx)).some((item) => item.taskId === id)) throw new Error("Unknown schedule")
				await schedules.cancel(chat.raw, id, ctx)
				return Response.json({ ok: true })
			}
			if (kind === "schedule") return Response.json({ taskId: await schedules.schedule(chat.raw, value.spec as ScheduleSpec, ctx) })
			const requestId = boundedText(value.requestId, 200)
			if (kind === "continue") return Response.json({ submissionId: (await chat.continue(requestId)).id })
			const content = boundedText(value.content, 16000)
			if (kind !== "send" && kind !== "steer" && kind !== "enqueue" && kind !== "append") throw new Error("Unknown command")
			const submission = kind === "append" ? await chat.append({ kind: "example.note", data: content }, requestId) : await chat[kind](content, requestId)
			return Response.json({ submissionId: submission.id })
		} catch (error) {
			if (error instanceof SettingsConflict) return Response.json({ error: "Settings changed or work is active. Wait for idle and reload settings." }, { status: 409 })
			const busy = error instanceof ConversationBusy || error instanceof ConversationIdle
			return Response.json({ error: busy ? "Conversation state changed; select Send, Queue or Steer again." : "Command rejected. Check its fields and retry identity." }, { status: busy ? 409 : 400 })
		}
	}
}

/** Parse a body with an actual byte budget, independent of Content-Length. @param request Incoming command request. */
async function readJson(request: Request): Promise<unknown> {
	if (!request.headers.get("content-type")?.startsWith("application/json")) throw new Error("JSON required")
	const reader = request.body?.getReader()
	if (!reader) throw new Error("Body required")
	let length = 0
	const chunks: Uint8Array[] = []
	try {
		while (true) {
			const next = await reader.read()
			if (next.done) break
			length += next.value.length
			if (length > 65536) {
				await reader.cancel()
				throw new Error("Command too large")
			}
			chunks.push(next.value)
		}
	} finally {
		reader.releaseLock()
	}
	const bytes = new Uint8Array(length)
	let offset = 0
	for (const chunk of chunks) {
		bytes.set(chunk, offset)
		offset += chunk.length
	}
	return JSON.parse(new TextDecoder().decode(bytes))
}

/** Validate a text field. @param value Untrusted field. @param max Character limit. */
function boundedText(value: unknown, max: number): string {
	if (typeof value !== "string" || !value.trim() || value.length > max) throw new Error("Invalid text")
	return value
}
/** Validate a session-local positive identifier. @param value Untrusted ID. */
function positiveId(value: unknown): number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error("Invalid ID")
	return value
}
