import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ConversationView } from "@earendil-works/pi-durable"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import { expect, it } from "vitest"
import type { Approval } from "../src/approvals.ts"

/** Observe a committed state, then detach without stopping durable work. @param response Live SSE response. @param matches State predicate. */
async function waitForView(response: Response, matches: (view: ConversationView) => boolean) {
	const reader = response.body!.getReader()
	let data = ""
	try {
		while (true) {
			const chunk = await reader.read()
			if (chunk.done) throw new Error("Stream ended before answer")
			data += new TextDecoder().decode(chunk.value)
			while (true) {
				const split = data.indexOf("\n\n")
				if (split === -1) break
				const frame = data.slice(0, split)
				data = data.slice(split + 2)
				if (!frame.startsWith("data: ")) continue
				const value = JSON.parse(frame.slice(6))
				if (matches(value.view)) return value
			}
		}
	} finally {
		await reader.cancel()
	}
}

/** Wait for an idle answer in the native view. @param response Live SSE response. @param needle Expected answer fragment. */
function waitForAnswer(response: Response, needle: string) {
	return waitForView(response, (view) => view.entries.some((entry) => entry.kind === "pi.assistant" && JSON.stringify(entry.model).includes(needle)) && !(view.docs["pi.live"] as { run?: unknown }).run)
}
/** Reattach to a pending durable decision. @param response Live SSE response. */
async function waitForApproval(response: Response): Promise<Approval> {
	const result = await waitForView(response, (view) => (view.docs["harness.approvals"] as { items?: Approval[] } | undefined)?.items?.some((item) => item.status === "pending") ?? false)
	return result.view.docs["harness.approvals"].items.find((item: Approval) => item.status === "pending")
}

it("runs the same harness on real workerd SQLite with auth, approvals, reconnect and restart persistence", async () => {
	const bundle = await build({ entryPoints: ["examples/cloudflare/worker.ts"], bundle: true, write: false, format: "esm", platform: "browser", target: "es2022", external: ["cloudflare:workers", "node:*"], logLevel: "silent" })
	const dir = await mkdtemp(join(tmpdir(), "harness-worker-"))
	const token = crypto.randomUUID()
	const options = {
		modules: [{ type: "ESModule" as const, path: "worker.mjs", contents: bundle.outputFiles![0]!.text }],
		compatibilityDate: "2026-07-21",
		compatibilityFlags: ["nodejs_compat"],
		durableObjects: { SESSIONS: { className: "ExampleSession", useSQLite: true } },
		durableObjectsPersist: dir,
		bindings: { EXAMPLE_TOKEN: token }
	}
	let mf: Miniflare | undefined
	/** Dispatch using a fresh request and fixed isolated identity. @param path API path. @param init Request options. */
	const call = (path: string, init: { method?: string; body?: string; headers?: Record<string, string> } = {}) => mf!.dispatchFetch(`http://example.com${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...init.headers } })
	try {
		mf = new Miniflare(options)
		expect((await mf.dispatchFetch("http://example.com/api/events")).status).toBe(401)
		const payload = JSON.stringify({ kind: "send", content: "/remember survives a Worker restart", requestId: "worker-input" })
		const admitted = await call("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: payload })
		expect(admitted.status).toBe(200)
		const receipt = await admitted.json()
		const pending = await waitForApproval((await call("/api/events")) as unknown as Response)
		await mf.dispose()
		mf = new Miniflare(options)
		const restored = await waitForApproval((await call("/api/events")) as unknown as Response)
		expect(restored).toEqual(pending)
		expect((await call("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "approval", id: pending.id, decision: "allow-once" }) })).status).toBe(200)
		await waitForAnswer((await call("/api/events")) as unknown as Response, "Saved in this conversation")
		await mf.dispose()
		mf = new Miniflare(options)
		const duplicate = await call("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: payload })
		expect(await duplicate.json()).toEqual(receipt)
		expect((await call("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "send", content: "/recall", requestId: "recall" }) })).status).toBe(200)
		await waitForAnswer((await call("/api/events")) as unknown as Response, "survives a Worker restart")
		const scheduled = await call("/api/command", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: "schedule", spec: { kind: "once", requestId: "worker-wake", title: "Alarm", text: "woken by durable alarm", at: Date.now() + 500 } }) })
		expect(scheduled.status).toBe(200)
		await waitForAnswer((await call("/api/events")) as unknown as Response, "woken by durable alarm")
		const schedules = (await (await call("/api/schedules")).json()) as { status: string }[]
		expect(schedules[0]?.status).toBe("due")
		const diagnostics = await (await call("/api/diagnostics")).text()
		expect(diagnostics).toContain('"scope":"conversation"')
		expect(diagnostics).not.toContain("survives a Worker restart")
		const settings = (await (await call("/api/settings")).json()) as { current: { compaction: { enabled: boolean } } }
		expect(settings.current.compaction.enabled).toBe(true)
	} finally {
		await mf?.dispose()
		await rm(dir, { recursive: true, force: true })
	}
}, 30000)
