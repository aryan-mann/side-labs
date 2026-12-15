import { type Api, type AssistantMessage, createAssistantMessageEventStream, type Model, type AssistantMessageEventStream } from "@earendil-works/pi-ai"
import type { Provider } from "@earendil-works/pi-ai/models"
import { createObserver, type Observer } from "./observe.js"

export type StreamPolicy = { idleMs: number; maxMs?: number; observer?: Observer; now?: () => number }

/** Guard one native stream attempt. Pi owns durable backoff, attempt history and tool dispatch.
 * @param provider Transport to wrap, including any deferred response fetcher.
 * @param policy Silence and optional total time limits in milliseconds.
 */
export function guardProvider(provider: Provider, policy: StreamPolicy): Provider {
	for (const ms of [policy.idleMs, policy.maxMs ?? policy.idleMs]) if (!Number.isSafeInteger(ms) || ms < 1 || ms > 2147483647) throw new RangeError("Invalid stream deadline")
	const emit = createObserver(...(policy.observer ? [policy.observer] : []))
	const now = policy.now ?? (() => performance.now())
	/** Close the downstream stream even when the underlying iterator ignores cancellation.
	 * @param model Selected catalog model. @param parent Run cancellation. @param open Provider operation.
	 */
	function guard(model: Model<Api>, parent: AbortSignal | undefined, open: (signal: AbortSignal) => AssistantMessageEventStream) {
		const out = createAssistantMessageEventStream()
		const controller = new AbortController()
		const start = now()
		let last = start,
			firstTokenMs: number | undefined,
			closed = false,
			timer: ReturnType<typeof setTimeout> | undefined
		let partial: AssistantMessage = {
			role: "assistant",
			content: [],
			model: model.id,
			provider: model.provider,
			api: model.api,
			timestamp: Date.now(),
			stopReason: "error",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
		}
		/** Forward exactly one terminal and detach timers and listeners. @param message Final value. @param outcome Attempt status. */
		function finish(message: AssistantMessage, outcome: "complete" | "error" | "stop" | "timeout" | "interrupted") {
			if (closed) return
			closed = true
			clearTimeout(timer)
			parent?.removeEventListener("abort", stop)
			const reason = message.stopReason
			if (reason === "aborted" || reason === "error") out.push({ type: "error", reason, error: message })
			else if (reason === "pending") out.end(message)
			else out.push({ type: "done", reason, message })
			out.end()
			if (outcome !== "complete") controller.abort()
			const { input, output, cacheRead, cacheWrite } = message.usage
			emit({ kind: "stream", outcome, ms: now() - start, firstTokenMs, input, output, cacheRead, cacheWrite })
		}
		/** Keep partial text for diagnostics. Never execute incomplete tool calls.
		 * @param outcome Distinguish transport failure from an actual host abort.
		 */
		function interrupt(outcome: "stop" | "timeout" | "interrupted") {
			finish(
				{
					...partial,
					content: partial.content.filter((p) => p.type === "text").map((p) => ({ ...p })),
					stopReason: outcome === "stop" ? "aborted" : "error",
					errorMessage: outcome === "stop" ? "Run stopped" : outcome === "timeout" ? "Provider stream timeout" : "503 Provider stream interrupted",
				},
				outcome,
			)
		}
		/** Propagate cancellation even during a silent stream. */
		function stop() {
			interrupt("stop")
		}
		/** Use one outstanding timer instead of rescheduling per token. */
		function check() {
			if (closed) return
			const t = now(),
				left = Math.min(last + policy.idleMs, start + (policy.maxMs ?? Infinity)) - t
			if (left <= 0) interrupt("timeout")
			else timer = setTimeout(check, Math.ceil(left))
		}
		/** A result-only end is legal. An iterator with neither result nor terminal times out. */
		async function pump() {
			const stream = open(controller.signal)
			for await (const event of stream) {
				if (closed) return
				if (event.type === "done" || event.type === "error") {
					const value = event.type === "done" ? event.message : event.error
					if (value.stopReason === "aborted" || (event.type === "error" && event.reason === "aborted")) {
						partial = value
						interrupt("interrupted")
					} else if (event.type === "error") finish({ ...value, stopReason: "error" }, "error")
					else finish(value, value.stopReason === "error" ? "error" : "complete")
					return
				}
				if ("delta" in event && event.delta) {
					last = now()
					firstTokenMs ??= last - start
				}
				partial = event.partial
				out.push(event)
			}
			if (closed) return
			const result = await stream.result()
			if (result.stopReason === "aborted") {
				partial = result
				interrupt("interrupted")
			} else finish(result, result.stopReason === "error" ? "error" : "complete")
		}
		if (parent?.aborted) stop()
		else {
			parent?.addEventListener("abort", stop, { once: true })
			check()
			void pump().catch(() => interrupt("interrupted"))
		}
		return out
	}
	return {
		...provider,
		stream: (model, ctx, options) => guard(model, options?.signal, (signal) => provider.stream(model, ctx, { ...options, signal } as NonNullable<typeof options>)),
		streamSimple: (model, ctx, options) => guard(model, options?.signal, (signal) => provider.streamSimple(model, ctx, { ...options, signal })),
		...(provider.fetchDeferred
			? {
					fetchDeferred: ((model, handle, options) => guard(model, options?.signal, (signal) => provider.fetchDeferred!(model, handle, { ...options, signal }))) as NonNullable<
						Provider["fetchDeferred"]
					>,
				}
			: {}),
	}
}
