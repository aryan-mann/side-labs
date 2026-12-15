import { type FauxResponseFactory, fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai/providers/faux"

type Transcript = Parameters<FauxResponseFactory>[0]["messages"]

/** A host provides safe synthetic tool calls. Prompt matching can select only known topics. */
export interface LoopScenario {
	readonly topics: readonly [string, ...string[]]
	/** Create one read. @param topic - A host-approved probe. */
	readonly read: (topic: string) => ReturnType<typeof fauxToolCall>
	/** Infer read topics. @param text - Synthetic user request. */
	readonly match?: (text: string) => readonly string[]
	/** Generate a discovery or batch step. @param step - Number of completed tool rounds. */
	readonly batch?: (step: number) => ReturnType<typeof fauxToolCall> | undefined
	/** Generate deliberately invalid invocations for a repair scenario. */
	readonly invalid?: () => ReturnType<typeof fauxToolCall>[]
}

/** Generate reproducible model decisions from a seed. No file writes, external tools or credentials.
 * @param seed - Unsigned scenario id, also printed in failures.
 * @param topics - Nonempty list of safe read probes.
 */
export function loopPlan(seed: number, topics: LoopScenario["topics"]) {
	if (!topics.length) throw new RangeError("Expected at least one loop topic")
	let state = seed >>> 0
	/** Draw one reproducible bounded integer. @param limit - Exclusive upper bound. */
	function draw(limit: number) {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0
		return Math.floor((state / 4294967296) * limit)
	}
	// Mix nearby seeds before choosing the small round count.
	draw(2)
	draw(2)
	return {
		rounds: Array.from({ length: 1 + draw(4) }, () => Array.from({ length: 1 + draw(3) }, () => topics[draw(topics.length)]!)),
		words: 12 + draw(160),
		thinking: draw(2) === 1
	}
}

/** Turn synthetic tool receipts into bounded text without echoing arbitrary connector output.
 * @param messages - Results for the current user request only. */
function summarizeResults(messages: Transcript) {
	const lines: string[] = []
	for (const result of messages) {
		if (result.role !== "toolResult") continue
		const size = result.content.reduce((n, part) => n + (part.type === "text" ? part.text.length : 0), 0)
		lines.push(`- ${result.toolName} · ${result.isError ? "failed" : size + " characters received"}`)
	}
	return lines.join("\n")
}

/** Build a bounded fixture response from committed transcript entries, including tool results
 * after actor eviction. Only transient transport faults are local to a simulated connection.
 * @param scenario - Host-owned synthetic reads and optional fault cases. Use one instance per conversation.
 */
export function createLoopFixture(scenario: LoopScenario) {
	let lastFault: string | undefined
	/** Return undefined for legacy fixtures. @param text - Most recent user instruction. @param messages - Actual Pi model transcript. */
	return function respond(text: string, messages: Transcript) {
		const match = /^fixture:loop (\d{1,10})(?: (mixed|batch|retry|invalid|long|abort|brief|prompt ([\s\S]+)))?$/.exec(text.trim())
		if (!match) return
		const seed = Number(match[1]) >>> 0
		const plan = loopPlan(seed, scenario.topics)
		const prompt = match[3]
		const mode = prompt ? "prompt" : (match[2] ?? "mixed")
		const start = messages.map((message) => message.role).lastIndexOf("user")
		const tail = messages.slice(start + 1)
		const step = tail.filter((m) => m.role === "assistant" && m.stopReason === "toolUse").length
		const results = tail.filter((m) => m.role === "toolResult")
		const errors = results.filter((m) => m.isError).length
		const token = seed + "-" + start + "-" + step
		if (mode === "retry" && lastFault !== token) {
			lastFault = token
			return fauxAssistantMessage("Partial response before simulated disconnect.", { stopReason: "error", errorMessage: "503 Service Unavailable" })
		}
		if (mode === "batch") {
			const next = scenario.batch?.(step)
			if (next) return fauxAssistantMessage(next, { stopReason: "toolUse" })
		}
		if (mode === "abort") return fauxAssistantMessage("Provider interrupted.", { stopReason: "aborted", errorMessage: "Provider aborted the stream" })
		if (mode === "invalid" && step === 0 && scenario.invalid) return fauxAssistantMessage(scenario.invalid(), { stopReason: "toolUse" })
		const topics = prompt ? (scenario.match?.(prompt) ?? []).filter((topic) => scenario.topics.includes(topic)).slice(0, 12) : []
		const queries = prompt ? topics.slice(step * 3, step * 3 + 3) : mode === "mixed" ? plan.rounds[step] : mode === "invalid" && step === 1 && errors ? [scenario.topics[0]] : undefined
		if (queries?.length) {
			return fauxAssistantMessage([...(plan.thinking ? [fauxThinking("Checking " + queries.join(", ") + ".")] : []), ...queries.map((query) => scenario.read(query))], { stopReason: "toolUse" })
		}
		const words = mode === "long" || /\b(?:detailed|long)\b/i.test(prompt ?? "") ? 1400 : mode === "brief" || /\b(?:quick|brief|short)\b/i.test(prompt ?? "") ? 8 : plan.words
		const summary = topics.length ? `Checked ${topics.join(", ")}.\n${summarizeResults(results)}\n\n` : ""
		const sentence = "I reviewed the available options and grouped the next steps by priority and timing.".split(" ")
		return fauxAssistantMessage([fauxText(`LOOP_OK seed=${seed} rounds=${step} results=${results.length} errors=${errors}\n\n${summary}` + Array.from({ length: words }, (_, i) => sentence[i % sentence.length]).join(" "))])
	}
}
