import { type ConversationId, InboxDoc, type SubmissionId, type Tx, type UserInput } from "@earendil-works/pi-durable"
import { requestDigest } from "./queue.js"

/** Reject partial, duplicate and stale queue selections before changing any receipt.
 * @param current IDs in authoritative order. @param expected Client snapshot. @param next Desired permutation.
 */
export function queueOrder<T>(current: readonly T[], expected: readonly T[], next: readonly T[]): Map<T, number> {
	const positions = new Map(next.map((id, i) => [id, i]))
	if (
		positions.size !== next.length ||
		expected.length !== current.length ||
		next.length !== current.length ||
		new Set(current).size !== current.length ||
		current.some((id, i) => id !== expected[i] || !positions.has(id))
	)
		throw new Error("Queued selection changed")
	return positions
}

/** Apply a validated selection to a native queue and preserve protected entries and their positions.
 * @param tx Admission transaction. @param chat Owned conversation. @param before Expected native order.
 * @param after Replacement native order. @param edit Optional detached content replacement.
 */
export async function amendInbox(tx: Tx, chat: ConversationId, before: readonly SubmissionId[], after: readonly SubmissionId[], edit?: { id: SubmissionId; content: UserInput }) {
	const inbox = await tx.doc(InboxDoc, chat)
	const selected = new Set(before)
	const items = inbox.items.filter((item) => selected.has(item.id))
	const positions = queueOrder(
		items.map((item) => item.id),
		before,
		after,
	)
	if (items.some((item) => item.mode !== "followUp")) throw new Error("Protected queue entry")
	if (edit) {
		const item = items.find((row) => row.id === edit.id)
		if (!item || item.mode !== "followUp") throw new Error("Input already placed")
		item.content = structuredClone(edit.content)
	}
	const sorted = items.slice().sort((a, b) => positions.get(a.id)! - positions.get(b.id)!)
	let cursor = 0
	inbox.items = inbox.items.map((item) => (selected.has(item.id) ? sorted[cursor++]! : item))
}

/** Bind human permission to one exact call and policy revision without storing raw arguments.
 * @param scope Host-defined run, principal and policy identifiers. @param action Detached tool name and arguments.
 */
export async function approvalFingerprint(scope: unknown, action: unknown) {
	return requestDigest({ scope, action })
}

/** Cut a page at whole logical groups, returning at least one group even if oversized.
 * @param items Ordered candidates. @param budget Response byte target. @param together Whether adjacent rows share a tool exchange.
 */
export function historyWindow<T>(items: readonly T[], budget: number, together: (a: T, b: T) => boolean = () => false) {
	if (!Number.isSafeInteger(budget) || budget < 1) throw new RangeError("Invalid history budget")
	const encode = new TextEncoder()
	let bytes = 2,
		end = 0
	while (end < items.length) {
		let next = end,
			group = 0
		do {
			group += encode.encode(JSON.stringify(items[next])).length + (next ? 1 : 0)
			next++
		} while (next < items.length && together(items[next - 1]!, items[next]!))
		if (end > 0 && bytes + group > budget) break
		bytes += group
		end = next
	}
	return { items: items.slice(0, end), bytes, more: end < items.length }
}
export type PhaseSample = { phase: string; ms: number; outcome: "ok" | "error" | "aborted" }
/** Time one operation without recording payloads or allowing telemetry errors to affect execution.
 * @param report Synchronous host sink. @param clock Monotonic clock for duration measurements.
 */
export function phaseTimer(report: (sample: PhaseSample) => void, clock = () => performance.now()) {
	/** Time a scoped asynchronous operation. @param phase Static operation name. @param run Callback. @param signal Caller cancellation. */
	return async function measure<T>(phase: string, run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		const start = clock()
		let outcome: PhaseSample["outcome"] = "ok"
		try {
			return await run()
		} catch (error) {
			outcome = signal?.aborted ? "aborted" : "error"
			throw error
		} finally {
			try {
				report({ phase, ms: Math.max(0, clock() - start), outcome })
			} catch {
				/* Diagnostics are optional. */
			}
		}
	}
}
export type WorkSummary = { kind: "scheduled" | "child"; id: string; title: string; dueAt?: number; progress?: number }
/** Derive a passive summary without opening model sessions or loading transcript content.
 * @param work Active, scoped rows in any order.
 */
export function summarizeWork(work: readonly WorkSummary[]) {
	const scheduled = work.filter((row) => row.kind === "scheduled").sort((a, b) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity))
	return { children: work.length - scheduled.length, scheduled: scheduled.length, next: scheduled[0] ?? null }
}
