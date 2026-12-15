import { createModels } from "@earendil-works/pi-ai/models"
import { type FauxResponseStep, fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux"

/** Deterministic real-runtime provider fixture. Never calls an external model or consumes credentials. @param responses Scripted responses, including optional tool calls/gates. */
export function createTestModels(responses: FauxResponseStep[] = [fauxAssistantMessage("Hello from the test provider.")]) {
	const faux = fauxProvider({ tokensPerSecond: Infinity })
	faux.setResponses(responses)
	const models = createModels()
	models.setProvider(faux.provider)
	return { models, faux, agent: { model: { provider: "faux", modelId: "faux-1" }, maxTurns: 12 } }
}

export { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux"

export { createStorageConformance, registerStorageConformance, type StorageConformanceProvider } from "@earendil-works/pi-durable/testing"
export { createLoopFixture, loopPlan, type LoopScenario } from "./loop.js"

import { createAssistantMessageEventStream } from "@earendil-works/pi-ai"
import type { Provider } from "@earendil-works/pi-ai/models"

/** Inject one reproducible fault per generation attempt before falling through to the real fixture.
 * @param provider Synthetic provider only. @param faults Ordered stream behaviors.
 */
export function withStreamFaults(provider: Provider, faults: readonly ("stall" | "abort" | "error" | "disconnect" | "pass")[]): Provider {
	let position = 0
	const stream: Provider["streamSimple"] = (model, ctx, options) => {
		const fault = faults[position++]
		if (!fault || fault === "pass") return provider.streamSimple(model, ctx, options)
		const out = createAssistantMessageEventStream()
		const partial = { ...fauxAssistantMessage("Partial answer"), api: model.api, model: model.id, provider: model.provider }
		out.push({ type: "start", partial })
		out.push({ type: "text_delta", contentIndex: 0, partial, delta: "Partial answer" })
		if (fault === "stall") options?.signal?.addEventListener("abort", () => out.end(), { once: true })
		else if (fault === "disconnect")
			out[Symbol.asyncIterator] = async function* () {
				yield { type: "start" as const, partial }
				throw new Error("fixture disconnect")
			}
		else {
			const reason = fault === "abort" ? "aborted" : "error"
			out.push({ type: "error", reason, error: { ...partial, stopReason: reason, errorMessage: "503 fixture error" } })
			out.end()
		}
		return out
	}
	return { ...provider, streamSimple: stream }
}
