import type { Context } from "@earendil-works/chord/context"
import { type Conversation, type ConversationId, defineDoc, defineExtension, defineTask, type Harness, hook, type TaskId, type ToolRegistration, ToolTask } from "@earendil-works/pi-durable"

import { approvalFingerprint } from "./operations.js"
import { receiptArchive } from "./queue.js"
const Archived = receiptArchive<Approval>("harness.past-approval")
export type ApprovalDecision = "allow-once" | "deny"
export type Approval = {
	id: string
	conversationId: ConversationId
	toolTaskId: TaskId
	waitTaskId: TaskId<null>
	tool: string
	fingerprint: string
	/** Host-redacted text only. Never copy arguments here. */
	summary: string
	expiresAt: number
	status: "pending" | ApprovalDecision | "expired" | "cancelled"
}
export const ApprovalsDoc = defineDoc<{ items: Approval[] }>({
	kind: "harness.approvals",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true,
})

type Identity = { name: string; conversationId: ConversationId; taskId: TaskId }
type Prompt = { summary: string; ttlMs: number; revision?: string }
type Policy = (call: Identity, context: Context) => Prompt | undefined | Promise<Prompt | undefined>
export type Authorization =
	| { kind: "deny" }
	| { kind: "allow"; revision: string }
	| { kind: "ask"; revision: string; summary: string; ttlMs: number }
export type AuthorizationPhase = "initial" | "after-approval" | "execution"
export type Authorize = (call: Identity & { args: unknown }, phase: AuthorizationPhase, context: Context) => Authorization | Promise<Authorization>
type Memo = { fingerprint: string; summary?: string; expiresAt?: number }
const policyKey = "harness.approvals.policy"

/** Keep the lightweight name-based approval policy independent of execution authorization.
 * @param options Redacted prompt policy and optional epoch clock.
 */
export function createApprovals(options: { policy: Policy; now?: () => number }) {
	const { extension, bind } = approvalService(options)
	return { extension, bind }
}

/** Install forTools last, after all argument rewrites. Recompose when tool names change.
 * @param options Host authorization, including a stable revision for the actual principal and implementation.
 */
export function createToolPermissions(options: { authorize: Authorize; now?: () => number }) {
	const { forTools, bind } = approvalService(options)
	return { forTools, bind }
}

/** Reuse one durable decision workflow for both policy styles.
 * @param options Trusted host policy and optional epoch clock.
 */
function approvalService(options: { now?: () => number } & ({ policy: Policy } | { authorize: Authorize })) {
	const now = options.now ?? Date.now
	let bound: { engine: Harness; beforeWork: () => Promise<void>; closed: boolean } | undefined
	const waiter = defineTask<{ id: string; expiresAt: number }, { phase: "sleep" } | { phase: "expire" }, null>({
		name: "harness.approval-wait",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: (t, r, ctx) => r.sleepUntil(t.input.expiresAt, { phase: "expire" }, ctx),
			expire: (t, r, ctx) =>
				r.commit(async (tx) => {
					const item = (await tx.doc(ApprovalsDoc, r.conversationId)).items.find((x) => x.id === t.input.id)
					if (item?.status === "pending") item.status = "expired"
					return { status: "terminal", outcome: { status: "completed", result: null } }
				}, ctx),
		},
		// A decision aborts only this sleeper to wake the hook; Stop cascades here as well.
		abort: (t, r, ctx) =>
			r.commit(async (tx) => {
				const item = (await tx.doc(ApprovalsDoc, r.conversationId)).items.find((x) => x.id === t.input.id)
				if (item?.status === "pending") item.status = "cancelled"
				return { status: "terminal", outcome: { status: "aborted" } }
			}, ctx),
	})
	/** Evaluate using a detached argument copy. Do not leak policy errors or raw inputs into diagnostics.
	 * @param identity Native ownership. @param args Prepared payload. @param phase Decision boundary. @param ctx Cancellation.
	 */
	async function evaluate(identity: Identity, args: unknown, phase: AuthorizationPhase, ctx: Context) {
		const { name, conversationId, taskId } = identity
		let choice: Prompt | undefined
		let revision: string | undefined
		try {
			if ("authorize" in options) {
				const decision = await options.authorize({ ...identity, args: structuredClone(args) }, phase, ctx)
				if ((decision?.kind !== "allow" && decision?.kind !== "ask") || typeof decision.revision !== "string" || !decision.revision.trim()) throw new Error()
				choice = decision.kind === "ask" ? decision : undefined
				revision = decision.revision
			} else {
				choice = await options.policy({ ...identity }, ctx)
				revision = choice?.revision
			}
		} catch {
			throw new Error("Host denied this tool call")
		}
		const fingerprint = await approvalFingerprint([conversationId, taskId, revision ?? null], { name, arguments: args })
		return { choice, fingerprint }
	}

	/** A replay-safe tool can restart after beforeTool. Verify the memo at the execution boundary too.
	 * @param tool Fully composed registration.
	 */
	function guard(tool: ToolRegistration): ToolRegistration {
		return {
			...tool,
			/** Check current authority on every attempted execution. @param args Validated arguments. @param api Native task. @param ctx Cancellation. */
			async execute(args, api, ctx) {
				const { conversationId, taskId } = api
				const memo = await api.memo<Memo | null>(policyKey, ctx)
				if (!bound || bound.closed || !memo) throw new Error("Missing authorization")
				if (memo.expiresAt !== undefined) {
					const approvals = await bound.engine.snapshot(ApprovalsDoc, conversationId, ctx)
					const receipt = approvals?.items.find(row => row.toolTaskId === taskId)
					if (receipt?.status !== "allow-once" || receipt.fingerprint !== memo.fingerprint) throw new Error("Missing tool approval")
				}
				const fresh = await evaluate({ name: tool.name, conversationId, taskId }, args, "execution", ctx)
				ctx.abortSignal?.throwIfAborted()
				if (fresh.fingerprint !== memo.fingerprint || fresh.choice?.summary !== memo.summary ||
					Boolean(fresh.choice) !== (memo.expiresAt !== undefined) || (memo.expiresAt !== undefined && now() >= memo.expiresAt)) {
					throw new Error("Tool authorization changed or expired")
				}
				return tool.execute(args, api, ctx)
			},
		}
	}

	const extension = defineExtension({
		name: "harness.approvals",
		tasks: [waiter],
		hooks: [
			hook(ToolTask, {
				/** Bind the first decision to the native tool task. @param call Prepared invocation. @param api Task API. @param ctx Cancellation. */
				async beforeTool(call, api, ctx) {
					if (!bound || bound.closed) return { block: "Approval service is not bound" }
					const { engine, beforeWork } = bound
					const id = `approval:${api.conversationId}:${api.taskId}`
					const identity = { name: call.name, conversationId: api.conversationId, taskId: api.taskId }
					const { choice, fingerprint } = await evaluate(identity, call.arguments, "initial", ctx)
					let policy = await api.memo<Memo | null>(policyKey, ctx)
					if (policy === undefined) {
						if (
							choice &&
							(typeof choice.summary !== "string" ||
								!choice.summary.trim() ||
								choice.summary.length > 500 ||
								!Number.isSafeInteger(choice.ttlMs) ||
								choice.ttlMs < 1 ||
								choice.ttlMs > 86_400_000)
						)
							throw new Error("Invalid approval policy")
						const expiresAt = choice ? now() + choice.ttlMs : undefined
						if (expiresAt !== undefined && (!Number.isSafeInteger(expiresAt) || expiresAt < 0)) throw new Error("Invalid approval clock")
						policy = await api.memo<Memo | null>(policyKey, choice
							? { summary: choice.summary, expiresAt: expiresAt!, fingerprint }
							: "authorize" in options ? { fingerprint } : null, ctx)
					}
					if (policy === null) return choice || "authorize" in options ? { block: "Approval policy changed" } : undefined
					if (policy.fingerprint !== fingerprint || policy.summary !== choice?.summary) return { block: "Approval changed" }
					if (!choice && policy.expiresAt === undefined) return
					if (!choice || !policy.summary || policy.expiresAt === undefined) return { block: "Approval changed" }
					const frozenPolicy = { summary: policy.summary, expiresAt: policy.expiresAt }
					await beforeWork()
					const receipt = await engine.commit(async (tx) => {
						const owner = await tx.task(api.taskId)
						if (!owner || owner.conversationId !== api.conversationId || owner.state.status === "terminal" || owner.abortRequested) throw new Error("Approval owner is inactive")
						const doc = await tx.doc(ApprovalsDoc, api.conversationId)
						const prior = doc.items.find((x) => x.id === id)
						if (prior) return { ...prior }
						if (doc.items.length >= 128) {
							for (const old of [...doc.items]) {
								if (old.status === "pending" || (await tx.task(old.toolTaskId))?.state.status !== "terminal") continue
								;(await tx.doc(Archived, api.conversationId, old.id, null)).receipt = { ...old }
								doc.items.splice(
									doc.items.findIndex((x) => x.id === old.id),
									1,
								)
							}
						}
						if (doc.items.length >= 1000) throw new Error("Approval retention limit reached")
						const waitTaskId = await tx.createTask(
							waiter,
							{ id, expiresAt: frozenPolicy.expiresAt },
							{ conversationId: api.conversationId, ownership: { kind: "task", taskId: api.taskId } },
						)
						const item: Approval = {
							id,
							fingerprint,
							conversationId: api.conversationId,
							toolTaskId: api.taskId,
							waitTaskId,
							tool: call.name,
							summary: frozenPolicy.summary,
							expiresAt: frozenPolicy.expiresAt,
							status: "pending",
						}
						doc.items.push(item)
						return item
					}, ctx)
					// Reconcile a crash between the decision commit and its wake, without polling.
					if (receipt.status !== "pending") await engine.abortTask(receipt.waitTaskId, ctx)
					await engine.waitForTask(receipt.waitTaskId, ctx)
					ctx.abortSignal?.throwIfAborted()
					const item = (await engine.snapshot(ApprovalsDoc, api.conversationId, ctx))?.items.find((x) => x.id === id)
					const fresh = await evaluate(identity, call.arguments, "after-approval", ctx)
					return item?.status === "allow-once" && item.expiresAt > now() && fresh.choice?.summary === item.summary && fresh.fingerprint === item.fingerprint
						? undefined
						: { block: "Tool approval denied, expired or cancelled" }
				},
			}),
		],
	})
	return {
		extension,
		/** Rebuild the guard from a complete trusted catalog, including nested tools. @param tools All current tools. */
		forTools(tools: readonly ToolRegistration[]) {
			const names = new Set(tools.map(tool => tool.name))
			return defineExtension({
				...extension,
				wraps: [...names].map(tool => ({ tool, wrap: guard })),
				hooks: [
					hook(ToolTask, {
						/** Fail closed on a stale catalog. @param call Prepared invocation. */
						beforeTool(call) {
							if (!names.has(call.name)) return { block: "Unregistered tool" }
						},
					}),
					...(extension.hooks ?? []),
				],
			})
		},
		/** Bind this factory to one open engine before recovery or new work. @param engine Owning runtime. @param beforeWork Host durability fence. */
		bind(engine: Harness, beforeWork: () => Promise<void> = async () => undefined) {
			if (bound && bound.engine !== engine && !bound.closed) throw new Error("Approval service already bound")
			const binding = { engine, beforeWork, closed: false }
			bound = binding
			void engine.closed.then(() => {
				binding.closed = true
			})
			return {
				/** Read host-redacted receipts; raw tool arguments remain solely in native Pi storage. @param conversation Authorized conversation. @param context Cancellation. */
				async list(conversation: Conversation, context: Context): Promise<readonly Approval[]> {
					return (await engine.snapshot(ApprovalsDoc, conversation.id, context))?.items ?? []
				},
				/** Persist a scoped decision before waking its waiting tool. @param conversation Authorized conversation. @param approvalId Durable receipt. @param decision Explicit user decision. @param context Cancellation. */
				async decide(conversation: Conversation, approvalId: string, decision: ApprovalDecision, context: Context): Promise<void> {
					if (decision !== "allow-once" && decision !== "deny") throw new Error("Invalid approval decision")
					await beforeWork()
					const result = await engine.commit(async (tx) => {
						const doc = await tx.doc(ApprovalsDoc, conversation.id)
						const item = doc.items.find((x) => x.id === approvalId && x.conversationId === conversation.id)
						if (!item) {
							const archived = (await tx.doc(Archived, conversation.id, approvalId, null)).receipt
							if (!archived) throw new Error("Unknown approval in conversation")
							if (archived.status !== decision) throw new Error("Approval decision conflict")
							return { id: archived.waitTaskId, accepted: true, retired: true }
						}
						const owner = await tx.task(item.toolTaskId)
						if (item.status === decision) return { id: item.waitTaskId, accepted: true }
						if (item.status !== "pending") throw new Error("Approval decision conflict")
						if (!owner || owner.abortRequested || owner.state.status === "terminal" || owner.state.status === "completing") item.status = "cancelled"
						else if (now() >= item.expiresAt) item.status = "expired"
						else item.status = decision
						return { id: item.waitTaskId, accepted: item.status === decision }
					}, context)
					if (!("retired" in result)) await engine.abortTask(result.id, context)
					if (!result.accepted) throw new Error("Approval expired or cancelled")
				},
			}
		},
	}
}
