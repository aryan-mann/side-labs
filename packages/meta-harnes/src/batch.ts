/** Host policy for a batch of operations requested together. Only explicitly independent reads can overlap. */
export interface ToolBatch<Call, Result> {
	readonly maxParallelReads: number
	/** Classify using the host's authorized catalog. @param call - Original invocation. */
	readonly isIndependentRead: (call: Call) => boolean
	/** Run one invocation. @param call - Original invocation. @param index - Stable request position for idempotency. */
	readonly execute: (call: Call, index: number) => Promise<Result>
	/** Stop at a blocking result. Operations that can block must be classified as serial. @param result - Ordered outcome. */
	readonly pauses?: (result: Result) => boolean
	readonly signal?: AbortSignal
}

/**
 * Run contiguous independent reads in bounded groups. Writes and unknown operations are
 * serial barriers. Outcomes and idempotency positions retain input order. Represent
 * recoverable tool failures as outcomes, throw to abort the remaining work.
 * @param calls - Host-validated operations in model order.
 * @param batch - Execution, classification, cancellation and pause policy.
 */
export async function executeToolBatch<Call, Result>(calls: readonly Call[], batch: ToolBatch<Call, Result>): Promise<Result[]> {
	const { maxParallelReads, signal } = batch
	if (!Number.isSafeInteger(maxParallelReads) || maxParallelReads < 1) throw new RangeError("maxParallelReads must be a positive integer")
	const results: Result[] = []
	for (let start = 0; start < calls.length; ) {
		signal?.throwIfAborted()
		let end = start
		while (end < calls.length && end - start < maxParallelReads && batch.isIndependentRead(calls[end]!)) end++
		if (end === start) end++
		const group = await Promise.all(calls.slice(start, end).map((call, offset) => batch.execute(call, start + offset)))
		for (const result of group) {
			results.push(result)
			if (batch.pauses?.(result)) return results
		}
		start = end
	}
	return results
}
