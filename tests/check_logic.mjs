import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const src = fs.readFileSync(new URL("../contents/ui/clock_logic.js", import.meta.url), "utf8")
    .replace(/^\.pragma library\s*\n/, "")
const ctx = {}
vm.runInNewContext(src, ctx)

assert.equal(ctx.formatTimer(0), "00:00")
assert.equal(ctx.formatTimer(100), "00:01")
assert.equal(ctx.formatTimer(65000), "01:05")
assert.equal(ctx.formatTimer(3661000), "01:01:01")

assert.equal(ctx.formatStopwatch(0), "00:00.00")
assert.equal(ctx.formatStopwatch(61234), "01:01.23")
assert.equal(ctx.formatStopwatch(3661990), "1:01:01.99")

assert.equal(ctx.formatHM(7, 5), "07:05")
assert.equal(ctx.formatHM(-1, 65), "23:05")
assert.equal(ctx.adjustDuration(5000, -10000), 0)
assert.equal(ctx.adjustDuration(ctx.MAX_TIMER_MS, 60000), ctx.MAX_TIMER_MS)
assert.equal(ctx.adjustDuration(NaN, 1000), 0)

assert.equal(ctx.parseTimerInput("10"), 600000)
assert.equal(ctx.parseTimerInput("0.0001"), 1000)
assert.equal(ctx.parseTimerInput("1:30"), 90000)
assert.equal(ctx.parseTimerInput("1:02:03"), 3723000)
assert.equal(ctx.parseTimerInput("5м 30с"), 330000)
assert.equal(ctx.parseTimerInput("5мин 30сек"), 330000)
assert.equal(ctx.parseTimerInput("1 минуту 5 секунд"), 65000)
assert.equal(ctx.parseTimerInput("45s"), 45000)
assert.equal(ctx.parseTimerInput("5m 30"), -1)
assert.equal(ctx.parseTimerInput("5m foo"), -1)
assert.equal(ctx.parseTimerInput("bad"), -1)

assert.deepEqual({ ...ctx.parseAlarmTime("7:30") }, { hour: 7, minute: 30 })
assert.deepEqual({ ...ctx.parseAlarmTime("0730") }, { hour: 7, minute: 30 })
assert.deepEqual({ ...ctx.parseAlarmTime("9") }, { hour: 9, minute: 0 })
assert.equal(ctx.parseAlarmTime("25:00"), null)
assert.equal(ctx.parseAlarmTime("12:60"), null)

assert.deepEqual({ ...ctx.addMinutes(23, 58, 5) }, { hour: 0, minute: 3 })
assert.deepEqual({ ...ctx.addMinutes(0, 2, -5) }, { hour: 23, minute: 57 })

const now = new Date(2026, 11, 6, 8, 30, 15)
const alarm = { alarmId: "a1", hour: 8, minute: 30, active: true }
assert.equal(ctx.shouldTriggerAlarm(alarm, now, undefined), true)
assert.equal(ctx.shouldTriggerAlarm(alarm, now, ctx.minuteKey(now)), false)
assert.equal(ctx.shouldTriggerAlarm({ ...alarm, active: false }, now, undefined), false)

// Sleep catch-up: slept from 08:25 to 08:40, alarm at 08:30 should fire once
const beforeSleep = new Date(2026, 11, 6, 8, 25, 0).getTime()
const afterWake = new Date(2026, 11, 6, 8, 40, 0).getTime()
const missedKey = ctx.alarmTriggerKey(alarm, beforeSleep, afterWake, undefined)
assert.equal(missedKey, "2026-12-06 08:30")
assert.equal(ctx.alarmTriggerKey(alarm, beforeSleep, afterWake, missedKey), "")
assert.equal(ctx.alarmTriggerKey({ alarmId: "a2", hour: 8, minute: 20, active: true }, beforeSleep, afterWake, undefined), "")

// Before the spring-forward gap, yesterday's occurrence still uses the configured local hour.
const savedTZ = process.env.TZ
try {
    process.env.TZ = "America/New_York"
    const wake = new Date(2026, 2, 8, 1, 0).getTime()
    const overnightAlarm = { hour: 2, minute: 30, active: true }
    const beforeOccurrence = new Date(2026, 2, 7, 2, 15).getTime()
    const afterOccurrence = new Date(2026, 2, 7, 2, 45).getTime()
    assert.equal(ctx.alarmTriggerKey(overnightAlarm, beforeOccurrence, wake), "2026-03-07 02:30")
    assert.equal(ctx.alarmTriggerKey(overnightAlarm, afterOccurrence, wake), "")
} finally {
    if (savedTZ === undefined) delete process.env.TZ
    else process.env.TZ = savedTZ
}

const clean = ctx.sanitizeAlarms([
    { hour: 9, minute: 0, label: "Work", active: true },
    { hour: 7, minute: 15, label: "Wake", active: false },
    { hour: "bad", minute: 0 }
])
assert.equal(clean.length, 2)
assert.equal(clean[0].hour, 7)
assert.equal(clean[1].hour, 9)

// UTF-16 surrogate safety in sanitizeLabel / sanitizeAlarms / stripUnpairedSurrogates
const emojiCut = ctx.sanitizeAlarms([{ hour: 8, minute: 0, label: "x".repeat(59) + "🔥" }])
assert.equal(emojiCut.length, 1)
assert.equal(emojiCut[0].label, "x".repeat(59))
assert.doesNotThrow(() => encodeURIComponent(emojiCut[0].label))
assert.equal(ctx.sanitizeLabel("x".repeat(58) + "🔥" + "y"), "x".repeat(58) + "🔥")
assert.equal(ctx.stripUnpairedSurrogates("a\uD83Db\uDD25c\uD83D\uD83D\uDD25"), "abc🔥")
assert.doesNotThrow(() => encodeURIComponent(ctx.stripUnpairedSurrogates("\uD83D\uDD25\uD83D")))

// Unique alarmId assignment when missing or duplicated
const deduped = ctx.sanitizeAlarms([
    { alarmId: "a-1", hour: 9, minute: 0, active: true },
    { hour: 9, minute: 0, active: true },
    { alarmId: "a-1", hour: 10, minute: 0, active: true }
])
assert.equal(deduped.length, 3)
const ids = deduped.map(a => a.alarmId)
assert.equal(new Set(ids).size, 3)
assert.ok(ids.every(id => typeof id === "string" && id.length > 0))

const reservedId = ctx.sanitizeAlarms([
    { hour: 9, minute: 0, active: true },
    { alarmId: "a-0", hour: 10, minute: 0, active: true }
])
assert.equal(new Set(reservedId.map(a => a.alarmId)).size, 2)
assert.equal(reservedId[1].alarmId, "a-0")

// DST fall-back: retain same-day trigger keys across repeated local hour, clear prior dates
const keys = { a1: "2026-11-01 01:30", aOld: "2026-10-31 08:00" }
ctx.pruneTriggeredKeys(keys, "2026-11-01 01:31")
assert.equal(keys.a1, "2026-11-01 01:30")
assert.equal("aOld" in keys, false)
const repeatedHourDate = new Date(2026, 10, 1, 1, 30, 5)
assert.equal(ctx.shouldTriggerAlarm({ alarmId: "a1", hour: 1, minute: 30, active: true }, repeatedHourDate, keys.a1), false)
ctx.pruneTriggeredKeys(keys, "2026-11-02 00:00")
assert.equal("a1" in keys, false)

// Overflow & English full unit names in parseTimerInput
assert.equal(ctx.parseTimerInput("1 minute"), 60000)
assert.equal(ctx.parseTimerInput("5 minutes"), 300000)
assert.equal(ctx.parseTimerInput("1 second"), 1000)
assert.equal(ctx.parseTimerInput("30 seconds"), 30000)
assert.equal(ctx.parseTimerInput("9".repeat(315) + "h"), ctx.MAX_TIMER_MS)
assert.equal(ctx.parseTimerInput("9".repeat(315) + ":00"), ctx.MAX_TIMER_MS)
assert.equal(ctx.parseTimerInput("9".repeat(315)), ctx.MAX_TIMER_MS)

// Safe non-finite / non-number / fractional handling
assert.equal(ctx.formatTimer(NaN), "00:00")
assert.equal(ctx.formatTimer(Infinity), "00:00")
assert.equal(ctx.formatTimer(-Infinity), "00:00")
assert.equal(ctx.formatTimer(new Date(0)), "00:00")
assert.equal(ctx.formatStopwatch(NaN), "00:00.00")
assert.equal(ctx.formatStopwatch(Infinity), "00:00.00")
assert.equal(ctx.formatStopwatch(new Date(0)), "00:00.00")
assert.equal(ctx.formatHM(NaN, Infinity), "00:00")
assert.equal(ctx.formatHM(0.5, 0.5), "00:00")
assert.equal(ctx.formatHM(new Date(0), "bad"), "00:00")
assert.deepEqual({ ...ctx.addMinutes(8, 30, NaN) }, { hour: 8, minute: 30 })
assert.deepEqual({ ...ctx.addMinutes(new Date(0), 5, 10) }, { hour: 0, minute: 15 })
assert.equal(ctx.adjustDuration(new Date(0), 1000), 0)
assert.equal(ctx.adjustDuration(1000, new Date(0)), 0)

console.log("clock_logic.js: all checks passed")
