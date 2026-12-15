import type { Context } from "@earendil-works/chord/context"
import type { PromptInput, PromptSection } from "@earendil-works/pi-durable"

/** Split a single authorized host read into individually patchable Pi sections. Keep keys and order fixed,
 * place frequently changing context last, and return undefined to remove a section.
 * @param keys - Ordered section keys unique in this registry.
 * @param render - Fresh per-preparation snapshot. The host still gates provider access if this throws.
 */
export function promptSections<const Key extends string>(keys: readonly Key[], render: (input: PromptInput, context: Context) => Promise<Record<Key, string | undefined>>): PromptSection[] {
	if (new Set(keys).size !== keys.length) throw new Error("Duplicate prompt section key")
	const snapshots = new WeakMap<PromptInput, ReturnType<typeof render>>()
	return keys.map((key) => ({
		key,
		tag: false,
		/** Read the same snapshot for all sections within this preparation.
		 * @param input - Pi's request-local render input.
		 * @param context - Request cancellation.
		 */
		async render(input, context) {
			let snapshot = snapshots.get(input)
			if (!snapshot) {
				snapshot = Promise.resolve().then(() => render(input, context))
				snapshots.set(input, snapshot)
			}
			return (await snapshot)[key]
		}
	}))
}

/** Use a reproducible tool order without mutating the host's registry.
 * @param tools - Only tools already authorized for the current agent.
 */
export function stableToolOrder<T extends { name: string }>(tools: readonly T[]): T[] {
	return [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

/** Pi normalizes input, cache hits and cache writes into disjoint counters.
 * @param usage - Normalized SDK usage, not the raw provider response.
 */
export function promptUsage(usage: { input: number; cacheRead: number; cacheWrite: number }) {
	const total = usage.input + usage.cacheRead + usage.cacheWrite
	return { total, cached: usage.cacheRead, written: usage.cacheWrite, hitRate: total ? usage.cacheRead / total : 0 }
}
