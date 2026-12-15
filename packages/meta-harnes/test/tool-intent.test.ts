import { getCurrentTools } from "@earendil-works/pi-ai/utils/transcript"
import { ToolTask } from "@earendil-works/pi-durable"
import { obj, str } from "@earendil-works/pi-schema"
import { expect, it } from "vitest"
import { AgentHarness, BACKGROUND_CONTEXT as ctx, createToolIntent, defineExtension, defineTool, hook, memoryStorage, toolIntent } from "../src/index.ts"
import { createTestModels, fauxAssistantMessage as answer, fauxToolCall } from "../src/testing.ts"

it("requires every direct label on the wire, keeps history intact and strips before repair, policy and execution", async () => {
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
		name: "script",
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
			return answer([fauxToolCall("lookup", { intent: "Checking Friday", day: "Friday" }), fauxToolCall("script", { intent: "Checking the weekend", code: "check()" })], {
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
			createToolIntent(tools),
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
			{ name: "script", parameters: { required: ["intent", "code"] } },
		])
		expect(JSON.stringify(declarations)).not.toContain("openai_lark")
		expect(lookup.parameters.properties).not.toHaveProperty("intent")
		expect(calls).toHaveLength(2)
		expect(calls).toEqual(expect.arrayContaining([{ day: "Friday" }, { day: "Saturday" }]))
		expect(repairs).toEqual(calls)
		expect(policy).toHaveLength(3)
		expect(JSON.stringify(policy)).not.toContain("intent")
		const history = await chat.raw.context(ctx)
		expect(JSON.stringify(history.messages)).toContain("Checking Friday")
	} finally {
		await app.close()
	}
})

it("returns repairable errors without dispatching invalid calls, including values Pi could coerce", async () => {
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
	const app = await AgentHarness.open(memoryStorage, { ...fixture, extensions: [createToolIntent([tool]), defineExtension({ name: "app", tools: [tool] })] })
	try {
		const chat = await app.root()
		await (await chat.send("send", "send")).wait(ctx)
		const errors = (await chat.raw.context(ctx)).messages.filter((m) => m.role === "toolResult" && m.isError)
		expect(errors).toHaveLength(invalid.length)
		for (const error of errors) expect(JSON.stringify(error)).toContain("intent")
		expect(executed).toEqual([{ body }])
	} finally {
		await app.close()
	}
})

it("rejects collisions and bounds plain activity labels", () => {
	expect(() => createToolIntent([{ name: "read", description: "read", parameters: obj({ intent: str() }), execute: async () => ({}) }])).toThrow(/intent/)
	expect(toolIntent({ intent: "  Checking dates  " })).toBe("Checking dates")
	expect(toolIntent({ intent: "Spoof\u202eaction" })).toBeUndefined()
})
