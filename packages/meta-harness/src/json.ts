/** Canonical JSON identity; rejects lossy JSON (undefined, nonfinite numbers, custom objects, cycles).
 * @param value JSON payload to validate and compare, ignoring object key order.
 */
export function canonicalJson(value: unknown): string {
	const seen = new Set<object>()
	/** Encode one JSON value and reject invalid leaves. @param v - The current node. */
	const encode = (v: unknown): string => {
		if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v)
		if (typeof v === "number" && Number.isFinite(v)) return JSON.stringify(v)
		if (typeof v !== "object" || v === null || seen.has(v)) throw new TypeError("Expected acyclic JSON")
		seen.add(v)
		let result: string
		if (Array.isArray(v)) {
			result = "[" + Array.from(v, encode).join(",") + "]"
		} else {
			if (Object.getPrototypeOf(v) !== Object.prototype && Object.getPrototypeOf(v) !== null) throw new TypeError("Expected plain JSON object")
			result =
				"{" +
				Object.keys(v)
					.sort()
					.map((k) => JSON.stringify(k) + ":" + encode((v as Record<string, unknown>)[k]))
					.join(",") +
				"}"
		}
		seen.delete(v)
		return result
	}
	return encode(value)
}
