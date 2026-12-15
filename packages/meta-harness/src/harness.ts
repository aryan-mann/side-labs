import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context"
import {
	type AgentChange,
	type Conversation,
	type ConversationId,
	type ConversationWindow,
	createRegistry,
	type ConversationInit,
	type Registry,
	type EntryDraft,
	type Extension,
	Harness,
	type HarnessOptions,
	type Storage,
	type Tx,
	type SubmissionId,
	type UserInput
} from "@earendil-works/pi-durable"
import type { StorageProvider } from "./storage.js"
import { admit, type AdmissionHooks, prepareRequest, type RequestDraft } from "./admission.js"
import { createQueueControls, type QueueOptions, type StopOptions } from "./controls.js"

/** Host composition. No providers, filesystem tools, or application authority are installed implicitly. */
export type AgentHarnessOptions = Omit<HarnessOptions, "registry"> & AdmissionHooks & {
	/** An already composed host registry, mutually exclusive with initial extensions. */
	readonly registry?: Registry
	readonly isDraft?: QueueOptions["isDraft"]
	readonly agent: AgentChange
	readonly extensions?: readonly Extension[]
	/** Platform durability fence, invoked before every wrapper operation that can start work. */
	readonly beforeWork?: () => Promise<void>
}

/** Small application-facing layer; pi-durable remains the sole transcript/task/state owner. */
export class AgentHarness {
	readonly engine: Harness
	readonly registry: Registry
	private readonly options: AgentHarnessOptions

	/** Bind an opened engine to its host composition. @param engine Underlying durable engine. @param registry Host registry. @param options Host configuration. */
	private constructor(engine: Harness, registry: Registry, options: AgentHarnessOptions) {
		this.engine = engine
		this.registry = registry
		this.options = options
	}

	/**
	 * Open paused so the host can bind extensions before resume or admission.
	 * @param storage - A fresh exclusive Pi store or a reusable factory. Ownership transfers on entry.
	 * @param options - Host models, tools, settings and recovery policy.
	 * @param context - Cancellation for acquisition and engine startup.
	 */
	static async open(storage: Storage | StorageProvider, options: AgentHarnessOptions, context: Context = BACKGROUND_CONTEXT): Promise<AgentHarness> {
		let owned = typeof storage === "function" ? undefined : storage
		try {
			context.abortSignal?.throwIfAborted()
			if (options.registry && options.extensions?.length) throw new Error("Supply a registry or initial extensions, not both")
			const registry = options.registry ?? createRegistry()
			const names = new Set<string>()
			for (const extension of options.extensions ?? []) {
				if (names.has(extension.name)) throw new Error("Duplicate extension: " + extension.name)
				names.add(extension.name)
				registry.install(extension)
			}
			const { agent: _agent, extensions: _extensions, beforeWork: _beforeWork, beforeAdmission: _before, onAdmitted: _after, isDraft: _draft, ...runtime } = options
			owned = typeof storage === "function" ? await storage(context) : storage
			const engine = await Harness.open(owned, { ...runtime, registry }, context)
			return new AgentHarness(engine, registry, options)
		} catch (error) {
			// Pi can close the store itself on late startup failure. Cleanup must survive cancellation.
			if (owned) await owned.close(BACKGROUND_CONTEXT).catch(() => undefined)
			throw error
		}
	}

	/** Read host settings for truthful control/status projection; native Pi remains their execution owner. */
	settings() {
		return typeof this.options.settings === "function" ? this.options.settings() : this.options.settings
	}

	/** Arm host recovery before a mutation. Also usable for deliberate low-level engine operations. */
	async beforeWork(): Promise<void> {
		await this.options.beforeWork?.()
	}

	/** Host policy shared by plain submissions and queue controls. */
	get admission(): QueueOptions {
		const { beforeAdmission, onAdmitted, isDraft, beforeWork } = this.options
		return { beforeAdmission, onAdmitted, isDraft, beforeWork }
	}

	/** Reopen the canonical main conversation; defaults apply only on first creation. @param context Cancellation of this operation. @param init First creation transaction. */
	async root(context: Context = BACKGROUND_CONTEXT, init?: ConversationInit): Promise<AgentConversation> {
		await this.beforeWork()
		return new AgentConversation(this, await this.engine.root(context, { agent: this.options.agent, init }))
	}

	/** Resolve an existing conversation, never silently create it. @param id Session-local conversation ID. @param context Cancellation of this read. */
	async conversation(id: ConversationId, context: Context = BACKGROUND_CONTEXT): Promise<AgentConversation | undefined> {
		const conversation = await this.engine.conversation(id, context)
		return conversation ? new AgentConversation(this, conversation) : undefined
	}

	/** Create an independent conversation with host defaults. @param agent Explicit overrides and optional transaction initializer. @param context Cancellation of creation. */
	async createConversation({ init, ...agent }: AgentChange & { init?: ConversationInit } = {}, context: Context = BACKGROUND_CONTEXT): Promise<AgentConversation> {
		await this.beforeWork()
		return new AgentConversation(this, await this.engine.createConversation({ ownership: { kind: "ownerless" }, init, agent: { ...this.options.agent, ...agent } }, context))
	}

	/** Resume interrupted work only after the platform recovery wake is armed. */
	async resume(): Promise<void> {
		await this.beforeWork()
		this.engine.resume()
	}

	/** Replace or install trusted host code. Reinstall the same code when reopening storage. @param extension Named pi-durable extension. */
	async install(extension: Extension): Promise<void> {
		await this.beforeWork()
		this.registry.install(extension)
	}

	/** Remove one installed extension under the host reload barrier. @param extension The exact instance being retired. */
	async uninstall(extension: Extension): Promise<void> {
		await this.beforeWork()
		if (this.registry.snapshot().extension(extension.name) !== extension) throw new Error("Extension is no longer installed")
		this.registry.uninstall(extension)
	}

	/** Gracefully close, preserving unfinished work for reopen, not cancelling it. @param context Cancellation of closing. */
	close(context: Context = BACKGROUND_CONTEXT) {
		return this.engine.close(context)
	}
}

/** Commands retain upstream submission receipts instead of inventing another message identity. */
export class AgentConversation {
	readonly raw: Conversation
	readonly harness: AgentHarness

	/** Wrap one stateless durable conversation handle. @param harness Host session. @param raw Underlying conversation. */
	constructor(harness: AgentHarness, raw: Conversation) {
		this.harness = harness
		this.raw = raw
	}
	/** Session-local stable conversation identifier. */
	get id(): ConversationId {
		return this.raw.id
	}

	/** Optional native queue controls. */
	get queue() {
		return createQueueControls(this.harness.engine, this.raw, this.harness.admission)
	}

	/** Start immediately only when idle; busy input is rejected rather than silently queued. @param content User content. @param requestId Stable retry identity. @param context Admission cancellation. */
	async send(content: UserInput, requestId: string, context: Context = BACKGROUND_CONTEXT) {
		return this.submit({ type: "input", content, requestId, whenBusy: "reject" }, context)
	}

	/** Join the active run at the next boundary; reject when idle. @param content Steering instruction. @param requestId Stable retry identity. @param context Admission cancellation. */
	async steer(content: UserInput, requestId: string, context: Context = BACKGROUND_CONTEXT) {
		return this.submit({ type: "input", content, requestId, whenBusy: "steer", whenIdle: "reject" }, context)
	}

	/** Queue for the next run; starts now when idle. @param content Follow-up input. @param requestId Stable retry identity. @param context Admission cancellation. */
	async enqueue(content: UserInput, requestId: string, context: Context = BACKGROUND_CONTEXT) {
		return this.submit({ type: "input", content, requestId, whenBusy: "followUp" }, context)
	}

	/** Append a passive entry without invoking a model; model-bearing entries wait for a safe boundary. @param entry Explicit transcript entry. @param requestId Stable retry identity. @param context Admission cancellation. */
	async append(entry: EntryDraft, requestId: string, context: Context = BACKGROUND_CONTEXT) {
		return this.submit({ type: "write", entry, requestId }, context)
	}

	/** Withdraw a queued item, scoped to this conversation; placed input cannot be removed. @param id Submission receipt ID. @param context Cancellation. */
	async withdraw(id: SubmissionId, context: Context = BACKGROUND_CONTEXT) {
		await this.harness.beforeWork()
		return this.harness.engine.abortSubmission(id, context, this.id)
	}

	/** Resume a failed/stopped context without inventing a new user message. @param requestId Stable retry identity. @param context Admission cancellation. */
	async continue(requestId: string, context: Context = BACKGROUND_CONTEXT) {
		return this.submit({ type: "continue", requestId }, context)
	}

	/** Default Pi abort clears inputs. Explicit queue policies can target one run.
	 * @param options Queue policy or native cancellation context. @param context Wait cancellation with an explicit policy.
	 */
	async stop(options: StopOptions | Context = BACKGROUND_CONTEXT, context: Context = BACKGROUND_CONTEXT) {
		if ("queue" in options) return this.queue.stop(options, context)
		await this.harness.beforeWork()
		return this.raw.abort(options)
	}

	/** Start explicit compaction; returns its task ID, not a false claim that placement completed. @param instructions Summary priorities. @param context Admission cancellation. */
	async compact(instructions?: string, context: Context = BACKGROUND_CONTEXT) {
		await this.harness.beforeWork()
		return this.raw.compact(instructions, context)
	}

	/** Admit in a host-owned commit before table writes. Call beforeWork before entering the commit.
	 * @param tx Native transaction for this chat. @param draft Immutable request identity and payload.
	 */
	async submitIn(tx: Tx, draft: RequestDraft) {
		return admit(tx, this.raw, await prepareRequest(draft), this.harness.admission)
	}

	/** Admit input and its payload fingerprint atomically. @param draft Exact intended submission. @param context Admission cancellation. */
	async submit(draft: RequestDraft, context: Context = BACKGROUND_CONTEXT) {
		const request = await prepareRequest(draft)
		await this.harness.beforeWork()
		const id = await this.raw.commit(tx => admit(tx, this.raw, request, this.harness.admission), context)
		this.harness.engine.resume()
		const submission = await this.harness.engine.submission(id, context)
		if (!submission) throw new Error("Admitted submission is missing")
		return submission
	}

	/** Snapshot plus ordered committed changes. Reconnect with a new watch; do not treat changes as a durable event log. @param context Watch lifetime cancellation. @param window Transcript paging bounds. */
	watch(context: Context = BACKGROUND_CONTEXT, window?: ConversationWindow) {
		return this.raw.watch(context, window)
	}
}
