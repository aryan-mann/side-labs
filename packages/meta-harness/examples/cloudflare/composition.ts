import { createModels } from "@earendil-works/pi-ai/models"
import { type FauxResponseFactory, fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux"
import { defineDoc, defineExtension, type HarnessOptions, type ModelRef, section } from "@earendil-works/pi-durable"
import { obj, str } from "@earendil-works/pi-schema"
import { type AgentHarness, type AgentHarnessOptions, createApprovals, createRunLimits, defineHostTool } from "@side-labs/meta-harness"

const Notes = defineDoc<{ items: { id: number; text: string }[] }>({
	kind: "example.notes",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ items: [] }),
	checkpointWhen: () => true
})

/** App-supplied example tools: no shell, filesystem, network or host data access. */
export function exampleTools() {
	const clock = defineHostTool(
		{
			name: "clock",
			description: "Read the current UTC time",
			parameters: obj({}),
			replay: "safe",
			/** Return host time. @param _args Empty input. @param api Invocation clock. */
			async execute(_args, api) {
				return { output: [{ type: "text", text: new Date(api.now()).toISOString() }] }
			}
		},
		() => ({ allow: true })
	)
	const remember = defineHostTool(
		{
			name: "remember",
			description: "Save a short note in this example conversation",
			parameters: obj({ text: str({ maxLength: 4000 }) }),
			replay: "safe",
			/** Save once per durable tool task. @param args Note text. @param api Durable commit capability. @param context Cancellation. */
			async execute(args, api, context) {
				await api.commit(async (tx) => {
					const notes = await tx.doc(Notes, api.conversationId)
					if (notes.items.some((item) => item.id === api.taskId)) return
					if (notes.items.length >= 100) throw new Error("Example note limit reached")
					notes.items.push({ id: api.taskId, text: args.text })
				}, context)
				return { output: [{ type: "text", text: "Saved in this conversation." }] }
			}
		},
		() => ({ allow: true })
	)
	const recall = defineHostTool(
		{
			name: "recall",
			description: "Read notes saved in this example conversation",
			parameters: obj({}),
			replay: "safe",
			/** Read canonical notes. @param _args Empty input. @param api Document read capability. @param context Cancellation. */
			async execute(_args, api, context) {
				const notes = await api.snapshot(Notes, api.conversationId, context)
				return { output: [{ type: "text", text: notes?.items.map((item) => item.text).join("\n") || "No saved notes." }] }
			}
		},
		() => ({ allow: true })
	)
	return defineExtension({
		name: "example.tools",
		tools: [clock, remember, recall],
		sections: [section("purpose", () => "You are a concise assistant in an isolated harness example. Use the supplied tools when useful. Never claim to have scheduled work unless a scheduling tool exists and succeeds.", { tag: false })]
	})
}

/** Deterministic demonstration, deliberately labelled as not a live AI model. */
export function demoModels() {
	const faux = fauxProvider({ tokensPerSecond: 120 })
	const models = createModels()
	models.setProvider(faux.provider)
	/** Route a few explicit demo commands through genuine durable tool execution. @param transcript Current model context. */
	const respond: FauxResponseFactory = (transcript) => {
		faux.appendResponses([respond])
		const last = transcript.messages.at(-1)
		if (last?.role === "toolResult")
			return fauxAssistantMessage(
				last.content
					.filter((part) => part.type === "text")
					.map((part) => part.text)
					.join("\n")
			)
		const user = transcript.messages.findLast((message) => message.role === "user")
		const text = typeof user?.content === "string" ? user.content : ""
		if (text === "/clock") return fauxAssistantMessage(fauxToolCall("clock", {}), { stopReason: "toolUse" })
		if (text.startsWith("/remember ")) return fauxAssistantMessage(fauxToolCall("remember", { text: text.slice(10) }), { stopReason: "toolUse" })
		if (text === "/recall") return fauxAssistantMessage(fauxToolCall("recall", {}), { stopReason: "toolUse" })
		return fauxAssistantMessage(`Demo received: ${text}\n\nThis is the real durable runtime with a scripted model. Try /clock, /remember something, or /recall. Steering, queues and schedules use the same runtime as a live provider.`)
	}
	faux.setResponses([respond])
	return { models, model: { provider: "faux", modelId: "faux-1" } }
}

/** Host-owned guards, created once per open engine. The note approval has no external effects or raw-argument copy. */
export function exampleGuards() {
	const approvals = createApprovals({ policy: (call) => (call.name === "remember" ? { summary: "Save a note in this isolated example conversation.", ttlMs: 300000 } : undefined) })
	const limits = createRunLimits({ maxToolCalls: 24, maxRunMs: 300000 })
	return {
		extensions: [approvals.extension, limits.extension],
		/** Bind before resume, including Cloudflare recovery. @param harness Current single-writer runtime. */
		bind(harness: AgentHarness) {
			return { approvals: approvals.bind(harness.engine, () => harness.beforeWork()), diagnostics: limits.bind(harness.engine) }
		}
	}
}

/** Compose the same app for Node and Workers. @param live Optional explicitly configured provider; omission is a no-network demo. */
export function exampleOptions(live?: { models: HarnessOptions["models"]; model: ModelRef }): AgentHarnessOptions {
	const selected = live ?? demoModels()
	return { models: selected.models, agent: { model: selected.model, maxTurns: 12 }, extensions: [exampleTools()], settings: { retry: { maxRetries: 1 }, compaction: { enabled: true, reserveTokens: 8192, keepRecentTokens: 12000, backgroundTokens: 0 } } }
}
