import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
	createScheduler,
	createSubagents,
	AgentHarness,
	BACKGROUND_CONTEXT as ctx,
	defineExtension,
	defineHostTool,
	descriptionMarker,
	memoryStorage,
	promptSections,
	readDiscovery,
	recoverQueue,
	searchToolCatalog,
	section,
} from "../dist/index.js"
import { createLoopFixture, createTestModels, fauxAssistantMessage, fauxToolCall, loopPlan } from "../dist/testing.js"
import { nodeSqlite } from "../dist/node.js"

/** Timings in milliseconds. @param samples - Measured operation durations. */
function percentiles(samples) {
	const sorted = [...samples].sort((a, b) => a - b)
	return Object.fromEntries([50, 95, 99].map((p) => ["p" + p, Number(sorted[Math.ceil((p * sorted.length) / 100) - 1].toFixed(3))]))
}

/** Run the same provider and edit scenario with full and split sections. @param split - Toggle section patching. */
async function promptProfile(split) {
	const turns = 24,
		base = "Stable policy and tools. ".repeat(256)
	let version = 0
	const fixture = createTestModels(Array.from({ length: turns }, () => fauxAssistantMessage("done")))
	const sections = split ? promptSections(["base", "memory"], async () => ({ base, memory: "v" + version })) : [section("all", () => base + "v" + version, { tag: false })]
	const app = await AgentHarness.open(memoryStorage, {
		...fixture,
		extensions: [defineExtension({ name: "prompt", sections })],
		settings: { compaction: { enabled: false }, stream: { cacheRetention: "short" } },
	})
	try {
		const chat = await app.root()
		for (; version < turns; version++) assert.equal((await (await chat.send("next", "q-" + version)).wait(ctx)).status, "done")
		const messages = (await chat.raw.context(ctx)).messages
		const writes = messages.filter((m) => m.role === "assistant").reduce((n, m) => n + m.usage.cacheWrite, 0)
		return { turns, writes, sectionChars: messages.filter((m) => m.role === "system").reduce((n, m) => n + Object.values(m.sections ?? {}).join("").length, 0) }
	} finally {
		await app.close()
	}
}

/** Compare reconstructing the whole SQLite transcript with the incremental receipt lookup. @param storage - Isolated SQLite provider. */
async function discoveryProfile(storage) {
	const fixture = createTestModels([])
	const app = await AgentHarness.open(storage, fixture)
	const catalog = Array.from({ length: 5000 }, (_, i) => ({ toolName: "read_" + i, group: "Catalog", label: "Record " + i }))
	const tools = { list: "list", describe: "inspect" }
	const marker = await descriptionMarker(catalog.slice(0, 10))
	try {
		const chat = await app.root()
		const timings = { full: [], indexed: [], query: [] }
		const request = fauxAssistantMessage([fauxToolCall(tools.list, {}, { id: "id0" }), fauxToolCall(tools.describe, {}, { id: "id1" })], { stopReason: "toolUse" })
		await app.engine.commit(async (tx) => {
			await tx.appendEntry(chat.id, { kind: "test.history", model: [request] })
		}, ctx)
		for (let i = 0; i < 512; i++) {
			const model =
				i < 2
					? {
							role: "toolResult",
							toolCallId: "id" + i,
							toolName: i === 0 ? tools.list : tools.describe,
							content: [{ type: "text", text: "fixture" }],
							details: { toolDiscovery: i === 0 ? { kind: "list" } : marker },
							timestamp: i,
							isError: false,
						}
					: { role: "user", content: "x".repeat(2048), timestamp: i }
			await app.engine.commit(async (tx) => {
				await tx.appendEntry(chat.id, { kind: "test.history", model: [model] })
			}, ctx)
		}
		const cold = performance.now()
		assert.equal((await readDiscovery(app.engine, chat.id, tools, ctx)).described.size, 10)
		const coldMs = performance.now() - cold
		for (let i = 0; i < 100; i++) {
			await app.engine.commit(async (tx) => {
				await tx.appendEntry(chat.id, { kind: "test.history", model: [{ role: "user", content: "next", timestamp: i + 512 }] })
			}, ctx)
			let t = performance.now()
			const visible = await chat.raw.context(ctx)
			assert.equal(visible.messages.filter((m) => m.role === "toolResult").length, 2)
			timings.full.push(performance.now() - t)
			t = performance.now()
			assert.equal((await readDiscovery(app.engine, chat.id, tools, ctx)).described.size, 10)
			timings.indexed.push(performance.now() - t)
			t = performance.now()
			assert.equal(searchToolCatalog(catalog, { query: "read_" + i, limit: 10 }).items[0].toolName, "read_" + i)
			timings.query.push(performance.now() - t)
		}
		return { coldMs, full: percentiles(timings.full), indexed: percentiles(timings.indexed), query5000: percentiles(timings.query) }
	} finally {
		await app.close()
	}
}

/** Simulate a queue repair with one dropped acknowledgement in the middle of a burst. */
async function recoveryProfile() {
	const source = Array.from({ length: 10000 }, (_, i) => String(i))
	const known = new Set()
	let loaded = 0
	const options = {
		source,
		known,
		load: async (id) => {
			loaded++
			return id
		},
		admit: async (id) => {
			assert(!known.has(id))
			known.add(id)
			if (id === "4999") throw Error("dropped")
		},
	}
	const start = performance.now()
	await assert.rejects(recoverQueue(options), /dropped/)
	const recovery = await recoverQueue(options)
	assert.deepEqual([...known], source)
	assert.equal(loaded, source.length)
	return { loaded, ...recovery, ms: performance.now() - start }
}

/** Stress actual tool tasks, queueing, scoped replay and many conversations sharing one Pi engine.
 * @param count - Number of concurrently active conversations.
 * @param depth - Queued turns per conversation.
 * @param storage - Pi storage provider.
 */
async function stress(count, depth, storage) {
	const topics = ["a", "b", "c"]
	const loops = Array.from({ length: count }, () => createLoopFixture({ topics, read: (topic) => fauxToolCall("lookup", { topic }) }))
	const turns = count * depth
	const plan = Array.from({ length: turns }, (_, seed) => loopPlan(seed, topics))
	const expectedCalls = plan.reduce((n, p) => n + p.rounds.length + 1, 0)
	let calls = 0
	const lookup = defineHostTool(
		{
			name: "lookup",
			description: "Synthetic lookup",
			parameters: { type: "object", properties: { topic: { type: "string" } }, required: ["topic"] },
			executionMode: "parallel",
			replay: "safe",
			/** Return deterministic synthetic data. */
			async execute() {
				calls++
				return { output: [{ type: "text", text: "found" }] }
			},
		},
		() => ({ allow: true }),
	)
	const fixture = createTestModels(
		Array.from({ length: expectedCalls }, () => (context) => {
			const text = context.messages.findLast((m) => m.role === "user").content
			return loops[Number(text.split(" ")[1]) % count](text, context.messages)
		}),
	)
	const app = await AgentHarness.open(storage, {
		...fixture,
		extensions: [defineExtension({ name: "fixture", tools: [lookup] })],
		settings: { followUpMode: "one-at-a-time", retry: { maxRetries: 0 }, compaction: { enabled: false } },
	})
	try {
		const chats = await Promise.all(loops.map(() => app.createConversation()))
		const latencies = [],
			completion = []
		const start = performance.now()
		await Promise.all(
			chats.map(async (chat, index) => {
				const waits = []
				for (let j = 0; j < depth; j++) {
					const seed = index + count * j
					const command = "fixture:loop " + seed
					const t = performance.now()
					const ticket = await chat.enqueue(command, "k" + seed)
					latencies.push(performance.now() - t)
					if (j % 3 === 0) assert.equal((await chat.enqueue(command, "k" + seed)).id, ticket.id)
					waits.push(
						ticket.wait(ctx).then((result) => {
							assert.equal(result.status, "done")
							completion.push(performance.now() - t)
						}),
					)
				}
				await Promise.all(waits)
				const { messages } = await chat.raw.context(ctx)
				const answers = messages.filter((m) => m.role === "assistant" && m.stopReason === "stop")
				assert.equal(answers.length, depth)
				answers.forEach((m, j) => assert.match(JSON.stringify(m.content), new RegExp("LOOP_OK seed=" + (index + j * count) + " .*errors=0")))
			}),
		)
		const ms = performance.now() - start
		assert.equal(
			calls,
			plan.reduce((n, p) => n + p.rounds.flat().length, 0),
		)
		assert.equal(fixture.faux.state.callCount, expectedCalls)
		return {
			conversations: count,
			turns,
			providerCalls: expectedCalls,
			tools: calls,
			ms,
			turnsPerSecond: (turns * 1000) / ms,
			admission: percentiles(latencies),
			queuedCompletion: percentiles(completion),
		}
	} finally {
		await app.close()
	}
}
/** Exercise dormant, active and delegated work in the same SQLite owner across a real restart.
 * @param path Fresh database. @param count Sleeping chats. @param active Concurrent foreground chats.
 */
async function dormant(path, count, active) {
	let now = 1000
	const spec = { kind: "once", title: "Check", text: "Return", at: 10_000_000 }
	const sched = createScheduler({ now: () => now })
	const models = createTestModels(Array.from({ length: active * 10 + 1 }, () => fauxAssistantMessage("ack")))
	const child = createSubagents({
		maxActive: 3,
		run: async (input, prior, signal) => {
			const response = await models.models.completeSimple(
				models.faux.models[0],
				{ messages: [{ role: "user", content: input.instruction + (prior ?? ""), timestamp: now }] },
				{ signal },
			)
			return response.content[0].text
		},
	})
	const opts = { ...models, now: () => now, extensions: [sched.extension, child.extension], settings: { compaction: { enabled: false }, followUpMode: "one-at-a-time" } }
	const open = () => AgentHarness.open(nodeSqlite(path), opts)
	let app = await open()
	const start = performance.now()
	try {
		const api = sched.bind(app.engine)
		const chats = []
		const sleeping = []
		for (let i = 0; i < count + active; i++) {
			const chat = await app.createConversation()
			chats.push(chat.id)
			if (i < count) {
				const id = await api.schedule(chat.raw, { ...spec, requestId: "sleep-" + i, at: spec.at + i }, ctx)
				sleeping.push(id)
			}
		}
		await app.engine.waitForIdle(ctx)
		assert.equal(models.faux.state.callCount, 0)
		const setup = performance.now() - start
		await app.close()
		const begin = performance.now()
		app = await open()
		await app.resume()
		const opened = performance.now() - begin
		const children = child.bind(app.engine)
		const times = []
		await Promise.all(
			chats.slice(count).map(async (key, i) => {
				const chat = await app.engine.conversation(key, ctx)
				const ids = await Promise.all([1, 2].map((j) => children.start(chat, { requestId: "c" + j, title: "Analysis", instruction: "read " + j }, ctx)))
				for (let n = 0; n < 8; n++) {
					const at = performance.now()
					const id = await chat.commit((tx) => chat.submit(tx, { requestId: "f" + i + "-" + n, type: "input", content: "foreground", whenBusy: "followUp" }), ctx)
					app.engine.resume()
					const ticket = await app.engine.submission(id, ctx)
					assert.equal((await ticket.wait(ctx)).status, "done")
					times.push(performance.now() - at)
				}
				const joined = await children.wait(chat, ids, "all", ctx)
				assert(joined.every((row) => row.text === "ack"))
			}),
		)
		const ms = performance.now() - begin
		assert.equal(models.faux.state.callCount, active * 10)
		now = spec.at
		app.engine.resume()
		await app.engine.waitForTask(sleeping[0], ctx)
		await app.engine.waitForIdle(ctx)
		const calls = models.faux.state.callCount
		assert.equal(calls, active * 10 + 1)
		const remaining = await Promise.all(sleeping.slice(1).map((id) => app.engine.getTask(id, ctx)))
		assert(remaining.every((row) => row.state.status === "sleeping"))
		const rows = await sched.bind(app.engine).list(await app.engine.conversation(chats[0], ctx), ctx)
		assert.equal(rows[0].status, "due")
		return {
			sleeping: count,
			active,
			setupMs: Math.round(setup),
			reopenMs: Math.round(opened),
			elapsedMs: Math.round(ms),
			activeTurnMs: percentiles(times),
			children: active * 2,
			woken: 1,
			calls,
		}
	} finally {
		await app.close()
	}
}
const dir = await mkdtemp(join(tmpdir(), "meta-harness-profile-"))
try {
	console.log(JSON.stringify({ dormant: await dormant(join(dir, "dormant.db"), 990, 10) }))
	const full = await promptProfile(false),
		split = await promptProfile(true)
	console.log(JSON.stringify({ prompt: { full, split } }))
	assert(split.writes < full.writes)
	console.log(JSON.stringify({ recovery: await recoveryProfile() }))
	console.log(JSON.stringify({ discovery: await discoveryProfile(nodeSqlite(join(dir, "history.db"))) }))
	for (const count of [1, 8, 32, 64, 128]) console.log(JSON.stringify({ memory: await stress(count, 8, memoryStorage) }))
	for (const count of [16, 64]) console.log(JSON.stringify({ sqlite: await stress(count, 8, nodeSqlite(join(dir, "stress-" + count + ".db"))) }))
} finally {
	await rm(dir, { recursive: true, force: true })
}
