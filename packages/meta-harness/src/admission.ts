import { type Conversation, type ConversationId, defineDocFamily, type SubmissionDraft, type SubmissionId, type Tx } from "@earendil-works/pi-durable"
import { requestDigest } from "./queue.js"

export type RequestDraft = SubmissionDraft & { requestId: string }
type Admission = { conversationId: ConversationId; draft: RequestDraft }
export interface AdmissionHooks {
	/** Validate a new request before placement. Read only through tx. @param tx Native commit. @param request Detached input. */
	beforeAdmission?(tx: Tx, request: Admission): void | Promise<void>
	/** Record application receipts after placement. @param tx Native commit. @param request Detached input and receipt. */
	onAdmitted?(tx: Tx, request: Admission & { submissionId: SubmissionId }): void | Promise<void>
}

const Requests = defineDocFamily<{ digest?: string }, null>({
	family: true,
	kind: "harness.request",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => true
})

/** Detach mutable input and bind it to the command before placement. @param draft Exact native input. @param command Optional queue operation bound to this key. */
export async function prepareRequest(draft: RequestDraft, command?: unknown) {
	const input = structuredClone(draft)
	const key = input.requestId
	if (typeof key !== "string" || !key.trim() || key.length > 200) throw new Error("requestId must contain 1–200 characters")
	if (key.startsWith("harness.schedule:")) throw new Error("Reserved requestId namespace")
	return { input, digest: await requestDigest(command === undefined ? input : { input, command }) }
}

type Request = Awaited<ReturnType<typeof prepareRequest>>

/** Check identity before interrupting any active run, and again on placement.
 * @param tx Current conversation commit. @param id Scoped chat. @param request Prepared command.
 */
export async function priorRequest(tx: Tx, id: ConversationId, request: Request) {
	const key = request.input.requestId
	const prior = await tx.submissionByRequest(id, key)
	if (prior === undefined) return
	const receipt = await tx.doc(Requests, id, key, null)
	if (receipt.digest !== request.digest) throw new Error("requestId already used for a different payload")
	return prior.id
}

/** Place once, with app checks and writes on the same transaction. A failed hook rolls back all changes.
 * @param tx Native commit before any table writes. @param chat Scoped handle. @param request Detached payload.
 * @param hooks Trusted host callbacks. @param place Optional queue placement inside the commit.
 */
export async function admit(tx: Tx, chat: Conversation, request: Request, hooks: AdmissionHooks, place?: () => Promise<SubmissionId>) {
	const prior = await priorRequest(tx, chat.id, request)
	if (prior !== undefined) return prior
	const { input, digest } = request
	const receipt = await tx.doc(Requests, chat.id, input.requestId, null)
	if (hooks.beforeAdmission) await hooks.beforeAdmission(tx, { conversationId: chat.id, draft: structuredClone(input) })
	const submissionId = await (place ? place() : chat.submit(tx, input))
	receipt.digest = digest
	if (hooks.onAdmitted) await hooks.onAdmitted(tx, { conversationId: chat.id, draft: structuredClone(input), submissionId })
	return submissionId
}
