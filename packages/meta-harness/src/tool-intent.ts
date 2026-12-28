import type { Tool } from "@earendil-works/pi-ai"
import { defineExtension, GenerationTask, hook, type JsonObject, type ToolRegistration, ToolTask, wrapTool } from "@earendil-works/pi-durable"
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode"

export interface ToolIntentOptions {
	/** Default: only the model sees a requirement. Strict mode blocks unlabeled direct calls. */
	readonly required?: "model-only" | "strict"
	/** Existing string parameters to prefer over adding intent. Default: ["usage"]. */
	readonly reuseFields?: readonly string[]
	/** Keep native raw input by default. Set false to request JSON instead. */
	readonly preserveGrammar?: boolean
}

const field = {
	type: "string",
	description:
		"Short activity label shown to the user, e.g. Checking Friday’s availability. State the action in the user's language. No secrets, private reasoning or claims of success.",
	minLength: 1,
	maxLength: 160,
	pattern: "\\S",
}
const defaultFields = ["usage"]
// Match only the leading JS comment, after Pi's optional first-line directive. Preserve
// all JS line terminators: removing a label must never remove executable source.
const header = /^([ \t]*\/\/ @options:[^\r\n]*\r?\n)?[ \t]*\/\/ @intent: *([^\r\n\u2028\u2029]*)/u

function label(text: unknown): string | undefined {
	if (typeof text !== "string" || text.length > field.maxLength * 2 || [...text].length > field.maxLength || /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(text)) return
	return text.trim() || undefined
}

function record(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value)
}

/** Read a bounded plain-text label, never evidence of permission or success.
 * @param input - A Pi assistant tool call (preferred), or its original arguments.
 * @param options - Same reuse fields as the extension, if customized.
 */
export function toolIntent(input: unknown, options: ToolIntentOptions = {}): string | undefined {
	if (!record(input)) return
	const call = input.type === "toolCall" && record(input.arguments)
	const args = call ? input.arguments : input
	if (!record(args)) return
	for (const key of options.reuseFields ?? defaultFields) {
		const existing = Object.hasOwn(args, key) && label(args[key])
		if (existing) return existing
	}
	if ((!call || input.name === CODEMODE_TOOL_NAME) && typeof args.code === "string" && options.preserveGrammar !== false) {
		const match = header.exec(args.code)
		if (match) return label(match[2])
	}
	return label(args.intent)
}

type Parameters = { type?: string; properties?: Record<string, unknown>; required?: string[] }
type Mode = { kind: "owned"; key: string } | { kind: "script" | "field" | "skip" }

function modeFor(tool: Tool, options: ToolIntentOptions): Mode {
	if (options.preserveGrammar !== false && tool.constrainedSampling && tool.constrainedSampling.type === "grammar") {
		// Arbitrary grammars do not necessarily support JS comments.
		return { kind: tool.name === CODEMODE_TOOL_NAME ? "script" : "skip" }
	}
	const schema: Parameters = tool.parameters
	const properties = schema.properties ?? {}
	for (const key of options.reuseFields ?? defaultFields) {
		const prop = properties[key]
		if (Object.hasOwn(properties, key) && record(prop) && prop.type === "string") return { kind: "owned", key }
	}
	if (schema.type !== "object" || Object.hasOwn(properties, "intent") || schema.required?.includes("intent"))
		throw new Error(tool.name + " needs an object schema with a free top-level intent field")
	return { kind: "field" }
}

/** Only strict mode needs a temporary optional field until beforeTool can distinguish
 * direct from nested calls. Otherwise strip metadata entirely before Pi validation. */
function decorate(tool: ToolRegistration, mode: Mode, strict: boolean): ToolRegistration {
	if (mode.kind === "owned" || mode.kind === "skip") return tool
	const schema: Parameters = tool.parameters
	return {
		...tool,
		...(strict ? { parameters: { ...schema, properties: { intent: field, ...schema.properties } } } : {}),
		prepareArguments(raw) {
			if (!record(raw)) throw new Error("Expected an argument object")
			const { intent: value, ...args } = raw
			let intent = label(value)
			if (mode.kind === "script" && typeof args.code === "string") {
				const match = header.exec(args.code)
				if (match) {
					intent = label(match[2])
					args.code = (match[1] ?? "") + args.code.slice(match[0].length)
				}
			}
			const prepared = tool.prepareArguments ? tool.prepareArguments(args) : args
			if (!record(prepared)) throw new Error("Expected repaired argument object")
			if (Object.hasOwn(prepared, "intent")) throw new Error("intent is reserved for the model")
			return strict && intent ? { intent, ...prepared } : prepared
		},
	}
}

/** Change only the provider-bound declaration, not the registered tool or transcript. */
function advertise(tool: Tool, mode: Mode | undefined): Tool {
	if (!mode || mode.kind === "skip") return tool
	if (mode.kind === "script") return {
		...tool,
		description: `${tool.description}\nInclude // @intent: <short user-facing purpose> on its own line first, after any // @options: line. No secrets or private reasoning.`,
	}
	const schema: Parameters = tool.parameters
	const key = mode.kind === "owned" ? mode.key : "intent"
	return {
		...tool,
		...(tool.constrainedSampling && tool.constrainedSampling.type === "grammar" ? { constrainedSampling: false as const } : {}),
		parameters: {
			...schema,
			...(mode.kind === "field" ? { properties: { intent: field, ...schema.properties } } : {}),
			required: [key, ...(schema.required ?? []).filter(name => name !== key)],
		},
	}
}

/** Install ahead of application hooks. Recompose with the catalog when tools change.
 * @param tools - Full model-callable registry, including deferred tools.
 * @param options - How the model supplies labels and whether to enforce them.
 */
export function createToolIntent(tools: readonly ToolRegistration[], options: ToolIntentOptions = {}) {
	const strict = options.required === "strict"
	const targets = new Map(tools.filter(tool => !tool.callers || tool.callers.includes("model")).map(tool => [tool.name, tool]))
	const modes = new Map([...targets].map(([name, tool]) => [name, modeFor(tool, options)]))
	const cached = new WeakMap<ToolRegistration, ToolRegistration>()
	function wrap(tool: ToolRegistration) {
		let wrapped = cached.get(tool)
		if (!wrapped) {
			wrapped = decorate(tool, modeFor(tool, options), strict)
			cached.set(tool, wrapped)
		}
		return wrapped
	}
	return defineExtension({
		name: "meta.tool-intent",
		wraps: [...targets.values()].map(tool => wrapTool(tool, wrap)),
		hooks: [
			hook(GenerationTask, {
				beforeRequest(request) {
					return {
						messages: request.messages.map(message =>
							message.role === "system" && message.toolsAdded?.length
								? { ...message, toolsAdded: message.toolsAdded.map(tool => advertise(tool, modes.get(tool.name))) }
								: message,
						),
					}
				},
			}),
			hook(ToolTask, {
				beforeTool(call) {
					if (!strict) return
					const mode = modes.get(call.name)
					if (!mode || mode.kind === "skip") return
					const key = mode.kind === "owned" ? mode.key : "intent"
					if (!call.parent && !label(call.arguments[key])) {
						const hint = mode.kind === "script" ? "// @intent: comment" : key
						return { block: `Missing or invalid ${hint}. Include a short activity label and retry.` }
					}
					if (mode.kind === "owned") return
					const { intent: _intent, ...args } = call.arguments
					return { arguments: args as JsonObject }
				},
			}),
		],
	})
}
