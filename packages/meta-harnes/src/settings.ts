import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context"
import type { Models, ModelThinkingLevel } from "@earendil-works/pi-ai"
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai/models"
import { type AgentChange, AgentDoc, type CompactionSettings, type Conversation, configure, DEFAULT_COMPACTION_POLICY, LiveDoc, type ModelRef } from "@earendil-works/pi-durable"
import type { AgentHarness } from "./harness.js"
import { canonicalJson } from "./json.js"

export class SettingsConflict extends Error {
	/** A stale editor or busy conversation must reload rather than overwrite another state. */
	constructor() {
		super("Settings changed or work is active. Wait for idle and reload settings.")
		this.name = "SettingsConflict"
	}
}

/** Explicit app-facing settings; no provider endpoints, secrets, extension code or broader capabilities. */
export type ConversationSettingsChange = {
	model?: ModelRef
	thinkingLevel?: ModelThinkingLevel
	instructions?: string
	maxTurns?: number
	tools?: readonly string[]
	compaction?: { enabled: boolean; reserveTokens: number; keepRecentTokens: number }
}

/** Stable revision over the canonical native configuration, including changes made outside this facade. @param value Native agent document. */
async function revision(value: unknown) {
	const bytes = new TextEncoder().encode(canonicalJson(value ?? {}))
	return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("")
}

/** Reject unrecognized configuration fields rather than silently accepting auth or capability overrides. @param value Untrusted object. @param keys Exact permitted keys. */
function record(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
	if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !keys.includes(key))) throw new Error("Invalid settings fields")
}

/** Validate bounded integral controls. @param value Supplied number. @param min Minimum. @param max Maximum. */
function integer(value: unknown, min: number, max: number): asserts value is number {
	if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) throw new Error("Invalid settings range")
}

/** Project the documented native precedence for display only; execution remains Pi-owned. @param host Host policy. @param own Conversation policy. @param model Selected model. */
function compactionPolicy(host: CompactionSettings | undefined, own: CompactionSettings | undefined, model: ModelRef | undefined) {
	const key = model ? `${model.provider}/${model.modelId}` : ""
	const base = { ...DEFAULT_COMPACTION_POLICY, ...host }
	const hostModel = host?.modelOverrides?.[key]
	const ownModel = own?.modelOverrides?.[key]
	return {
		enabled: ownModel?.enabled ?? (own?.enabled === false ? false : (hostModel?.enabled ?? own?.enabled ?? base.enabled)),
		reserveTokens: ownModel?.reserveTokens ?? hostModel?.reserveTokens ?? own?.reserveTokens ?? base.reserveTokens,
		keepRecentTokens: ownModel?.keepRecentTokens ?? hostModel?.keepRecentTokens ?? own?.keepRecentTokens ?? base.keepRecentTokens
	}
}

/** Bind small settings controls to a host's existing runtime/model registry. @param harness Owning harness. @param models Host model collection. @param options Optional host capability restrictions, never browser-supplied. */
export function createConversationSettings(harness: AgentHarness, models: Models | (() => Models), options: { allowedProviders?: () => readonly string[]; allowedTools?: readonly string[]; maxTurnsCeiling?: number } = {}) {
	/** Resolve the same host-owned model collection used by native Pi. */
	const collection = () => (typeof models === "function" ? models() : models)
	const ceiling = options.maxTurnsCeiling ?? 64
	integer(ceiling, 1, 1000)
	/** List only configured models from the current host policy. */
	async function available() {
		const allowed = options.allowedProviders?.()
		return (await collection().getAvailable()).filter((model) => !allowed || allowed.includes(model.provider))
	}
	/** Resolve only tools in the selected installed extensions; never widen extension selection. @param conversation Scoped conversation. @param context Cancellation. */
	async function toolChoices(conversation: Conversation, context: Context) {
		const agent = await conversation.agent(context)
		const selected = new Set(agent.extensions.map((extension) => extension.name))
		// Re-enabling disabled tools requires an explicit host-owned capability list.
		const allowed = new Set(options.allowedTools ?? agent.tools.map((tool) => tool.name))
		return new Map(
			harness.registry
				.snapshot()
				.tools()
				.filter((item) => selected.has(item.extension.name) && allowed.has(item.tool.name))
				.map((item) => [item.tool.name, item.tool])
		)
	}
	return {
		/** Read settings, bounded model metadata and an explicitly approximate context estimate. @param conversation Host-authorized conversation. @param context Cancellation. */
		async read(conversation: Conversation, context: Context = BACKGROUND_CONTEXT) {
			const stored = await harness.engine.snapshot(AgentDoc, conversation.id, context)
			const version = await revision(stored)
			const agent = await conversation.agent(context)
			const choices = await available()
			const currentModel = agent.model ? collection().getModel(agent.model.provider, agent.model.modelId) : undefined
			const modelContext = await conversation.context(context)
			const live = await harness.engine.snapshot(LiveDoc, conversation.id, context)
			return {
				version,
				busy: Boolean(live?.run || live?.compactions?.length),
				current: { model: agent.model, thinkingLevel: agent.thinkingLevel, instructions: agent.instructions ?? "", maxTurns: agent.maxTurns ?? null, tools: agent.tools.map((tool) => tool.name), compaction: compactionPolicy(harness.settings()?.compaction, agent.compaction, agent.model) },
				models: choices.map((model) => ({ provider: model.provider, modelId: model.id, name: model.name, thinkingLevels: getSupportedThinkingLevels(model), contextWindow: model.contextWindow })),
				tools: Array.from((await toolChoices(conversation, context)).values(), (tool) => ({ name: tool.name, description: tool.description })),
				context: { estimatedTokens: Math.ceil(JSON.stringify(modelContext.messages).length / 4), contextWindow: currentModel?.contextWindow ?? null, estimateOnly: true },
				maxTurnsCeiling: ceiling
			}
		},
		/** Validate and atomically compare-and-set native settings, only while idle. @param conversation Host-authorized conversation. @param expectedVersion Revision returned by read. @param input Untrusted closed settings patch. @param context Cancellation. */
		async update(conversation: Conversation, expectedVersion: string, input: unknown, context: Context = BACKGROUND_CONTEXT) {
			if (typeof expectedVersion !== "string" || !/^[a-f0-9]{64}$/.test(expectedVersion)) throw new SettingsConflict()
			const patch: unknown = JSON.parse(canonicalJson(input))
			record(patch, ["model", "thinkingLevel", "instructions", "maxTurns", "tools", "compaction"])
			const agent = await conversation.agent(context)
			const change: { -readonly [K in keyof AgentChange]: AgentChange[K] } = {}
			if (patch.model !== undefined) {
				record(patch.model, ["provider", "modelId"])
				if (typeof patch.model.provider !== "string" || typeof patch.model.modelId !== "string") throw new Error("Invalid model")
				change.model = { provider: patch.model.provider, modelId: patch.model.modelId }
			}
			const chosen = change.model ?? agent.model
			const model = (await available()).find((model) => model.provider === chosen?.provider && model.id === chosen.modelId)
			if (!model) throw new Error("Model is unavailable or disallowed")
			const thinking = patch.thinkingLevel ?? agent.thinkingLevel
			if (typeof thinking !== "string" || !getSupportedThinkingLevels(model).includes(thinking as ModelThinkingLevel)) throw new Error("Unsupported reasoning level")
			if (patch.thinkingLevel !== undefined) change.thinkingLevel = thinking as ModelThinkingLevel
			if (patch.instructions !== undefined) {
				if (typeof patch.instructions !== "string" || patch.instructions.length > 16000) throw new Error("Invalid instructions")
				change.instructions = patch.instructions
			}
			if (patch.maxTurns !== undefined) {
				integer(patch.maxTurns, 1, ceiling)
				change.maxTurns = patch.maxTurns
			}
			if (patch.tools !== undefined) {
				if (!Array.isArray(patch.tools) || patch.tools.length > 128 || new Set(patch.tools).size !== patch.tools.length || patch.tools.some((tool) => typeof tool !== "string")) throw new Error("Invalid tools")
				const tools = await toolChoices(conversation, context)
				change.tools = patch.tools.map((name) => {
					const tool = tools.get(name)
					if (!tool) throw new Error("Tool is outside the host capability set")
					return tool
				})
			}
			if (patch.compaction !== undefined) {
				record(patch.compaction, ["enabled", "reserveTokens", "keepRecentTokens"])
				const { enabled, reserveTokens, keepRecentTokens } = patch.compaction
				if (typeof enabled !== "boolean") throw new Error("Invalid compaction policy")
				integer(reserveTokens, 128, model.contextWindow - 1)
				integer(keepRecentTokens, 0, model.contextWindow - reserveTokens)
				change.compaction = { enabled, reserveTokens, keepRecentTokens, backgroundTokens: 0 }
			}
			await harness.beforeWork()
			await harness.engine.commit(async (tx) => {
				const stored = await tx.doc(AgentDoc, conversation.id)
				const live = await tx.doc(LiveDoc, conversation.id)
				if ((await revision(stored)) !== expectedVersion || live.run || live.compactions?.length) throw new SettingsConflict()
				await configure(tx, conversation.id, change)
			}, context)
			return this.read(conversation, context)
		}
	}
}
