import type { Context } from "@earendil-works/chord/context"
import { type ConversationId, defineDoc, defineExtension, GenerationTask, type Harness, type HookApi, hook, LiveDoc, type TaskId, ToolTask, UsageDoc } from "@earendil-works/pi-durable"

export type LimitReason = "tool_limit" | "deadline" | "tool_error" | "tool_done"
export type LimitRecord = { at: number; taskId: TaskId; reason: LimitReason; admitted: number }
export type RunLimitsState = {
	runId?: string
	startedAt?: number
	deadline?: number
	maxToolCalls?: number
	admitted: TaskId[]
	records: LimitRecord[]
}

/** Latest run only; forks start empty. No arguments, names, messages or errors are copied. */
export const RunLimitsDoc = defineDoc<RunLimitsState>({
	kind: "harness.run-limits",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ admitted: [], records: [] }),
	checkpointWhen: () => true
})

export type RunLimitsOptions = {
	/** Unique admitted native tool tasks, including executeTool descendants. 0 disables calls. */
	maxToolCalls: number
	/** Checkpoint-bound deadline for NEW tool admissions, NOT a wall-time abort. */
	maxRunMs?: number
	/** Retained diagnostic records in the latest-run document (1..200). */
	retention?: number
	/** Same epoch clock as the harness; must remain consistent across restart. */
	now?: () => number
}

/** Install before open, bind immediately after open and BEFORE resume/submit.
 * A budget is conversation-scoped, keyed by the first native submission (not a generation task,
 * model call ID, prompt, or first entry). Steers and onYield share it; continue gets a fresh budget.
 * Install the same policy on recovery. The active run's limits are pinned in its document.
 *
 * Counts admissions, not executions: replay-safe effects still require host idempotency. Pi's
 * execute checkpoint bypasses beforeTool on recovery; an admitted replay remains admitted.
 * This does not interrupt CPU, in-flight tools/models, compaction, or task-owned subagents in
 * other conversations. Keep native maxTurns configured to bound repeated refused rounds.
 * @param options - Per-run admission and diagnostics limits.
 */
export function createRunLimits(options: RunLimitsOptions) {
	const maxToolCalls = options.maxToolCalls,
		maxRunMs = options.maxRunMs
	const retention = options.retention ?? 40,
		now = options.now ?? Date.now
	if (!Number.isSafeInteger(maxToolCalls) || maxToolCalls < 0 || maxToolCalls > 100_000) throw new RangeError("Invalid maxToolCalls")
	if (maxRunMs !== undefined && (!Number.isSafeInteger(maxRunMs) || maxRunMs < 1)) throw new RangeError("Invalid maxRunMs")
	if (!Number.isSafeInteger(retention) || retention < 1 || retention > 200) throw new RangeError("Invalid retention")
	let engine: Harness | undefined
	const clock = () => {
		const value = now()
		if (!Number.isSafeInteger(value) || value < 0 || (maxRunMs !== undefined && !Number.isSafeInteger(value + maxRunMs))) throw new Error("Invalid limits clock")
		return value
	}
	const bound = () => {
		if (!engine) throw new Error("Run limits not bound")
		return engine
	}
	async function checkpoint(api: HookApi, context: Context, admit: boolean) {
		return bound().commit(async (tx) => {
			const live = await tx.doc(LiveDoc, api.conversationId)
			const runId = live.run?.inputs[0]
			// No legitimate tool admission without an active input run; fail closed.
			if (runId === undefined) return "tool_limit" as const
			const state = await tx.doc(RunLimitsDoc, api.conversationId)
			const at = clock()
			if (state.runId !== String(runId)) {
				state.runId = String(runId)
				state.startedAt = at
				state.maxToolCalls = maxToolCalls
				state.admitted = []
				state.records = []
				delete state.deadline
				if (maxRunMs !== undefined) state.deadline = at + maxRunMs
			}
			if (!admit) return undefined
			if (state.admitted.includes(api.taskId)) return undefined
			const reason = state.deadline !== undefined && at >= state.deadline ? "deadline" : state.admitted.length >= (state.maxToolCalls ?? 0) ? "tool_limit" : undefined
			if (reason) {
				state.records.push({ at, taskId: api.taskId, reason, admitted: state.admitted.length })
				state.records.splice(0, Math.max(0, state.records.length - retention))
			} else state.admitted.push(api.taskId)
			return reason
		}, context)
	}
	return {
		extension: defineExtension({
			name: "harness.run-limits",
			hooks: [
				hook(GenerationTask, {
					beforeRequest: async (_request, api, context) => {
						await checkpoint(api, context, false)
						return undefined
					}
				}),
				hook(ToolTask, {
					beforeTool: async (_call, api, context) => {
						const reason = await checkpoint(api, context, true)
						return reason ? { block: `run_limits:${reason}` } : undefined
					},
					afterTool: async (_call, result, api, context) => {
						await bound().commit(async (tx) => {
							const state = await tx.doc(RunLimitsDoc, api.conversationId)
							if (!state.admitted.includes(api.taskId) || state.records.some((r) => r.taskId === api.taskId)) return
							state.records.push({ at: clock(), taskId: api.taskId, reason: result.isError ? "tool_error" : "tool_done", admitted: state.admitted.length })
							state.records.splice(0, Math.max(0, state.records.length - retention))
						}, context)
						return undefined
					}
				})
			]
		}),
		/** One instance per open harness; create another on restart. */
		bind(harness: Harness) {
			if (engine && engine !== harness) throw new Error("Run limits already bound")
			engine = harness
			return {
				/** Safe projection only. Usage is native conversation lifetime accounting, NOT a per-run billing cap. */
				async status(conversationId: ConversationId, context: Context) {
					return harness.commit(async (tx) => {
						const state = await tx.doc(RunLimitsDoc, conversationId)
						const usage = await tx.doc(UsageDoc, conversationId)
						const live = await tx.doc(LiveDoc, conversationId)
						let tokens = 0,
							cost = 0
						for (const bucket of [usage.models, usage.tools])
							for (const value of Object.values(bucket)) {
								if (Number.isFinite(value.totalTokens)) tokens += value.totalTokens
								if (Number.isFinite(value.cost.total)) cost += value.cost.total
							}
						return {
							runId: state.runId,
							active: live.run !== undefined,
							startedAt: state.startedAt,
							deadline: state.deadline,
							deadlineMode: "new-tool-checkpoint" as const,
							failureReason: live.runFailure?.reason ?? null,
							admitted: state.admitted.length,
							maxToolCalls: state.maxToolCalls,
							records: state.records.map((r) => ({ at: r.at, taskId: r.taskId, reason: r.reason, admitted: r.admitted })),
							usage: { scope: "conversation" as const, tokens, cost }
						}
					}, context)
				}
			}
		}
	}
}
