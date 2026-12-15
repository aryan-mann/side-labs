import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context"
import { type ConversationId, defineDoc, type EntryDraft, type EntryId, type Harness, InboxDoc, LiveDoc, type Tx } from "@earendil-works/pi-durable"
import { canonicalJson } from "./json.js"

/** Host-authenticated binding; not a credential or authorization mechanism. */
export type HistoryIdentity = { ownerId: string; importId: string }
/** One host-converted record, in stable source order. */
export type HistoryRecord = { sourceId: string; entry: EntryDraft }
/** Stable mapping to the native immutable transcript entry (not a live submission). */
export type HistoryReceipt = { sourceId: string; digest: string; entryId: EntryId }
type State = {
	identity?: HistoryIdentity
	sealed: boolean
	receipts: HistoryReceipt[]
	batches: { offset: number; length: number; digest: string }[]
}
const History = defineDoc<State>({
	kind: "harness.history-import",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	/** Start unclaimed; a fork never inherits import authority. */
	initial: () => ({ sealed: false, receipts: [], batches: [] }),
	/** Bound replay work; this intentionally small primitive retains a full checkpoint. */
	checkpointWhen: () => true
})

/** Validate an opaque, bounded host identity. @param value Host-supplied identifier. */
function identifier(value: string): void {
	if (typeof value !== "string" || !value.trim() || value.length > 200) throw new Error("Invalid history identifier")
}
/** Hash canonical converted content outside the mutation line. @param value JSON payload. */
async function digest(value: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(canonicalJson(value))
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
/** Check immutable host binding. @param state Durable claim. @param identity Authorized host binding. */
function bound(state: Readonly<State> | undefined, identity: HistoryIdentity): asserts state is Readonly<State> {
	if (!state?.identity || state.identity.ownerId !== identity.ownerId || state.identity.importId !== identity.importId) throw new Error("History identity conflict")
}
/** Reject used/forked/task-owned targets and any out-of-band transcript mutation. All reads precede appends.
 * @param tx Native transaction. @param id Target. @param state Import checkpoint.
 */
async function pristine(tx: Tx, id: ConversationId, state: Readonly<State>): Promise<void> {
	const conversation = await tx.conversation(id)
	const tail = await tx.latestEntryId(id)
	const tasks = await tx.scanTasks({ conversationId: id }, 1)
	const live = await tx.doc(LiveDoc, id)
	const inbox = await tx.doc(InboxDoc, id)
	if (!conversation || conversation.parent || conversation.owner || tasks.items.length || live.run || live.compactions?.length || inbox.items.length || tail !== state.receipts.at(-1)?.entryId) throw new Error("History target is not fresh/idle or was modified")
}
/** Gate live admission in its OWN native commit, before submit(tx, draft) or any table writes.
 * Missing, unsealed, or differently bound imports fail closed. This is not a standalone preflight check.
 * @param tx Admission transaction. @param id Target. @param identity Host-authorized binding.
 */
export async function requireSealedHistory(tx: Tx, id: ConversationId, identity: HistoryIdentity): Promise<void> {
	const state = await tx.doc(History, id)
	bound(state, identity)
	if (!state.sealed) throw new Error("History import is not sealed")
}
/** Bind a passive, single-conversation import. Never resumes Pi, submits work, calls host callbacks, or invokes models.
 * @param engine Owning Pi harness. @param id Existing fresh ownerless target. @param identity Authenticated host binding.
 */
export function createHistoryImport(engine: Harness, id: ConversationId, identity: HistoryIdentity) {
	identifier(identity.ownerId)
	identifier(identity.importId)
	const binding = { ownerId: identity.ownerId, importId: identity.importId }
	return {
		/** Claim a fresh idle target, or reattach the same claim after an uncertain acknowledgment. @param context Cancellation. */
		async begin(context: Context = BACKGROUND_CONTEXT): Promise<void> {
			await engine.commit(async (tx) => {
				const state = await tx.doc(History, id)
				if (state.identity) {
					bound(state, binding)
					return
				}
				await pristine(tx, id, state)
				state.identity = binding
			}, context)
		},
		/** Append one atomic ordered batch and its mappings/checkpoint. Exact historical retries return original mappings.
		 * @param offset Number of previously imported records. @param records Stable converted source records (1–100).
		 * @param context Cancellation. Reuse the exact batch after any uncertain outcome.
		 */
		async batch(offset: number, records: readonly HistoryRecord[], context: Context = BACKGROUND_CONTEXT): Promise<HistoryReceipt[]> {
			if (!Number.isSafeInteger(offset) || offset < 0 || !records.length || records.length > 100) throw new Error("Invalid history batch")
			// Detach before the first await, including nested model/data values.
			const input = JSON.parse(canonicalJson(records)) as HistoryRecord[]
			const seen = new Set<string>()
			for (const record of input) {
				identifier(record.sourceId)
				if (seen.has(record.sourceId)) throw new Error("Duplicate history sourceId")
				seen.add(record.sourceId)
				// References into another transcript and caller-assigned Pi identities are deliberately unsupported.
				if (!record.entry || typeof record.entry.kind !== "string" || !record.entry.kind || Object.keys(record.entry).some((key) => !["kind", "data", "model"].includes(key))) throw new Error("Unsupported history entry fields")
			}
			const batchDigest = await digest(input)
			const hashes = await Promise.all(input.map((record) => digest(record.entry)))
			return engine.commit(async (tx) => {
				const state = await tx.doc(History, id)
				bound(state, binding)
				const previous = state.batches.find((batch) => batch.offset === offset)
				if (previous) {
					if (previous.digest !== batchDigest) throw new Error("History batch conflict")
					return state.receipts.slice(offset, offset + previous.length).map((receipt) => ({ ...receipt }))
				}
				if (state.sealed) throw new Error("History import is sealed")
				if (offset !== state.receipts.length || offset + input.length > 10000) throw new Error("History checkpoint conflict or capacity exceeded")
				if (state.receipts.some((receipt) => seen.has(receipt.sourceId))) throw new Error("History sourceId already imported")
				await pristine(tx, id, state)
				const receipts: HistoryReceipt[] = []
				// Only table writes from here onward. Multiple submit(tx, ...) calls would violate Pi 1.5.2's read/write barrier.
				for (let index = 0; index < input.length; index++) {
					const record = input[index]!
					const entry = await tx.appendEntry(id, record.entry)
					receipts.push({ sourceId: record.sourceId, digest: hashes[index]!, entryId: entry.id })
				}
				state.receipts.push(...receipts)
				state.batches.push({ offset, length: input.length, digest: batchDigest })
				return receipts
			}, context)
		},
		/** Seal exactly the expected record count; retry remains valid after live work. @param expectedCount Final source count. @param context Cancellation. */
		async seal(expectedCount: number, context: Context = BACKGROUND_CONTEXT): Promise<void> {
			await engine.commit(async (tx) => {
				const state = await tx.doc(History, id)
				bound(state, binding)
				if (expectedCount !== state.receipts.length) throw new Error("History seal count conflict")
				if (state.sealed) return
				await pristine(tx, id, state)
				state.sealed = true
			}, context)
		},
		/** Read detached progress/mappings for recovery; never use this snapshot as a live admission guard. @param context Cancellation. */
		async read(context: Context = BACKGROUND_CONTEXT) {
			const state = await engine.snapshot(History, id, context)
			bound(state, binding)
			return { sealed: state.sealed, count: state.receipts.length, receipts: state.receipts.map((receipt) => ({ ...receipt })) }
		}
	}
}
