import { describe, expect, it } from "vitest"
import { type AlarmStorage, RecoveryAlarms } from "../src/cloudflare.ts"

/** In-memory platform alarm fixture, not a replacement for runtime integration. */
function alarmStorage() {
	let at: number | null = null
	const writes: (number | null)[] = []
	const storage: AlarmStorage = {
		async getAlarm() {
			return at
		},
		async setAlarm(value) {
			at = value
			writes.push(value)
		},
		async deleteAlarm() {
			at = null
			writes.push(null)
		}
	}
	return { storage, writes, value: () => at }
}

describe("Cloudflare recovery fence", () => {
	it("reserves before admission, survives idle callbacks, and preserves earlier sleeps", async () => {
		const fixture = alarmStorage()
		const alarms = new RecoveryAlarms(fixture.storage, () => 1000)
		await alarms.reserve()
		expect(fixture.value()).toBe(61000)
		await alarms.update(() => ({ active: false }))
		expect(fixture.value()).toBe(61000)
		await alarms.update(() => ({ active: false, at: 5000 }))
		expect(fixture.value()).toBe(5000)
		await alarms.reserve()
		expect(fixture.value()).toBe(5000)
		alarms.fired()
		await alarms.update(() => ({ active: false }))
		expect(fixture.value()).toBeNull()
	})

	it("serializes overlapping writes using latest durable state", async () => {
		const fixture = alarmStorage()
		const alarms = new RecoveryAlarms(fixture.storage, () => 1000)
		let wake = { active: false, at: 2000 }
		const first = alarms.update(() => wake)
		wake = { active: true, at: 3000 }
		const second = alarms.update(() => wake)
		await Promise.all([first, second])
		expect(fixture.value()).toBe(3000)
	})

	it("never postpones an earlier reservation or native alarm as time advances", async () => {
		const fixture = alarmStorage()
		let now = 1000
		const alarms = new RecoveryAlarms(fixture.storage, () => now)
		await alarms.reserve()
		now = 4000
		await alarms.reserve()
		await alarms.update(() => ({ active: true, at: 100000 }))
		expect(fixture.value()).toBe(61000)
		await fixture.storage.setAlarm(5000)
		await alarms.update(() => ({ active: false, at: 7000 }))
		expect(fixture.value()).toBe(5000)
	})

	it("does not hide platform failures", async () => {
		const fixture = alarmStorage()
		fixture.storage.setAlarm = async () => {
			throw new Error("storage unavailable")
		}
		const alarms = new RecoveryAlarms(fixture.storage)
		await expect(alarms.reserve()).rejects.toThrow("storage unavailable")
	})
})
