import { createObserver, type Observer } from "./observe.js"

export type WaitMode = "blocking" | "adaptive" | "async"
export type WaitSpec = { requestId: string; toolName: string; toolCallId: string; intent?: string; createdAt: number; expiresAt: number; detachAt?: number }
export type WaitState<T> = { detached: boolean } & ({ state: "pending" | "expired" | "canceled" } | { state: "resolved"; result: T })
export type WaitEvent<T> = { type: "tool_fulfilled" | "tool_expired" | "tool_canceled"; requestId: string; toolName: string; toolCallId: string; intent?: string; result?: T }
export type WaitHooks<T> = {
	/** Atomically apply a transition only while pending and return the winning state. */
	transition: (request: WaitSpec, change: "detach" | "expire") => Promise<WaitState<T>>
	/** Idempotently admit an event by requestId, deferring while the session is unavailable. */
	deliver: (event: WaitEvent<T>) => Promise<"accepted" | "defer" | "discard">
	/** Record final delivery only after durable acceptance or explicit host revocation. */
	acknowledge: (request: WaitSpec, outcome: "accepted" | "discard") => Promise<void>
	observer?: Observer
}

/** Compute absolute deadlines once at admission. Persist these with the host's scoped request.
 * @param mode Whether to hold execution. @param now Epoch admission time. @param lifetimeMs Time until final expiry.
 * @param graceMs Maximum foreground wait for adaptive calls.
 */
export function waitDeadlines(mode: WaitMode, now: number, lifetimeMs: number, graceMs = 30_000) {
	if (!["async", "adaptive", "blocking"].includes(mode) || ![now, lifetimeMs, graceMs, now + lifetimeMs].every(Number.isSafeInteger) || now < 0 || lifetimeMs < 1 || graceMs < 1)
		throw new RangeError("Invalid wait policy")
	const expiresAt = now + lifetimeMs
	return { expiresAt, ...(mode === "blocking" || (mode === "adaptive" && graceMs >= lifetimeMs) ? {} : { detachAt: mode === "async" ? now : now + graceMs }) }
}

/** Return a single tool receipt for detached work. Late results are events, never another tool message.
 * @param request Frozen original request.
 */
export function pendingReceipt(request: Pick<WaitSpec, "requestId" | "expiresAt">) {
	return {
		status: "pending" as const,
		requestId: request.requestId,
		expiresAt: new Date(request.expiresAt).toISOString(),
		message: "Queued. Continue independent work. An update will arrive when this request is answered or expires.",
	}
}

/** Build a durable wait policy. The host owns scheduling, CAS storage, permissions and admission.
 * @param hooks Storage and delivery hooks scoped to a single owner.
 */
export function createWaits<T>(hooks: WaitHooks<T>) {
	const emit = createObserver(...(hooks.observer ? [hooks.observer] : []))
	return {
		/** Return the next alarm, synchronous answer, or a stable pending receipt even on replay after a late answer.
		 * @param request Persisted request. @param snapshot Current record. @param now Host epoch clock.
		 */
		async advance(request: WaitSpec, snapshot: WaitState<T>, now: number) {
			let current = snapshot
			if (current.state === "pending" && now >= request.expiresAt) current = await hooks.transition(request, "expire")
			else if (current.state === "pending" && !current.detached && request.detachAt !== undefined && now >= request.detachAt) current = await hooks.transition(request, "detach")
			const ms = Math.max(0, now - request.createdAt)
			if (current.detached) {
				emit({ kind: "wait", phase: "pending", ms })
				return { kind: "pending" as const, receipt: pendingReceipt(request), wakeAt: request.expiresAt }
			}
			if (current.state !== "pending") {
				emit({ kind: "wait", phase: current.state === "resolved" ? "fulfilled" : current.state, ms })
				return { kind: "terminal" as const, value: current }
			}
			emit({ kind: "wait", phase: "blocking", ms })
			return { kind: "sleep" as const, wakeAt: Math.min(request.detachAt ?? Infinity, request.expiresAt) }
		},
		/** Run from a signal handler or recovery sweep, outside a foreground tool. Retry with the same key on lost acknowledgement.
		 * @param request Persisted request. @param snapshot Current record. @param now Host epoch clock.
		 */
		async flush(request: WaitSpec, snapshot: WaitState<T>, now: number) {
			if (!snapshot.detached) return "skip"
			const current = snapshot.state === "pending" && now >= request.expiresAt ? await hooks.transition(request, "expire") : snapshot
			if (!current.detached || current.state === "pending") return "skip"
			const { requestId, toolName, toolCallId, intent } = request
			const outcome = await hooks.deliver({
				requestId,
				toolName,
				toolCallId,
				...(intent ? { intent } : {}),
				type: current.state === "resolved" ? "tool_fulfilled" : current.state === "expired" ? "tool_expired" : "tool_canceled",
				...(current.state === "resolved" ? { result: current.result } : {}),
			})
			if (outcome !== "defer") {
				await hooks.acknowledge(request, outcome)
				emit({ kind: "wait", phase: current.state === "resolved" ? "fulfilled" : current.state, ms: Math.max(0, now - request.createdAt) })
			}
			return outcome
		},
	}
}
