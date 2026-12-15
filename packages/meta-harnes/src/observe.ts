import { defineExtension, GenerationTask, hook, ToolTask } from "@earendil-works/pi-durable"

export type HarnessSample =
	| {
			kind: "stream"
			outcome: "complete" | "error" | "stop" | "timeout" | "interrupted"
			ms: number
			firstTokenMs?: number
			input: number
			output: number
			cacheRead: number
			cacheWrite: number
	  }
	| { kind: "tool"; outcome: "ok" | "error" | "invalid"; ms?: number }
	| { kind: "artifact"; operation: "write" | "read" | "miss" | "overflow"; bytes: number }
	| { kind: "wait"; phase: "blocking" | "pending" | "fulfilled" | "expired" | "canceled"; ms: number }
	| { kind: "run"; phase: "queued" | "active" | "finished" | "failed" | "retry" | "compaction"; ms?: number }

export type Observer = (sample: Readonly<HarnessSample>) => void | Promise<void>

/** Fan out scalar measurements without awaiting observers or letting them change the run.
 * @param listeners Trusted host sinks. Dispatch is best effort, never a billing ledger.
 */
export function createObserver(...listeners: Observer[]) {
	return (sample: HarnessSample) => {
		Object.freeze(sample)
		for (const listener of listeners) {
			try {
				const sent = listener(sample)
				if (sent) void Promise.resolve(sent).catch(() => {})
			} catch {
				/* A broken sink can't block other subscribers. */
			}
		}
	}
}

/** Observe Pi's terminal tool diagnostics including failures before execution, and repeated generation attempts.
 * @param observer Host sink. @param now Monotonic clock.
 */
export function observeHarness(observer: Observer, now = () => performance.now()) {
	const emit = createObserver(observer)
	const started = new Map<number, number>()
	const rounds = new Map<number, number>()
	return defineExtension({
		name: "harness.metrics",
		hooks: [
			hook(ToolTask, {
				/** Remember admission without copying arguments. @param _call Tool. @param api Native task. */
				beforeTool(_call, api) {
					started.set(api.taskId, now())
					return undefined
				},
				/** Include calls rejected by the runtime. @param _call Tool. @param result Native result. @param api Native task. */
				afterTool(_call, result, api) {
					const start = started.get(api.taskId)
					started.delete(api.taskId)
					emit({
						kind: "tool",
						outcome: result.diagnostics?.some((d) => d.code === "invalid_arguments") ? "invalid" : result.isError ? "error" : "ok",
						...(start === undefined ? {} : { ms: now() - start }),
					})
					return undefined
				},
			}),
			hook(GenerationTask, {
				/** A retry reuses a generation task and its request history. @param _request Prompt. @param api Native generation. */
				beforeRequest(_request, api) {
					if (rounds.has(api.taskId)) emit({ kind: "run", phase: "retry" })
					if (rounds.size >= 64) rounds.delete(rounds.keys().next().value!)
					rounds.set(api.taskId, now())
					return undefined
				},
				/** Release completed generation keys. @param message Terminal response. @param api Native generation. */
				afterResponse(message, api) {
					if (message.stopReason !== "error") rounds.delete(api.taskId)
				},
			}),
		],
	})
}
