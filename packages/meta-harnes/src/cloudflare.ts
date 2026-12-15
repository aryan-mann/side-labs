import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context"
import type { Wake } from "@earendil-works/pi-durable"
import type { SqliteStorageOptions } from "@earendil-works/pi-durable/storage/sqlite"
import { type DurableObjectSqliteStorage, openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare"
import type { StorageProvider } from "./storage.js"
import { AgentHarness, type AgentHarnessOptions } from "./harness.js"

/** Minimal platform boundary; does not import cloudflare:workers into the portable library. */
export type AlarmStorage = {
	getAlarm(): Promise<number | null>
	setAlarm(at: number): Promise<void>
	deleteAlarm(): Promise<void>
}
export type DurableObjectHost = {
	readonly storage: DurableObjectSqliteStorage & AlarmStorage
	/** Must invalidate/reset the instance, not merely log a failed alarm write. */
	abort(reason: string): void
}

/** Ordered alarm writes prevent an older delete from racing a newer wake. */
export class RecoveryAlarms {
	private pending: Promise<void> = Promise.resolve()
	private reserveUntil: number | undefined
	private readonly storage: AlarmStorage
	private readonly now: () => number
	private readonly heartbeatMs: number

	/** Create an alarm driver. @param storage Native platform alarm API. @param now Shared epoch clock. @param heartbeatMs Recovery deadline while work is active. */
	constructor(storage: AlarmStorage, now: () => number = Date.now, heartbeatMs = 60_000) {
		if (!Number.isSafeInteger(heartbeatMs) || heartbeatMs < 1000) throw new Error("Invalid recovery heartbeat")
		this.storage = storage
		this.now = now
		this.heartbeatMs = heartbeatMs
	}

	/** Reserve one recovery alarm before an operation can commit work. Never postpone an earlier alarm. */
	reserve(): Promise<void> {
		this.reserveUntil = Math.min(this.reserveUntil ?? Infinity, this.now() + this.heartbeatMs)
		return this.write(async () => {
			const current = await this.storage.getAlarm()
			const at = this.reserveUntil ?? this.now() + this.heartbeatMs
			if (current === null || current > at) await this.storage.setAlarm(at)
		})
	}

	/** Update from latest durable state; a pre-admission reservation survives transient idle callbacks. @param current Read current wake state when the serialized write executes. */
	update(current: () => Wake): Promise<void> {
		return this.write(async () => {
			const wake = current()
			const deadlines = [wake.at, wake.active ? this.now() + this.heartbeatMs : undefined, this.reserveUntil].filter((at): at is number => at !== undefined)
			if (deadlines.length) {
				const at = Math.min(...deadlines)
				const existing = await this.storage.getAlarm()
				if (existing === null || existing > at) await this.storage.setAlarm(at)
			} else await this.storage.deleteAlarm()
		})
	}

	/** Consume the reservation on native alarm delivery; future sleeps remain in the durable engine. */
	fired(): void {
		this.reserveUntil = undefined
	}

	/** Serialize writes and keep failures observable. @param operation One platform alarm write. */
	private write(operation: () => Promise<void>): Promise<void> {
		const next = this.pending.then(operation)
		this.pending = next.catch(() => undefined)
		return next
	}
}

/**
 * Open Pi tables inside a SQLite Durable Object. The host retains the platform binding.
 * @param storage - Storage of the authorized object.
 * @param options - Optional fixed namespace for Pi tables.
 */
export function durableObjectSqlite(storage: DurableObjectSqliteStorage, options: SqliteStorageOptions = {}): StorageProvider {
	const { prefix } = options
	return () => openDurableObjectSqliteStorage(storage, { prefix })
}

/** Storage defaults to this object's SQLite tables. Initialization runs before resume on every reopen. */
export type CloudflareHarnessOptions = Omit<AgentHarnessOptions, "onWake" | "beforeWork"> & {
	readonly storage?: StorageProvider
	readonly initialize?: (harness: AgentHarness) => void | Promise<void>
}

/** Opened object session; the host forwards its native alarm() here. */
export type CloudflareHarness = {
	readonly harness: AgentHarness
	alarm(repair?: () => Promise<void>): Promise<void>
}

/**
 * Open inside DurableObject.blockConcurrencyWhile. Arms recovery before open and before mutations;
 * resumes persisted work and uses native alarms rather than keeping sleep timers alive.
 * The outer app MUST authenticate/authorize before selecting an object's tenant/session ID.
 * @param host SQLite-backed Durable Object storage and fatal reset boundary.
 * @param options Platform-independent app composition.
 * @param context Cancellation of opening.
 */
export async function openCloudflareHarness(host: DurableObjectHost, options: CloudflareHarnessOptions, context: Context = BACKGROUND_CONTEXT): Promise<CloudflareHarness> {
	const { initialize, storage = durableObjectSqlite(host.storage), ...composition } = options
	const alarms = new RecoveryAlarms(host.storage, options.now)
	await alarms.reserve()
	let harness: AgentHarness | undefined
	try {
		harness = await AgentHarness.open(
			storage,
			{
				...composition,
				beforeWork: () => alarms.reserve(),
				onWake: (wake) => {
					void alarms.update(() => harness?.engine.wake() ?? wake).catch(() => host.abort("Harness alarm write failed"))
				}
			},
			context
		)
		const opened = harness
		void opened.engine.closed.then((end) => {
			if (end.kind === "failed") host.abort("Harness storage failed")
		})
		// Bind host extensions before persisted tasks can replay after eviction.
		await initialize?.(opened)
		await opened.resume()
		return {
			harness: opened,
			/** Resume after eviction or a due sleep. Arm the next recovery before running anything. @param repair - Ordered host reconciliation before waking the engine. */
			async alarm(repair) {
				alarms.fired()
				await alarms.update(() => ({ ...opened.engine.wake(), active: true }))
				await repair?.()
				opened.engine.resume()
				await alarms.update(() => opened.engine.wake())
			}
		}
	} catch (error) {
		if (harness) await harness.close(BACKGROUND_CONTEXT).catch(() => undefined)
		throw error
	}
}
