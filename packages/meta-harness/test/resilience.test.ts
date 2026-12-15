import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript"
import { expect, it } from "vitest"
import { obj } from "@earendil-works/pi-schema"
import {
	AgentHarness,
	BACKGROUND_CONTEXT as ctx,
	createArtifacts,
	createObserver,
	createWaits,
	defineExtension,
	defineTool,
	guardProvider,
	type HarnessSample,
	memoryStorage,
	observeHarness,
	waitDeadlines,
	type WaitSpec,
	type WaitState,
	type Artifact,
} from "../src/index.ts"
import { createTestModels, fauxAssistantMessage, fauxToolCall, withStreamFaults } from "../src/testing.ts"

it.each(["stall", "disconnect", "abort", "error"] as const)("recovers a %s after a committed tool without re-executing it", async (fault) => {
	const samples: HarnessSample[] = []
	const sink = createObserver(
		() => {
			throw new Error("bad observer")
		},
		async () => {
			throw new Error("async observer")
		},
		(s) => {
			samples.push(s)
		},
	)
	const fixture = createTestModels([fauxAssistantMessage(fauxToolCall("count", {}), { stopReason: "toolUse" }), fauxAssistantMessage("secret answer")])
	fixture.models.setProvider(guardProvider(withStreamFaults(fixture.faux.provider, ["pass", fault]), { idleMs: 100, observer: sink }))
	let calls = 0
	const tool = defineTool({
		name: "count",
		description: "Count",
		parameters: obj({}),
		/** Count real executions. */ async execute() {
			calls++
			return { output: [{ type: "text", text: "private content" }] }
		},
	})
	const app = await AgentHarness.open(memoryStorage, {
		...fixture,
		settings: { retry: { maxRetries: 1, baseDelayMs: 2 } },
		extensions: [observeHarness(sink), defineExtension({ name: "tests", tools: [tool] })],
	})
	try {
		const chat = await app.root()
		await (await chat.send("private request", "id")).wait(ctx)
		expect(calls).toBe(1)
		expect(samples.filter((s) => s.kind === "stream").map((s) => s.outcome)).toEqual([
			"complete",
			fault === "error" ? "error" : fault === "stall" ? "timeout" : "interrupted",
			"complete",
		])
		expect(samples).toContainEqual({ kind: "run", phase: "retry" })
		expect(JSON.stringify(samples)).not.toMatch(/secret|private|Partial/)
		const transcript = await chat.raw.context(ctx)
		expect(JSON.stringify(transcript.messages)).toContain("secret answer")
	} finally {
		await app.close()
	}
})
it("propagates Stop without classifying it as a transport fault", async () => {
	const fixture = createTestModels()
	const controller = new AbortController()
	const provider = guardProvider(withStreamFaults(fixture.faux.provider, ["stall"]), { idleMs: 60000 })
	const stream = provider.streamSimple(fixture.faux.models[0]!, normalizeContext({ messages: [] }), { signal: controller.signal })
	controller.abort()
	expect((await stream.result()).stopReason).toBe("aborted")
})
it("detaches once, tolerates lost acknowledgement and emits the same correlated event", async () => {
	const request: WaitSpec = { toolName: "choose", toolCallId: "call", requestId: "id", intent: "Choosing", createdAt: 1, ...waitDeadlines("adaptive", 1, 60000) }
	const sent = new Set<string>()
	let state: WaitState<string> = { state: "pending", detached: false }
	let failed = false
	const waits = createWaits<string>({
		transition: async () => (state = { ...state, detached: true }),
		deliver: async (event) => {
			sent.add(JSON.stringify(event))
			return "accepted"
		},
		acknowledge: async () => {
			if (!failed) {
				failed = true
				throw new Error("lost")
			}
		},
	})
	expect(await waits.advance(request, state, 10)).toEqual({ kind: "sleep", wakeAt: 30001 })
	expect(await waits.advance(request, state, 30001)).toMatchObject({ kind: "pending" })
	state = { state: "resolved", detached: true, result: "Friday" }
	expect(await waits.advance(request, state, 30002)).toMatchObject({ kind: "pending" })
	await expect(waits.flush(request, state, 30002)).rejects.toThrow("lost")
	expect(await waits.flush(request, state, 30003)).toBe("accepted")
	expect(sent.size).toBe(1)
	expect(JSON.parse([...sent][0])).toMatchObject({ type: "tool_fulfilled", toolCallId: "call", intent: "Choosing", result: "Friday" })
})
it("honors a foreground answer racing detachment and independent expiry", async () => {
	const waits = createWaits<string>({
		transition: async (_, change) => (change === "detach" ? { state: "resolved", result: "now", detached: false } : { state: "expired", detached: true }),
		deliver: async (event) => (event.type === "tool_expired" ? "accepted" : "defer"),
		acknowledge: async () => {},
	})
	const base = { requestId: "id", toolName: "choose", toolCallId: "call", createdAt: 1 }
	expect(await waits.advance({ ...base, ...waitDeadlines("adaptive", 1, 99, 5) }, { state: "pending", detached: false }, 6)).toMatchObject({
		kind: "terminal",
		value: { result: "now" },
	})
	expect(await waits.flush({ ...base, ...waitDeadlines("async", 1, 99) }, { state: "pending", detached: true }, 100)).toBe("accepted")
	expect(waitDeadlines("blocking", 1, 99)).toEqual({ expiresAt: 100 })
})
it("bounds previews, rejects overflows, pages Unicode and enforces expiry", async () => {
	const map = new Map<string, Artifact>()
	let now = 0
	const artifacts = createArtifacts({
		inlineBytes: 10,
		maxBytes: 200000,
		previewChars: 3,
		ttlMs: 10,
		now: () => now,
		storage: {
			get: (id) => map.get(id),
			put: (a) => {
				map.set(a.id, a)
			},
		},
	})
	expect(await artifacts.capture("tiny", "test")).toBeUndefined()
	const source = "📚".repeat(50000)
	expect(await artifacts.capture("key", source)).toMatchObject({ bytes: 200000, characters: 100000, artifactId: "key" })
	expect(await artifacts.capture("large", source + "a")).toMatchObject({ overByBytes: 1 })
	let content = ""
	for (let offset: number | null = 0; offset !== null; ) {
		const page = await artifacts.read("key", offset, 8191)
		content += page.text
		offset = page.nextOffset
	}
	expect(content === source).toBe(true)
	await expect(artifacts.read("key", 0, 8193)).rejects.toThrow()
	now = 10
	await expect(artifacts.read("key")).rejects.toThrow("expired")
})
