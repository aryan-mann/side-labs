// bun examples/bun.ts [--demo | "check my tasks and calendar"]
import { createInterface } from "node:readline"
import { obj } from "@earendil-works/pi-schema"
import {
	AgentHarness, ApprovalsDoc, BACKGROUND_CONTEXT as ctx, createToolPermissions, createObserver, createToolIntent, defineExtension,
	defineTool, guardProvider, memoryStorage, observeHarness,
} from "@side-labs/meta-harness"
import {
	createLoopFixture, createTestModels, fauxAssistantMessage, fauxToolCall, withStreamFaults,
} from "@side-labs/meta-harness/testing"

const topics = ["tasks", "calendar", "notes"] as const
const data = {
	tasks: "Pick up the bike before 5 pm.",
	calendar: "The afternoon is free after 3 pm.",
	notes: "The bike shop closes early on Fridays.",
}
const color = process.stdout.isTTY && !("NO_COLOR" in process.env)
/** Style a terminal label. @param code ANSI style. @param text Plain text. */
function paint(code: number, text: string) {
	return color ? `\x1b[${code}m${text}\x1b[0m` : text
}
const prompt = paint(36, "you  › ")
const help = `  Ask about tasks, calendar or notes. Try “plan my day”.
  /loop 42    replay a seeded mix of tool calls
  /retry      disconnect after the first tool
  /stall      let a stream time out after the first tool
  /repair     recover from a bad tool argument
  /ask        wait for approval, then type messages to queue them
  /allow      approve the mock action      /deny   decline
  /queue      show drafts    /edit 1 text   /send 1,2
  /stop       keep drafts    /resume        /interrupt text
  /history    inspect the current conversation
  /help       show commands      /exit   quit`

let calls = 0
const tools = topics.map(topic => defineTool({
	name: "read_" + topic,
	description: "Read synthetic " + topic,
	parameters: obj({}),
	/** Return the local sample and count actual executions, including repeats. */
	async execute() {
		console.log(paint(36, "  ↳ ") + "read_" + topic)
		calls++
		return { output: [{ type: "text", text: data[topic] }] }
	},
}))
/** Request one labeled synthetic read. @param topic One of the local sample sources. */
function read(topic: string) {
	return fauxToolCall("read_" + topic, { intent: "Check " + topic })
}
const loop = createLoopFixture({
	topics, read,
	/** Ask for an invalid label so Pi rejects it before dispatch. */
	invalid: () => [fauxToolCall("read_tasks", { intent: 123 })],
})
const fixture = createTestModels([])
let attempts = 0
const observer = createObserver(sample => {
	if (sample.kind === "stream") {
		attempts++
		if (sample.outcome !== "complete") console.log(paint(33, `  ! stream ${sample.outcome} · ${Math.round(sample.ms)} ms`))
	}
	if (sample.kind === "run" && sample.phase === "retry") console.log(paint(33, "  ↻ retrying generation"))
	if (sample.kind === "tool" && sample.outcome !== "ok") console.log(paint(33, "  ! tool " + sample.outcome))
})
const approve = defineTool({
	name: "save_plan", description: "Simulate saving a plan", parameters: obj({}),
	/** Trace the mock action without writing data. */
	async execute() {
		console.log(paint(36, "  ↳ save_plan (simulated)"))
		return { output: [{ type: "text", text: "Saved" }] }
	},
})
const catalog = [...tools, approve]
const permissions = createToolPermissions({
	/** Only the synthetic save needs a human. @param call The current tool. */
	authorize(call) {
		return call.name === approve.name
			? { kind: "ask", revision: "demo", summary: "Save today's plan to the demo account?", ttlMs: 300_000 }
			: { kind: "allow", revision: "demo" }
	},
})
const app = await AgentHarness.open(memoryStorage, {
	...fixture,
	settings: { retry: { maxRetries: 1, baseDelayMs: 100 } },
	extensions: [createToolIntent(catalog), observeHarness(observer), defineExtension({ name: "demo", tools: catalog }), permissions.forTools(catalog)],
	/** Make the approval request observable from the first turn. @param tx Creation. @param record New chat. */
	async conversationCreated(tx, record) { await tx.doc(ApprovalsDoc, record.id) },
})

const service = permissions.bind(app.engine)

/** Print a bounded single-line preview. @param text Display text. */
function preview(text: string) {
	return text.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 120)
}

/** Drive the real permission and queue APIs. @param input One terminal command. */
async function controls(input: string) {
	const chat = await app.root()
	const { items, runId } = await chat.queue.snapshot()
	const [cmd, ...rest] = input.split(/\s+/)
	if (cmd === "/ask" && !runId && !items.length) {
		fixture.faux.setResponses([
			fauxAssistantMessage(fauxToolCall(approve.name, { intent: "Save today's plan" }), { stopReason: "toolUse" }),
			fauxAssistantMessage("Done"),
		])
		const watch = await app.engine.watchDoc(ApprovalsDoc, chat.id, ctx)
		if (!watch) throw new Error("Missing approval state")
		try {
			const waiting = new Promise<string>(resolve => {
				watch.start(async update => {
					if (update.kind !== "value") return
					const pending = update.value.items.find(item => item.status === "pending")
					if (pending) resolve(pending.summary)
				})
			})
			const ticket = await chat.send(input, crypto.randomUUID())
			const status = await Promise.race([waiting, ticket.wait(ctx).then(() => "Request ended")])
			console.log(paint(33, "  " + status), " /allow · /deny · type to queue · /stop")
		} finally { await watch.stop() }
		return true
	}
	const edit = /^\/edit (\d+) (.+)$/.exec(input)
	if (cmd === "/stop" && runId) await chat.stop({ queue: "hold", runId })
	else if (edit && items[Number(edit[1]) - 1]) await chat.queue.edit(items[Number(edit[1]) - 1]!, edit[2]!)
	else if (cmd === "/queue") { /* show the snapshot below */ }
	else if (cmd === "/resume" || cmd === "/allow" || cmd === "/deny" || cmd === "/send" || cmd === "/interrupt") {
		const ask = (await service.list(chat.raw, ctx)).find(item => item.status === "pending")
		fixture.faux.setResponses(Array.from({ length: items.length + 2 }, () => ({ messages }) => {
			const last = messages.at(-1)
			const text = last?.role === "user" ? last.content : undefined
			const message = typeof text === "string" ? text : text?.map(piece => piece.type === "text" ? piece.text : "").join(" ")
			const reply = preview(message ?? (last?.role === "toolResult" && last.isError ? "Declined" : "Done"))
			console.log(paint(32, "mock › ") + reply)
			return fauxAssistantMessage(reply)
		}))
		if (cmd === "/resume" && !runId && items.length) await chat.queue.resume(crypto.randomUUID())
		else if (cmd === "/send" && rest.length) {
			const positions = new Set(rest.join("").split(",").map(Number))
			const chosen = items.filter((_, i) => positions.has(i + 1))
			if (chosen.length !== positions.size) throw new Error("Unknown draft number")
			await chat.queue.send(runId, chosen, crypto.randomUUID())
		} else if (cmd === "/interrupt" && runId && rest.length) await chat.queue.interrupt(runId, rest.join(" "), crypto.randomUUID())
		else if ((cmd === "/allow" || cmd === "/deny") && ask) await service.decide(chat.raw, ask.id, cmd === "/allow" ? "allow-once" : "deny", ctx)
		else throw new Error("No matching action. Try /ask or /queue.")
		await chat.raw.waitForIdle(ctx)
	} else if (runId && !input.startsWith("/")) await chat.enqueue(input, crypto.randomUUID())
	else if (runId || items.length) {
		console.log("  /queue · /edit 1 text · /send 1,2", runId ? "· /allow · /deny · /stop" : "· /resume")
		return true
	} else return false
	const current = await chat.queue.snapshot()
	console.log(paint(2, "  " + (current.runId ? "Running" : "Idle") + " · " + current.items.length + " queued"))
	current.items.forEach((item, i) => console.log("  " + (i + 1) + "  " + preview(String(item.content))))
	return true
}

/** Run one prompt through the same conversation. @param input Trimmed CLI input. */
async function turn(input: string) {
	const chat = await app.root()
	if (input === "/history") {
		for (const m of (await chat.raw.context(ctx)).messages) {
			if (m.role === "system") continue
			const content = typeof m.content === "string" ? m.content : m.content.map(p =>
				p.type === "text" ? p.text : p.type === "toolCall" ? p.name : ""
			).join(" ")
			console.log(paint(2, m.role.padEnd(12)), content.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 100))
		}
		return
	}
	if (input === "/help") return console.log(help)
	if (await controls(input)) return
	const seeded = /^\/loop(?: (\d{1,9}))?$/.exec(input)
	const fault = input === "/retry" ? "disconnect" : input === "/stall" ? "stall" : undefined
	if (input.startsWith("/") && !seeded && !fault && input !== "/repair") {
		console.log("Unknown command. See /help.")
		return
	}
	const selected = topics.filter(topic => input.toLowerCase().includes(topic.replace(/s$/, "")) || /\b(day|all)\b/i.test(input))
	const scenario = seeded ? `fixture:loop ${seeded[1] ?? 42}` : input === "/repair" ? "fixture:loop 1 invalid" : undefined
	fixture.models.setProvider(guardProvider(
		withStreamFaults(fixture.faux.provider, fault ? ["pass", fault] : []),
		{ idleMs: 900, observer },
	))
	fixture.faux.setResponses(scenario
		? Array.from({ length: 6 }, () => ({ messages }) => loop(scenario, messages)!)
		: [
			fauxAssistantMessage((selected.length ? selected : ["tasks"]).map(read), { stopReason: "toolUse" }),
			({ messages }) => {
				const results = messages.slice(messages.map(m => m.role).lastIndexOf("user") + 1).filter(m => m.role === "toolResult")
				return fauxAssistantMessage(results.flatMap(m => m.content.map(p => p.type === "text" ? p.text : "")).join(" "))
			},
		])
	calls = attempts = 0
	const start = performance.now()
	const receipt = await chat.send(input, crypto.randomUUID())
	const accepted = performance.now() - start
	const result = await receipt.wait(ctx)
	const elapsed = performance.now() - start
	if (result.status === "done") {
		const last = (await chat.raw.context(ctx)).messages.at(-1)
		if (last?.role === "assistant") {
			const text = last.content.map(p => p.type === "text" ? p.text : "").join("")
			console.log(paint(32, "mock › ") + (scenario ? text.split("\n")[0] : text))
		}
	} else console.log(paint(31, "  " + result.status))
	console.log(paint(2, `  ${accepted.toFixed(1)} ms to accept · ${elapsed.toFixed(1)} ms total · streams ${attempts} · tool executions ${calls}\n`))
}

try {
	await app.resume()
	console.log(paint(1, "meta-harness") + paint(2, "   /   mock provider   /   in memory\n"))
	const arg = process.argv.slice(2).join(" ").trim()
	if (arg) {
		for (const input of arg === "--demo" ? ["Plan my day", "/retry", "/repair", "/loop 42", "/ask", "First idea", "Second idea", "/edit 1 Edited idea", "/stop", "/resume", "/ask", "/allow"] : [arg]) {
			console.log(prompt + input.replace(/[\x00-\x1f\x7f-\x9f]/g, " "))
			await turn(input)
		}
	} else {
		const rl = createInterface({ input: process.stdin, output: process.stdout, prompt })
		try {
			if (rl.terminal) {
				console.log(help + "\n")
				rl.prompt()
			}
			for await (const line of rl) {
				const input = line.trim()
				if (input === "/exit" || input === "/quit") break
				if (input) {
					try { await turn(input) }
					catch (error) { console.log(paint(33, preview(String(error)))) }
				}
				if (rl.terminal) rl.prompt()
			}
		} finally {
			rl.close()
		}
	}
} finally {
	await app.close()
}
