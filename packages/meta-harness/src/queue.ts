import type { Context } from "@earendil-works/chord/context"
import { type JsonObject, type ConversationId, defineDocFamily, type Harness, type SubmissionId } from "@earendil-works/pi-durable"
import { canonicalJson } from "./json.js"

/** A per-owner FIFO for short admission/control commands. Never wait for inference inside this line. */
export function createCommandQueue() {
	let tail = Promise.resolve()
	/** Return errors to the individual caller without poisoning subsequent commands.
	 * @param command - One host mutation, including its durable acceptance.
	 */
	return function run<T>(command: () => Promise<T>): Promise<T> {
		const next = tail.then(command)
		tail = next.then(
			() => undefined,
			() => undefined
		)
		return next
	}
}

/** Compare exact JSON payloads independently of object key order, including on ambiguous retries.
 * @param payload - JSON fields that are immutable across retries.
 */
export async function requestDigest(payload: unknown): Promise<string> {
	const bytes = new TextEncoder().encode(canonicalJson(payload))
	const hash = await crypto.subtle.digest("SHA-256", bytes)
	return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** Cold per-request receipts. Retire large terminal records from active state in the same Pi commit.
 * @param kind - App-unique document kind with stable value shape.
 */
export function receiptArchive<T extends JsonObject>(kind: string) {
	return defineDocFamily<{ receipt?: T }, null>({
		family: true,
		kind,
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({}),
		checkpointWhen: () => true
	})
}

/** Resolve the race between a queued cancellation/promotion and actual placement. Missing receipts
 * require repair, never authorize a replacement.
 * @param engine - Host's Pi owner, with recovery armed.
 * @param conversation - Authorized conversation scope.
 * @param id - Existing native submission being withdrawn.
 * @param context - Cancellation for the command.
 */
export async function withdrawQueued(engine: Harness, conversation: ConversationId, id: SubmissionId, context: Context): Promise<"placed" | "withdrawn"> {
	const outcome = await engine.abortSubmission(id, context, conversation)
	if (outcome === "not_found") throw new Error("Missing scoped queue receipt")
	if (outcome === "already_placed") return "placed"
	if (outcome === "aborted") return "withdrawn"
	const status = await (await engine.submission(id, context))?.status(context)
	if (!status) throw new Error("Missing settled queue receipt")
	return status.entry === undefined ? "withdrawn" : "placed"
}

export interface QueueRecovery<T> {
	/** Host-owned source identities in acceptance order, paged as needed. */
	readonly source: AsyncIterable<string> | Iterable<string>
	/** IDs already admitted or cancelled in the same durable owner. */
	readonly known: ReadonlySet<string>
	/** Read-only hydration, safe to run concurrently. */
	readonly load: (id: string) => Promise<T>
	/** One idempotent durable admission. Do not start or await a model here. */
	readonly admit: (intent: T) => Promise<unknown>
	readonly concurrency?: number
	readonly signal?: AbortSignal
}

/** Repair a paged outbox in order, skipping known attachments before hydration. A failed read or
 * write stops placement at that position. The owner resumes once after successful recovery.
 * @param options - Scoped source, receipt snapshot, bounded read concurrency and ordered writer.
 */
export async function recoverQueue<T>(options: QueueRecovery<T>) {
	const { concurrency = 4, signal } = options
	if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new RangeError("Expected 1–32 concurrent queue reads")
	const known = new Set(options.known)
	const batch: string[] = []
	let admitted = 0,
		skipped = 0
	/** Drain the successful prefix only, including when a later read failed first. */
	async function drain() {
		const results = await Promise.allSettled(batch.map(async (id) => options.load(id)))
		for (const result of results) {
			signal?.throwIfAborted()
			if (result.status === "rejected") throw result.reason
			await options.admit(result.value)
			admitted++
		}
		batch.length = 0
	}
	signal?.throwIfAborted()
	for await (const id of options.source) {
		signal?.throwIfAborted()
		if (known.has(id)) {
			skipped++
			continue
		}
		known.add(id)
		batch.push(id)
		if (batch.length === concurrency) await drain()
	}
	if (batch.length) await drain()
	return { admitted, skipped }
}
