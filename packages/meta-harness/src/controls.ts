import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context"
import { copyJson } from "@earendil-works/chord/json"
import {
	type Conversation, type Harness, InboxDoc, type InboxItem, LiveDoc, type SubmissionId,
	type TaskId, type Tx, type UserInput,
} from "@earendil-works/pi-durable"
import { admit, type AdmissionHooks, prepareRequest, priorRequest, type RequestDraft } from "./admission.js"
import { canonicalJson } from "./json.js"
import { queueOrder } from "./operations.js"

export type QueuedInput = Exclude<InboxItem, { mode: "write" }>
export type QueueOptions = AdmissionHooks & {
	beforeWork?: () => Promise<void>
	/** Explicitly allow host-tagged user drafts. @param item Detached native item. */
	isDraft?: (item: QueuedInput) => boolean
}
export type StopOptions = { queue: "hold" | "discard"; runId?: TaskId | null }

/** Copy a Pi draft proxy before rearranging queue positions. @param items Native queue. */
function detach(items: readonly InboxItem[]): InboxItem[] {
	return items.map(item => copyJson(item) as InboxItem)
}

/** Preserve image blocks on a text edit. @param content Current draft. @param text New text. */
function replaceText(content: UserInput, text: string): UserInput {
	if (typeof content === "string") return text
	return [{ type: "text", text }, ...content.filter(block => block.type === "image")]
}

/** Cancel only the task IDs captured for this command. Never re-read the current run to cancel a replacement.
 * @param engine Engine that owns these IDs. @param ids Exact live tasks. @param context Wait cancellation.
 */
async function cancel(engine: Harness, ids: TaskId[], context: Context) {
	await Promise.all(ids.map(async id => {
		await engine.abortTask(id, context)
		await engine.waitForTask(id, context)
	}))
}

/** Optional native inbox controls. Keep control commands serialized per chat, never across inference.
 * @param engine Owner of the native conversation. @param chat Authorized native handle. @param options Trusted admission and draft policy.
 */
export function createQueueControls(engine: Harness, chat: Conversation, options: QueueOptions = {}) {
	/** Writes never become user-editable. @param item Detached inbox item. */
	function editable(item: InboxItem): item is QueuedInput {
		return item.mode !== "write" && (options.isDraft ? options.isDraft(structuredClone(item)) : item.entry === undefined)
	}

	/** Select by exact identity, content and order from the host's displayed snapshot.
	 * @param items Current native order. @param expected Previous selection in native order.
	 */
	function select(items: InboxItem[], expected: readonly QueuedInput[]) {
		const ids = new Set(expected.map(item => item.id))
		const found = items.filter(item => ids.has(item.id)).filter(editable)
		if (!expected.length || found.length !== expected.length || canonicalJson(found) !== canonicalJson(expected)) throw new Error("Queued selection changed")
		return found
	}

	/** Refuse to bypass a pending reset, host write, or protected message.
	 * @param tx Current commit. @param selection Optional selected user drafts.
	 */
	async function validate(tx: Tx, selection?: readonly QueuedInput[]) {
		const inbox = await tx.doc(InboxDoc, chat.id)
		const items = detach(inbox.items)
		if (!items.every(editable)) throw new Error("Protected queue entry")
		const selected = selection ? select(items, selection) : []
		return { inbox, items, selected }
	}

	/** Validate before cancellation and at placement. Leave unselected drafts for subsequent native boundaries.
	 * @param draft New interrupt or continuation. @param runId Exact run to interrupt or null when idle.
	 * @param selection Drafts to combine, if any. @param context Wait cancellation.
	 */
	async function sendNow(draft: RequestDraft, runId: TaskId | null, selection: readonly QueuedInput[] | undefined, context: Context) {
		const chosen = selection && structuredClone(selection)
		const request = await prepareRequest(draft, { runId, selection: chosen ?? null })
		await options.beforeWork?.()
		const existing = await chat.commit(async tx => {
			const prior = await priorRequest(tx, chat.id, request)
			if (prior !== undefined) return prior
			if (((await tx.doc(LiveDoc, chat.id)).run?.taskId ?? null) !== runId) throw new Error("Active run changed")
			await validate(tx, chosen)
		}, context)
		if (existing === undefined && runId !== null) await cancel(engine, [runId], context)
		const id = existing ?? await chat.commit(tx => admit(tx, chat, request, options, async () => {
			if ((await tx.doc(LiveDoc, chat.id)).run) throw new Error("Active run changed")
			const { inbox, items, selected } = await validate(tx, chosen)
			const first = selected[0]
			const selectedIds = new Set(selected.map(item => item.id))
			const retained = items.filter(item => !selectedIds.has(item.id))
			if (first) {
				const content: Exclude<UserInput, string> = []
				for (const item of selected) {
					if (typeof item.content === "string") content.push({ type: "text", text: item.content })
					else content.push(...item.content)
				}
				inbox.items = [{ ...first, mode: "followUp", content }]
			} else inbox.items = []
			const placed = await chat.submit(tx, request.input)
			for (const item of selected.slice(1)) tx.settleSubmission(item.id, { status: "unanswered", reason: "combined", detail: { into: first!.id } })
			inbox.items.push(...retained)
			return placed
		}), context)
		const ticket = await engine.submission(id, context)
		if (!ticket) throw new Error("Admitted submission is missing")
		return ticket
	}

	return {
		/** Read the active run and eligible drafts together. @param context Read cancellation. */
		snapshot(context: Context = BACKGROUND_CONTEXT) {
			return chat.commit(async tx => ({
				runId: (await tx.doc(LiveDoc, chat.id)).run?.taskId ?? null,
				items: detach((await tx.doc(InboxDoc, chat.id)).items).filter(editable),
			}), context)
		},
		/** Replace text only if the displayed draft is still pending. @param item Displayed item. @param text Replacement text. @param context Admission cancellation. */
		async edit(item: QueuedInput, text: string, context: Context = BACKGROUND_CONTEXT) {
			const expected = structuredClone(item)
			await options.beforeWork?.()
			await chat.commit(async tx => {
				const inbox = await tx.doc(InboxDoc, chat.id)
				const items = detach(inbox.items)
				const [current] = select(items, [expected])
				current!.content = replaceText(current!.content, text)
				inbox.items = items
			}, context)
		},
		/** Reorder selected slots without moving other drafts. @param before Displayed selection. @param after Desired IDs. @param context Admission cancellation. */
		async reorder(before: readonly QueuedInput[], after: readonly SubmissionId[], context: Context = BACKGROUND_CONTEXT) {
			const expected = structuredClone(before)
			const ids = after.slice()
			await options.beforeWork?.()
			await chat.commit(async tx => {
				const inbox = await tx.doc(InboxDoc, chat.id)
				const items = detach(inbox.items)
				const selected = select(items, expected)
				const order = queueOrder(selected.map(item => item.id), expected.map(item => item.id), ids)
				const sorted = selected.sort((a, b) => order.get(a.id)! - order.get(b.id)!)
				let offset = 0
				inbox.items = items.map(item => order.has(item.id) ? sorted[offset++]! : item)
			}, context)
		},
		/** Stop exactly the observed run and its compactions. @param stop Queue disposition and optional run guard. @param context Wait cancellation. */
		async stop(stop: StopOptions, context: Context = BACKGROUND_CONTEXT) {
			const { queue, runId } = stop
			await options.beforeWork?.()
			const tasks = await chat.commit(async tx => {
				const live = await tx.doc(LiveDoc, chat.id)
				const current = live.run?.taskId ?? null
				if (runId !== undefined && runId !== current) throw new Error("Active run changed")
				if (queue === "discard") {
					const inbox = await tx.doc(InboxDoc, chat.id)
					const items = detach(inbox.items)
					inbox.items = items.filter(item => {
						if (!editable(item)) return true
						tx.settleSubmission(item.id, { status: "unanswered", reason: "aborted" })
						return false
					})
				}
				return [...(current === null ? [] : [current]), ...(live.compactions ?? []).map(job => job.taskId)]
			}, context)
			await cancel(engine, tasks, context)
		},
		/** Interrupt an observed run with fresh input. @param runId Current run. @param content New input. @param requestId Stable retry ID. @param context Wait cancellation. */
		interrupt(runId: TaskId, content: UserInput, requestId: string, context: Context = BACKGROUND_CONTEXT) {
			return sendNow({ type: "input", whenBusy: "reject", content, requestId }, runId, undefined, context)
		},
		/** Send selected drafts as one turn. @param runId Observed run or null. @param items Selected drafts in queue order. @param requestId Stable retry ID. @param context Wait cancellation. */
		send(runId: TaskId | null, items: readonly QueuedInput[], requestId: string, context: Context = BACKGROUND_CONTEXT) {
			return sendNow({ type: "continue", requestId }, runId, items, context)
		},
		/** Drain pending input by Pi's normal boundary rules, without continuing an empty chat.
		 * @param requestId Stable retry ID. @param context Admission cancellation.
		 */
		async resume(requestId: string, context: Context = BACKGROUND_CONTEXT) {
			const request = await prepareRequest({ type: "continue", requestId }, "resume")
			await options.beforeWork?.()
			const id = await chat.commit(tx => admit(tx, chat, request, options, async () => {
				if (!(await tx.doc(InboxDoc, chat.id)).items.some(item => item.mode !== "write")) throw new Error("No queued input")
				return chat.submit(tx, request.input)
			}), context)
			const ticket = await engine.submission(id, context)
			if (!ticket) throw new Error("Admitted submission is missing")
			return ticket
		},
	}
}
