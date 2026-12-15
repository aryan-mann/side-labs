import type { Context } from "@earendil-works/chord/context"
import { defineTool, type ToolExecutionApi, type ToolRegistration } from "@earendil-works/pi-durable"

/** A decision is rechecked on every execution, including replay. Missing/throwing policy fails closed. */
export type ToolPermission = { readonly allow: true } | { readonly allow: false; readonly reason: string }
export type HostToolPolicy = (call: { readonly name: string; readonly args: unknown; readonly conversationId: ToolExecutionApi["conversationId"]; readonly taskId: ToolExecutionApi["taskId"] }, context: Context) => ToolPermission | Promise<ToolPermission>

/**
 * Register a typed app-owned tool with a mandatory permission decision and explicit replay policy.
 * Credentials/principals belong in host closures, never model arguments. The execution's taskId is stable
 * across recovery and can be used as an external idempotency key; replay safe is NOT exactly-once execution.
 * @param tool Native pi-durable tool; schema validation remains upstream.
 * @param authorize Host permission check, called before execute on every attempt.
 */
export function defineHostTool<P extends object>(tool: ToolRegistration<P> & { readonly replay: "safe" | "unsafe" }, authorize: HostToolPolicy): ToolRegistration<P> {
	return defineTool({
		...tool,
		/** Apply the host policy before any tool body. @param args Validated arguments. @param api Invocation identity and capabilities. @param context Cancellation and telemetry. */
		async execute(args, api, context) {
			context.abortSignal?.throwIfAborted()
			const decision = await Promise.resolve(authorize({ name: tool.name, args, conversationId: api.conversationId, taskId: api.taskId }, context))
			context.abortSignal?.throwIfAborted()
			if (!decision || decision.allow !== true) {
				return { isError: true, output: [{ type: "text", text: "Host denied this tool call." }], diagnostics: [{ severity: "error", code: "host_denied", message: "Host denied this tool call." }] }
			}
			return tool.execute(args, api, context)
		}
	})
}
