import type { Tool } from "@earendil-works/pi-ai"
import { defineExtension, GenerationTask, hook, type JsonObject, type ToolRegistration, ToolTask } from "@earendil-works/pi-durable"

const field = {
	type: "string",
	description:
		"Short activity label shown to the user, e.g. Checking Friday’s availability. State the action in the user's language. No secrets, private reasoning or claims of success.",
	minLength: 1,
	maxLength: 160,
	pattern: "\\S",
}

/** Read a bounded, plain-text activity label from untrusted model arguments.
 * @param args - Original arguments from an assistant tool call.
 */
export function toolIntent(args: unknown): string | undefined {
	if (!args || typeof args !== "object" || !("intent" in args) || typeof args.intent !== "string") return
	const text = args.intent
	if (text.length > field.maxLength * 2 || [...text].length > field.maxLength || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(text)) return
	return text.trim() || undefined
}

type Parameters = { type?: string; properties?: Record<string, unknown>; required?: string[] }

/** Keep the runtime field optional. Pi validates both nested calls and stripped arguments against this schema.
 * @param tool - A native tool callable by the model.
 */
function decorate(tool: ToolRegistration): ToolRegistration {
	const schema: Parameters = tool.parameters
	if (schema.type !== "object" || Object.hasOwn(schema.properties ?? {}, "intent") || schema.required?.includes("intent"))
		throw new Error(tool.name + " needs an object schema with a free top-level intent field")
	return {
		...tool,
		// A custom grammar can only represent the original input (e.g. raw source).
		...(tool.constrainedSampling && tool.constrainedSampling.type === "grammar" ? { constrainedSampling: false as const } : {}),
		parameters: { ...schema, properties: { intent: field, ...schema.properties } },
		/** Validate before Pi's scalar coercion and isolate application-specific repairs.
		 * @param raw - Unmodified arguments from Pi.
		 */
		prepareArguments(raw) {
			if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Expected an argument object")
			const { intent: value, ...args } = raw as Record<string, unknown>
			const intent = toolIntent(raw)
			if (value !== undefined && !intent) throw new Error("intent must be a single line of 1–160 non-blank characters")
			const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args
			if (!prepared || typeof prepared !== "object" || Array.isArray(prepared)) throw new Error("Expected repaired argument object")
			if (Object.hasOwn(prepared, "intent")) throw new Error("intent is reserved for the model")
			return intent ? { intent, ...prepared } : prepared
		},
	}
}

/** Require intent only in the model's declaration, preserving the transcript and the order of tool deltas.
 * @param tool - A tool from a Pi system message.
 */
function requiredIntent(tool: Tool): Tool {
	const schema: Parameters = tool.parameters
	return { ...tool, parameters: { ...schema, properties: { ...schema.properties, intent: field }, required: ["intent", ...(schema.required ?? [])] } }
}

/** Install before application hooks. Only direct model calls require a label. Pi keeps it on the assistant
 * message and removes it before policy, checkpoints and execution. Rebuild with the catalog when tools change.
 * @param tools - The host's full model-callable registry, including deferred tools.
 */
export function createToolIntent(tools: readonly ToolRegistration[]) {
	const targets = new Map(tools.filter((tool) => !tool.callers || tool.callers.includes("model")).map((tool) => [tool.name, tool]))
	const cached = new WeakMap<ToolRegistration, ToolRegistration>()
	/** Reuse schemas for Pi’s validator cache, including when another extension replaces a tool.
	 * @param tool - Selected native implementation.
	 */
	function wrap(tool: ToolRegistration) {
		let wrapped = cached.get(tool)
		if (!wrapped) {
			wrapped = decorate(tool)
			cached.set(tool, wrapped)
		}
		return wrapped
	}
	for (const tool of targets.values()) wrap(tool)
	return defineExtension({
		name: "meta.tool-intent",
		wraps: [...targets.keys()].map((tool) => ({ tool, wrap })),
		hooks: [
			hook(GenerationTask, {
				/** Apply only to provider-bound schema deltas. @param request - Prepared Pi transcript. */
				beforeRequest(request) {
					return {
						messages: request.messages.map((message) =>
							message.role === "system" && message.toolsAdded?.length
								? { ...message, toolsAdded: message.toolsAdded.map((tool) => (targets.has(tool.name) ? requiredIntent(tool) : tool)) }
								: message,
						),
					}
				},
			}),
			hook(ToolTask, {
				/** Check the caller before removing the label from the execution payload.
				 * @param call - Native validated call with trusted ancestry.
				 */
				beforeTool(call) {
					if (!targets.has(call.name)) return
					const { intent, ...args } = call.arguments
					if (!call.parent && !intent) return { block: "Missing required argument intent. Include a short activity label and retry." }
					return { arguments: args as JsonObject }
				},
			}),
		],
	})
}
