import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript"
import { ToolTask } from "@earendil-works/pi-durable"
import { obj, opt, str } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import { AgentHarness, BACKGROUND_CONTEXT as ctx, createToolIntent, defineExtension, defineTool, hook, memoryStorage, toolIntent } from "../src/index.ts"
import { createTestModels, fauxAssistantMessage as answer, fauxToolCall } from "../src/testing.ts"

it.each(["model-only", "strict"] as const)("preserves codemode grammar and isolates labels from repair, policy and execution (%s)", async required => {
	const repairs: unknown[] = []
	const policy: unknown[] = []
	const calls: unknown[] = []
	const declarations: unknown[] = []
	const lookup = defineTool({
		name: "lookup",
		description: "Lookup",
		parameters: obj({ day: str() }),
		/** Observe values before validation. @param args Incoming business arguments. */
		prepareArguments(args) {
			repairs.push(args)
			return args as { day: string }
		},
		/** Record business arguments. @param args Validated inputs. */
		async execute(args) {
			calls.push(args)
			return { output: [{ type: "text", text: "free" }] }
		},
	})
	const script = defineTool({
		name: "codemode",
		description: "Script",
		parameters: obj({ code: str() }),
		constrainedSampling: { type: "grammar", variants: { openai_lark: "start: /.+/" } },
		/** Issue a nested call. @param _args Script. @param api Native runtime. @param context Cancellation. */
		async execute(_args, api, context) {
			await api.executeTool("lookup", { day: "Saturday" }, context)
			return {}
		},
	})
	const tools = [lookup, script]
	const fixture = createTestModels([
		({ messages }) => {
			declarations.push(getCurrentTools(messages))
			return answer([fauxToolCall("lookup", { intent: "Checking Friday", day: "Friday" }), fauxToolCall("codemode", { code: '// @options: {"timeout_ms": 5000}\n// @intent: Checking the weekend\ncheck()' })], {
				stopReason: "toolUse",
			})
		},
		({ messages }) => {
			declarations.push(getCurrentTools(messages))
			return answer("done")
		},
	])
	const app = await AgentHarness.open(memoryStorage, {
		...fixture,
		extensions: [
			createToolIntent(tools, { required }),
			defineExtension({
				name: "tests",
				tools,
				hooks: [
					hook(ToolTask, {
						beforeTool(call) {
							policy.push(call.arguments)
							return undefined
						},
					}),
				],
			}),
		],
	})
	try {
		const chat = await app.root()
		await (await chat.send("check", "check")).wait(ctx)
		expect(declarations).toHaveLength(2)
		expect(declarations[0]).toEqual(declarations[1])
		expect(declarations[0]).toMatchObject([
			{ name: "lookup", parameters: { required: ["intent", "day"], properties: { intent: { type: "string" } } } },
			{ name: "codemode", parameters: { required: ["code"] }, constrainedSampling: { type: "grammar" }, description: expect.stringContaining("// @intent:") },
		])
		expect(JSON.stringify(declarations)).toContain("openai_lark")
		expect(lookup.parameters.properties).not.toHaveProperty("intent")
		expect(calls).toHaveLength(2)
		expect(calls).toEqual(expect.arrayContaining([{ day: "Friday" }, { day: "Saturday" }]))
		expect(repairs).toEqual(calls)
		expect(policy).toHaveLength(3)
		expect(JSON.stringify(policy)).not.toContain("intent")
		expect(policy).toContainEqual({ code: '// @options: {"timeout_ms": 5000}\n\ncheck()' })
		const history = await chat.raw.context(ctx)
		const labels = history.messages.flatMap(m => m.role === "assistant" ? m.content.flatMap(part => part.type === "toolCall" ? [toolIntent(part)] : []) : [])
		expect(labels).toEqual(["Checking Friday", "Checking the weekend"])
	} finally {
		await app.close()
	}
})

it.each(["model-only", "strict"] as const)("handles missing or malformed labels before scalar coercion (%s)", async required => {
	const executed: unknown[] = []
	const tool = defineTool({
		name: "send",
		description: "Send",
		parameters: obj({ body: obj({ intent: str() }) }),
		/** Capture only dispatched writes. @param args Actual payload. */
		async execute(args) {
			executed.push(args)
			return {}
		},
	})
	const body = { intent: "business data" }
	const invalid = [undefined, null, false, 42, "  ", "a\nb", "x".repeat(161)]
	const fixture = createTestModels([
		answer(
			invalid.map((intent) => fauxToolCall("send", intent === undefined ? { body } : { intent, body })),
			{ stopReason: "toolUse" },
		),
		answer(fauxToolCall("send", { intent: "Sending the update", body }), { stopReason: "toolUse" }),
		answer("done"),
	])
	const app = await AgentHarness.open(memoryStorage, { ...fixture, extensions: [createToolIntent([tool], { required }), defineExtension({ name: "app", tools: [tool] })] })
	try {
		const chat = await app.root()
		await (await chat.send("send", "send")).wait(ctx)
		const errors = (await chat.raw.context(ctx)).messages.filter((m) => m.role === "toolResult" && m.isError)
		expect(errors).toHaveLength(required === "strict" ? invalid.length : 0)
		for (const error of errors) expect(JSON.stringify(error)).toContain("intent")
		expect(executed).toEqual(Array(required === "strict" ? 1 : invalid.length + 1).fill({ body }))
	} finally {
		await app.close()
	}
})

it("reuses an optional usage field without changing its contract or adding intent", async () => {
	const executed: unknown[] = []
	const tool = defineTool({
		name: "lookup", description: "Lookup", parameters: obj({ day: str(), usage: opt(str({ description: "Existing label" })) }),
		async execute(args) { executed.push(args); return {} },
	})
	const inputs: Record<string, string>[] = [{ day: "Friday", usage: "Check Friday" }, { day: "Saturday" }]
	const declarations: unknown[] = []
	const fixture = createTestModels([
		({ messages }) => {
			declarations.push(...getCurrentTools(messages))
			return answer(inputs.map(args => fauxToolCall("lookup", args)), { stopReason: "toolUse" })
		},
		answer("done"),
	])
	const app = await AgentHarness.open(memoryStorage, { ...fixture, extensions: [createToolIntent([tool]), defineExtension({ name: "app", tools: [tool] })] })
	try {
		const chat = await app.root()
		await (await chat.send("check", "check")).wait(ctx)
		expect(declarations).toMatchObject([{ parameters: { required: ["usage", "day"], properties: { usage: { description: "Existing label" } } } }])
		expect(declarations[0]).not.toHaveProperty("parameters.properties.intent")
		expect(tool.parameters.required).toEqual(["day"])
		expect(executed).toEqual(inputs)
		expect(toolIntent(inputs[0])).toBe("Check Friday")
		expect(toolIntent(inputs[1])).toBeUndefined()
	} finally { await app.close() }
})

it("rejects collisions and bounds plain activity labels", () => {
	expect(() => createToolIntent([{ name: "read", description: "read", parameters: obj({ intent: str() }), execute: async () => ({}) }])).toThrow(/intent/)
	expect(toolIntent({ intent: "  Checking dates  " })).toBe("Checking dates")
	expect(toolIntent({ caption: "Review dates" }, { reuseFields: ["caption"] })).toBe("Review dates")
	expect(toolIntent({ code: "text(1)\n// @intent: Too late" })).toBeUndefined()
	expect(toolIntent(fauxToolCall("other", { code: "// @intent: Not codemode" }))).toBeUndefined()
	expect(toolIntent({ intent: "Spoof\u202eaction" })).toBeUndefined()
})
