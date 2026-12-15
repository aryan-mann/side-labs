import { createObserver, type Observer } from "./observe.js"

export type Artifact = { id: string; text: string; bytes: number; expiresAt: number }
export type ArtifactStorage = {
	/** Store under an immutable invocation key. Enforce any aggregate quota within the same scope. */
	put: (artifact: Artifact) => Promise<void> | void
	get: (id: string) => Promise<Artifact | undefined> | Artifact | undefined
}
export type ArtifactOptions = {
	storage: ArtifactStorage
	inlineBytes: number
	maxBytes: number
	ttlMs: number
	previewChars?: number
	pageChars?: number
	now?: () => number
	observer?: Observer
}

/** Bound tool text for the prompt while leaving the complete value available to programs by reference.
 * @param options Tenant-scoped store and limits. Paging uses UTF-16 offsets for JS string concatenation.
 */
export function createArtifacts(options: ArtifactOptions) {
	const { storage, inlineBytes, maxBytes, ttlMs, previewChars = 800, pageChars = 8192, now = Date.now } = options
	if (
		[inlineBytes, maxBytes, ttlMs, previewChars, pageChars].some((v) => !Number.isSafeInteger(v) || v <= 0) ||
		inlineBytes > maxBytes ||
		pageChars > 65536 ||
		previewChars > 65536
	)
		throw new RangeError("Invalid artifact limits")
	const emit = createObserver(...(options.observer ? [options.observer] : []))
	const encoder = new TextEncoder()
	return {
		/** Return undefined for inline text, otherwise a bounded preview and reference or explicit overflow.
		 * @param id Stable, opaque invocation key. @param text Original text.
		 */
		async capture(id: string, text: string) {
			if (text.length * 3 <= inlineBytes) return
			const bytes = encoder.encode(text).length
			if (bytes <= inlineBytes) return
			const summary = { bytes, characters: text.length, preview: text.slice(0, previewChars), truncated: true }
			if (bytes > maxBytes) {
				emit({ kind: "artifact", operation: "overflow", bytes })
				return { ...summary, overByBytes: bytes - maxBytes }
			}
			const expiresAt = now() + ttlMs
			await storage.put({ id, text, bytes, expiresAt })
			emit({ kind: "artifact", operation: "write", bytes })
			return { ...summary, artifactId: id, expiresAt }
		},
		/** Read a bounded page, rejecting expired keys even before garbage collection.
		 * @param id Opaque invocation key. @param offset Character offset. @param limit Requested character count.
		 */
		async read(id: string, offset = 0, limit = pageChars) {
			if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > pageChars)
				throw new RangeError("Expected nonnegative offset and limit between 1 and " + pageChars)
			const record = await storage.get(id)
			if (!record || record.id !== id || record.expiresAt <= now()) {
				emit({ kind: "artifact", operation: "miss", bytes: 0 })
				throw new Error("Artifact unavailable or expired")
			}
			const text = record.text.slice(offset, offset + limit)
			const next = offset + text.length
			emit({ kind: "artifact", operation: "read", bytes: encoder.encode(text).length })
			return { text, offset, nextOffset: next < record.text.length ? next : null, characters: record.text.length }
		},
	}
}
