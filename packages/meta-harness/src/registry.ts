import { createRegistry, type Extension, type Registry, type RegistrySnapshot } from "@earendil-works/pi-durable"

export type ExtensionRegistry = Registry & {
	/** Capture one registration until it is replaced or removed. @param extension Exact installed instance. */
	capture(extension: Extension): { signal: AbortSignal; assertCurrent(): void }
}

/**
 * Publish a validated native registry snapshot in one step. Use only from the host's
 * reload boundary. Stop admitting work and drain any affected tasks before removing code.
 * @param extensions Trusted sources in stable order.
 * @param compose Pure, synchronous derivation of wrappers, labels or final policy guards.
 */
export function createExtensionRegistry(
	extensions: readonly Extension[] = [],
	compose: (sources: readonly Extension[]) => readonly Extension[] = sources => sources,
): ExtensionRegistry {
	const listeners = new Set<() => void>()
	const leases = new Map<string, AbortController>()
	let sources: readonly Extension[] = []
	let current: RegistrySnapshot
	let publishing = false

	/** Validate the entire candidate before revoking any registration. @param next Proposed sources. @param changed Explicit reinstall, even of the same object. */
	function publish(next: readonly Extension[], changed?: string) {
		if (publishing) throw new Error("Recursive registry update")
		publishing = true
		try {
			const candidate = createRegistry()
			const unique = new Set<string>()
			for (const extension of compose(Object.freeze(next.slice()))) {
				if (unique.has(extension.name)) throw new Error("Duplicate extension: " + extension.name)
				unique.add(extension.name)
				candidate.install(extension)
			}
			const snapshot = candidate.snapshot()
			for (const source of next) {
				if (snapshot.extension(source.name) !== source) throw new Error("Composition must retain each source extension")
			}
			const revoked: AbortController[] = []
			for (const [name, controller] of leases) {
				if (changed === name || current.extension(name) !== snapshot.extension(name)) {
					leases.delete(name)
					revoked.push(controller)
				}
			}
			sources = next
			current = snapshot
			for (const controller of revoked) controller.abort()
			for (const notify of [...listeners]) notify()
		} finally {
			publishing = false
		}
	}
	publish(extensions.slice())
	return {
		snapshot: () => current,
		/** Observe publications through Pi's registry contract. @param listener Synchronous observer. */
		subscribe(listener) {
			listeners.add(listener)
			return () => listeners.delete(listener)
		},
		/** Replace by name without changing source order. @param extension Trusted source. */
		install(extension) {
			const index = sources.findIndex(item => item.name === extension.name)
			const next = sources.slice()
			if (index === -1) next.push(extension)
			else next[index] = extension
			publish(next, extension.name)
		},
		/** Refuse to remove a replacement using a stale handle. @param extension Current source instance. */
		uninstall(extension) {
			if (!sources.includes(extension)) throw new Error("Extension is no longer installed")
			publish(sources.filter(item => item !== extension))
		},
		/** Pin an installed instance until invalidation. @param extension Expected source or derived guard. */
		capture(extension) {
			if (current.extension(extension.name) !== extension) throw new Error("Extension is no longer installed")
			let controller = leases.get(extension.name)
			if (!controller) {
				controller = new AbortController()
				leases.set(extension.name, controller)
			}
			const { signal } = controller
			return { signal, assertCurrent: () => signal.throwIfAborted() }
		},
	}
}
