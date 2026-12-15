import type { Context } from "@earendil-works/chord/context"
import { MemoryStorage, type Storage } from "@earendil-works/pi-durable"

/**
 * Allocate one exclusive Pi session. A provider can be reused after the prior harness closes.
 * It must release partial resources if acquisition fails. Returned storage transfers to the
 * harness, including on startup failure. close must tolerate repeated cleanup.
 * @param context - Cancellation and tracing for this acquisition.
 */
export type StorageProvider = (context: Context) => Storage | Promise<Storage>

/** Allocate a fresh ephemeral store on every open. */
export function memoryStorage(): Storage {
	return new MemoryStorage()
}
