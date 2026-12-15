import type { Context } from "@earendil-works/chord/context"
import { defineDoc, type ConversationId, type Cursor, type EntryId, type Harness, type Tx } from "@earendil-works/pi-durable"
import { requestDigest } from "./queue.js"

export type CatalogPage = { query?: string; offset?: number; limit?: number }
type Listing = { toolName: string; label: string; group: string }

/** Rank all search terms, preserving the host's stable catalog order for ties. Never invokes tools.
 * @param catalog - Already filtered, compact labels without schemas or credentials.
 * @param page - Zero-based offset and count, bounded independently of provider validation.
 */
export function searchToolCatalog<T extends Listing>(catalog: readonly T[], page: CatalogPage = {}) {
	const { offset = 0, limit = 100, query = "" } = page
	if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200 || query.length > 256) throw new RangeError("Expected offset >= 0, limit 1–200 and at most 256 query characters")
	const text = query.trim().toLowerCase()
	const terms = text.split(/\s+/)
	const matches = !text
		? catalog
		: catalog
				.flatMap((item) => {
					const name = item.toolName.toLowerCase()
					const label = item.label.toLowerCase()
					const words = name + " " + label + " " + item.group.toLowerCase()
					if (!terms.every((term) => words.includes(term))) return []
					const rank = name === text ? 0 : name.startsWith(text) ? 1 : label.startsWith(text) ? 2 : terms.every((term) => name.includes(term)) ? 3 : 4
					return [{ item, rank }]
				})
				.sort((a, b) => a.rank - b.rank)
				.map(({ item }) => item)
	return { items: matches.slice(offset, offset + limit), total: matches.length, nextOffset: offset + limit < matches.length ? offset + limit : null }
}

/** Match literal names with * and ? without compiling untrusted regexps.
 * @param name - Catalog identity.
 * @param glob - Bounded shell pattern.
 */
function matchesGlob(name: string, glob: string): boolean {
	let i = 0,
		j = 0,
		star = -1,
		retry = 0
	while (i < name.length) {
		if (glob[j] === "*") {
			star = j++
			retry = i
		} else if (glob[j] === "?" || glob[j] === name[i]) {
			i++
			j++
		} else if (star >= 0) {
			j = star + 1
			i = ++retry
		} else return false
	}
	while (glob[j] === "*") j++
	return j === glob.length
}

/** Resolve explicit names first, then globs in catalog order. Reject ambiguous tool identities.
 * @param catalog - Visible definitions.
 * @param names - Requested exact identifiers.
 * @param globs - Requested patterns.
 */
export function selectToolContracts<T extends { toolName: string }>(catalog: readonly T[], names: readonly string[], globs: readonly string[] = []) {
	const byName = new Map(catalog.map((tool) => [tool.toolName, tool]))
	if (byName.size !== catalog.length) throw new Error("Duplicate tool name in visible catalog")
	const selected = new Set<T>()
	const missingNames: string[] = []
	for (const name of new Set(names)) {
		const tool = byName.get(name)
		if (tool) selected.add(tool)
		else missingNames.push(name)
	}
	const unmatchedGlobs: string[] = []
	for (const glob of new Set(globs)) {
		let found = false
		for (const tool of catalog) {
			if (!matchesGlob(tool.toolName, glob)) continue
			selected.add(tool)
			found = true
		}
		if (!found) unmatchedGlobs.push(glob)
	}
	return { tools: [...selected], missingNames, unmatchedGlobs }
}

type Revision = { name: string; revision: string }
export type DiscoveryState = { listed: boolean; described: Map<string, string> }
export type DiscoveryTools = { list: string; describe: string }

/** Bind the exact public wire contract and optional private source identity, never a permission grant.
 * @param tools - Definitions actually delivered to the model.
 * @param source - Stable non-secret origin (e.g. connector instance ID) for each tool.
 */
export async function descriptionMarker<T extends { toolName: string }>(tools: readonly T[], source?: (tool: T) => string | undefined) {
	const revisions = await Promise.all(
		tools.map(async (tool) => {
			return { name: tool.toolName, revision: await requestDigest([source?.(tool) ?? null, JSON.parse(JSON.stringify(tool))]) }
		})
	)
	return { kind: "describe" as const, revisions }
}

/** Fold a successful trusted result into a disposable discovery index. Ignore unrelated results and unversioned descriptions.
 * @param state - Mutable evidence for the current visible window.
 * @param tools - Host-registered discovery entry points.
 * @param name - Actual tool that produced the result.
 * @param details - Result metadata, never model text.
 */
export function observeDiscovery(state: DiscoveryState, tools: DiscoveryTools, name: string, details: unknown): void {
	if (!details || typeof details !== "object" || !("toolDiscovery" in details)) return
	const marker = details.toolDiscovery
	if (!marker || typeof marker !== "object" || !("kind" in marker)) return
	if (name === tools.list && marker.kind === "list") state.listed = true
	if (name !== tools.describe || marker.kind !== "describe" || !("revisions" in marker) || !Array.isArray(marker.revisions)) return
	for (const row of marker.revisions) {
		if (typeof row?.name !== "string" || row.name.length > 512 || typeof row.revision !== "string" || !/^[a-f0-9]{64}$/.test(row.revision)) continue
		state.described.delete(row.name)
		state.described.set(row.name, row.revision)
		if (state.described.size > 2048) state.described.delete(state.described.keys().next().value!)
	}
}

type Evidence = { listed: boolean; revisions: Revision[] }
type Index = { calls?: { id: string; name: string }[]; through?: EntryId; visible: Evidence; nested?: Evidence & { turn: string } }
/** Fresh evidence after an edit, compaction, or fork. */
function empty(): Evidence {
	return { listed: false, revisions: [] }
}
const Discovery = defineDoc<Index>({
	kind: "harness.discovery",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ visible: empty() }),
	checkpointWhen: () => true
})

/** Detach the mutable lookup from storage. @param evidence - Stored contract fingerprints. */
function unpack(evidence: Evidence): DiscoveryState {
	return { listed: evidence.listed, described: new Map(evidence.revisions.map(({ name, revision }) => [name, revision])) }
}
/** Keep only fingerprints in Pi. @param state - Current lookup. */
function pack(state: DiscoveryState): Evidence {
	return { listed: state.listed, revisions: Array.from(state.described, ([name, revision]) => ({ name, revision })) }
}

/** Inspect only unseen Pi entries. An edit can hide a prior contract, so discard evidence at every such boundary.
 * @param tx - Current Pi transaction.
 * @param id - Host-owned conversation.
 * @param tools - Trusted discovery identities.
 */
async function advance(tx: Tx, id: ConversationId, tools: DiscoveryTools) {
	const doc = await tx.doc(Discovery, id)
	const latest = await tx.latestEntryId(id)
	if (!latest || doc.through === latest) return doc
	const from = doc.through ?? (await tx.latestHeadMarker(id))?.id
	const query = { conversationId: id, minEntryId: from, order: "ascending" as const }
	let cursor: Cursor | undefined
	let state = unpack(doc.visible)
	let calls = new Map(doc.calls?.map(({ id, name }) => [id, name]))
	do {
		const page = await tx.scanEntries(query, 128, cursor)
		for (const entry of page.items) {
			if (entry.id === doc.through) continue
			if (entry.head !== undefined || entry.edits?.length) {
				state = unpack(empty())
				calls.clear()
				delete doc.nested
			}
			for (const message of entry.model ?? []) {
				// Pi drops unmatched results and keeps only the first result for each call.
				if (message.role === "assistant" && !["error", "aborted", "deferred"].includes(message.stopReason)) {
					calls = new Map(message.content.flatMap((block) => (block.type === "toolCall" && (block.name === tools.list || block.name === tools.describe) ? [[block.id, block.name] as const] : [])))
				}
				if (message.role !== "toolResult") continue
				const expected = calls.get(message.toolCallId)
				calls.delete(message.toolCallId)
				if (!message.isError && expected === message.toolName) observeDiscovery(state, tools, message.toolName, message.details)
			}
		}
		cursor = page.next
	} while (cursor)
	doc.calls = Array.from(calls, ([id, name]) => ({ id, name }))
	doc.through = latest
	doc.visible = pack(state)
	return doc
}

/** Read current discovery evidence, optionally merging same-turn nested tool results.
 * @param engine - Paused or live Pi engine.
 * @param id - Conversation being served.
 * @param tools - Stable registered discovery names.
 * @param context - Cancellation for this checkpoint.
 * @param nestedTurn - Trusted outer turn when executing inside an orchestration tool.
 */
export function readDiscovery(engine: Harness, id: ConversationId, tools: DiscoveryTools, context: Context, nestedTurn?: string) {
	return engine.commit(async (tx) => {
		const doc = await advance(tx, id, tools)
		const state = unpack(doc.visible)
		if (doc.nested && doc.nested.turn === nestedTurn) {
			state.listed ||= doc.nested.listed
			for (const { name, revision } of doc.nested.revisions) state.described.set(name, revision)
		}
		return state
	}, context)
}

/** Record successful nested discovery that Pi does not append to the main transcript.
 * @param engine - Pi engine.
 * @param id - Owning conversation.
 * @param tools - Trusted tool names.
 * @param context - Cancellation for this checkpoint.
 * @param turn - Outer turn identity.
 * @param name - Actual nested tool.
 * @param details - Successful nested result metadata.
 */
export function recordNestedDiscovery(engine: Harness, id: ConversationId, tools: DiscoveryTools, context: Context, turn: string, name: string, details: unknown) {
	return engine.commit(async (tx) => {
		const doc = await advance(tx, id, tools)
		const state = unpack(doc.nested?.turn === turn ? doc.nested : empty())
		observeDiscovery(state, tools, name, details)
		doc.nested = { turn, ...pack(state) }
	}, context)
}
