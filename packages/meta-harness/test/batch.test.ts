import { expect, it } from "vitest"
import { executeToolBatch } from "../src/index.js"

it("runs bounded reads, enforces write barriers and retains original positions across a pause", async () => {
	const trace: string[] = []
	let release!: () => void
	const held = new Promise<void>((resolve) => {
		release = resolve
	})
	const calls = ["read", "read", "read", "write", "read", "wait", "write"]
	const results = await executeToolBatch(calls, {
		maxParallelReads: 2,
		isIndependentRead: (call) => call === "read",
		execute: async (call, index) => {
			trace.push("start" + index)
			if (index === 0) await held
			if (index === 1) release()
			trace.push("end" + index)
			return { index, call }
		},
		pauses: (result) => result.call === "wait"
	})
	expect(trace).toEqual(["start0", "start1", "end1", "end0", "start2", "end2", "start3", "end3", "start4", "end4", "start5", "end5"])
	expect(results.map((result) => result.index)).toEqual([0, 1, 2, 3, 4, 5])
})

it("never starts a later write after cancellation or an invalid concurrency limit", async () => {
	const controller = new AbortController()
	const seen: string[] = []
	const options = {
		maxParallelReads: 4,
		isIndependentRead: () => false,
		signal: controller.signal,
		execute: async (call: string) => {
			seen.push(call)
			controller.abort()
		}
	}
	await expect(executeToolBatch(["write"], { ...options, maxParallelReads: 0 })).rejects.toThrow(RangeError)
	await expect(executeToolBatch(["first", "second"], options)).rejects.toThrow()
	expect(seen).toEqual(["first"])
})
