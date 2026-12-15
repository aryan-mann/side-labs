import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context"
import { createModels } from "@earendil-works/pi-ai/models"
import { fauxProvider } from "@earendil-works/pi-ai/providers/faux"
import { CompactionEntry, defineExtension, MemoryStorage } from "@earendil-works/pi-durable"
import { obj } from "@earendil-works/pi-schema"
import { expect, test } from "vitest"
import { AgentHarness } from "../src/harness.ts"
import { defineHostTool } from "../src/host-tools.ts"
import { nodeSqlite } from "../src/node.ts"
import { createConversationSettings, SettingsConflict } from "../src/settings.ts"
import { fauxAssistantMessage as answer, createTestModels } from "../src/testing.ts"

test("settings are validated, revision guarded, native and preserved on reopen", async () => {
	const directory = await mkdtemp(join(tmpdir(), "harness-settings-"))
	const fixture = createTestModels([answer("hello")])
	const tool = defineHostTool(
		{
			name: "example",
			description: "Fixture",
			parameters: obj({}),
			replay: "safe",
			async execute() {
				return { output: [] }
			}
		},
		() => ({ allow: true })
	)
	const options = { ...fixture, extensions: [defineExtension({ name: "fixture", tools: [tool] })], settings: { compaction: { enabled: true, reserveTokens: 1024, keepRecentTokens: 2048 } } }
	let harness = await AgentHarness.open(nodeSqlite(join(directory, "state.sqlite")), options)
	try {
		let chat = await harness.root()
		let controls = createConversationSettings(harness, fixture.models, { allowedTools: ["example"] })
		let current = await controls.read(chat.raw)
		const initialVersion = current.version
		expect(current.current.compaction.enabled).toBe(true)
		current = await controls.update(chat.raw, current.version, { instructions: "Be concise.", maxTurns: 4, tools: [], compaction: { enabled: true, reserveTokens: 1024, keepRecentTokens: 2048 } })
		expect(current.current.tools).toEqual([])
		expect(current.tools.map((tool) => tool.name)).toEqual(["example"])
		await expect(controls.update(chat.raw, initialVersion, { maxTurns: 5 })).rejects.toBeInstanceOf(SettingsConflict)
		await expect(controls.update(chat.raw, current.version, { apiKey: "fake" })).rejects.toThrow("Invalid settings fields")
		await expect(controls.update(chat.raw, current.version, { tools: ["shell"] })).rejects.toThrow("capability")
		await expect(controls.update(chat.raw, current.version, { maxTurns: 10000 })).rejects.toThrow("range")
		await expect(controls.update(chat.raw, current.version, { model: { provider: "openai", modelId: "not-registered" } })).rejects.toThrow("unavailable")
		await chat.raw.configure({ instructions: "Another host editor" }, ctx)
		await expect(controls.update(chat.raw, current.version, { maxTurns: 8 })).rejects.toBeInstanceOf(SettingsConflict)
		await harness.close()
		harness = await AgentHarness.open(nodeSqlite(join(directory, "state.sqlite")), options)
		chat = await harness.root()
		controls = createConversationSettings(harness, fixture.models, { allowedTools: ["example"] })
		current = await controls.read(chat.raw)
		expect(current.current).toMatchObject({ instructions: "Another host editor", maxTurns: 4, tools: [] })
		await controls.update(chat.raw, current.version, { tools: ["example"] })
		expect((await controls.read(chat.raw)).current.tools).toEqual(["example"])
	} finally {
		await harness.close()
		await rm(directory, { recursive: true, force: true })
	}
})

test("busy edits are rejected without changing configuration", async () => {
	let release!: () => void
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	const fixture = createTestModels([
		async () => {
			await held
			return answer("done")
		}
	])
	const harness = await AgentHarness.open(new MemoryStorage(), fixture)
	try {
		const chat = await harness.root()
		const controls = createConversationSettings(harness, fixture.models)
		const version = (await controls.read(chat.raw)).version
		const input = await chat.send("start", "busy")
		await expect(controls.update(chat.raw, version, { maxTurns: 3 })).rejects.toBeInstanceOf(SettingsConflict)
		release()
		await input.wait(ctx)
		expect((await controls.read(chat.raw)).current.maxTurns).toBe(12)
	} finally {
		release()
		await harness.close()
	}
})

test("settings cannot enable an installed but host-disabled capability", async () => {
	const fixture = createTestModels()
	const tool = (name: string) =>
		defineHostTool(
			{
				name,
				description: name,
				parameters: obj({}),
				replay: "safe",
				async execute() {
					return { output: [] }
				}
			},
			() => ({ allow: true })
		)
	const visible = tool("visible"),
		hidden = tool("hidden")
	const harness = await AgentHarness.open(new MemoryStorage(), { ...fixture, agent: { ...fixture.agent, tools: [visible] }, extensions: [defineExtension({ name: "host", tools: [visible, hidden] })] })
	try {
		const chat = await harness.root()
		const controls = createConversationSettings(harness, fixture.models)
		const current = await controls.read(chat.raw)
		expect(current.tools.map((tool) => tool.name)).toEqual(["visible"])
		await expect(controls.update(chat.raw, current.version, { tools: ["hidden"] })).rejects.toThrow("capability")
	} finally {
		await harness.close()
	}
})

test("automatic threshold compaction preserves instructions, original entries and subsequent turns", async () => {
	const faux = fauxProvider({ models: [{ id: "small", contextWindow: 4000, reasoning: false }] })
	const first = answer("First answer.")
	faux.setResponses([{ ...first, usage: { ...first.usage, input: 3500, output: 10, totalTokens: 3510 } }, answer("A compact summary of the prior context."), answer("Answer after compaction.")])
	const models = createModels()
	models.setProvider(faux.provider)
	const harness = await AgentHarness.open(new MemoryStorage(), {
		models,
		agent: { model: { provider: "faux", modelId: "small" }, instructions: "Retain this instruction.", maxTurns: 4 },
		settings: { retry: { maxRetries: 0 }, compaction: { enabled: true, reserveTokens: 1000, keepRecentTokens: 0, backgroundTokens: 0 } }
	})
	try {
		const chat = await harness.root()
		await (await chat.send("A long earlier message. " + "prior context ".repeat(950), "long")).wait(ctx)
		const result = await (await chat.send("Now continue.", "next")).wait(ctx)
		expect(result.status).toBe("done")
		const entries = (await chat.raw.entries({}, 100, undefined, ctx)).items
		expect(entries.some((entry) => entry.kind === CompactionEntry.kind)).toBe(true)
		expect(JSON.stringify(entries)).toContain("A long earlier message.")
		expect((await chat.raw.agent(ctx)).instructions).toBe("Retain this instruction.")
	} finally {
		await harness.close()
	}
})
