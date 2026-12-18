.pragma library

var MAX_TIMER_MS = (23 * 3600 + 59 * 60 + 59) * 1000

function pad2(n) {
    return (n < 10 ? "0" : "") + n
}

function finiteInt(n) {
    return (typeof n === "number" && isFinite(n)) ? Math.floor(n) : 0
}

function formatTimer(ms) {
    if (typeof ms !== "number" || !isFinite(ms)) return "00:00"
    var clamped = Math.max(0, ms)
    var totalSec = Math.ceil(clamped / 1000)
    var h = Math.floor(totalSec / 3600)
    var m = Math.floor((totalSec % 3600) / 60)
    var s = totalSec % 60
    if (h > 0) return pad2(h) + ":" + pad2(m) + ":" + pad2(s)
    return pad2(m) + ":" + pad2(s)
}

function formatStopwatch(ms) {
    if (typeof ms !== "number" || !isFinite(ms)) return "00:00.00"
    var clamped = Math.max(0, Math.floor(ms))
    var cs = Math.floor((clamped % 1000) / 10)
    var totalSec = Math.floor(clamped / 1000)
    var h = Math.floor(totalSec / 3600)
    var m = Math.floor((totalSec % 3600) / 60)
    var s = totalSec % 60
    var base = pad2(m) + ":" + pad2(s) + "." + pad2(cs)
    return h > 0 ? (h + ":" + base) : base
}

function formatHM(hour, minute) {
    var h = finiteInt(hour)
    var m = finiteInt(minute)
    return pad2(((h % 24) + 24) % 24) + ":" + pad2(((m % 60) + 60) % 60)
}

function adjustDuration(currentMs, deltaMs) {
    if (typeof currentMs !== "number" || typeof deltaMs !== "number" || !isFinite(currentMs) || !isFinite(deltaMs)) return 0
    return Math.max(0, Math.min(MAX_TIMER_MS, currentMs + deltaMs))
}

function clampParsedMs(ms) {
    if (ms === Infinity) return MAX_TIMER_MS
    return adjustDuration(0, ms)
}

function parseTimerInput(raw) {
    if (typeof raw !== "string") return -1
    var s = raw.trim().toLowerCase()
    if (!s.length) return -1

    // Colon format: MM:SS or HH:MM:SS
    if (s.indexOf(":") !== -1) {
        var parts = s.split(":")
        if (parts.length < 2 || parts.length > 3) return -1
        var nums = []
        for (var i = 0; i < parts.length; i++) {
            if (!/^\d+$/.test(parts[i].trim())) return -1
            nums.push(parseInt(parts[i].trim(), 10))
        }
        var sec = parts.length === 2 ? (nums[0] * 60 + nums[1]) : (nums[0] * 3600 + nums[1] * 60 + nums[2])
        return clampParsedMs(sec * 1000)
    }

    // Unit format: e.g. "1h 20m 30s", "5мин 30сек", "1 минуту", "45s"
    var unitRe = /(\d+(?:[.,]\d+)?)\s*(hours?|hrs?|h|час(?:а|ов)?|ч|minutes?|mins?|m|мин(?:ут[аыу]?)?|м|seconds?|secs?|s|сек(?:унд[аыу]?)?|с)(?=$|[\s\d])/g
    var m
    var matched = false
    var totalSec = 0
    while ((m = unitRe.exec(s)) !== null) {
        matched = true
        var val = parseFloat(m[1].replace(",", "."))
        var u = m[2].charAt(0)
        if (u === "h" || u === "ч") totalSec += val * 3600
        else if (u === "m" || u === "м") totalSec += val * 60
        else totalSec += val
    }
    if (matched) {
        if (s.replace(unitRe, "").trim().length > 0) return -1
        var unitMs = Math.round(totalSec) * 1000
        return clampParsedMs(totalSec > 0 ? Math.max(1000, unitMs) : 0)
    }

    // Bare number -> minutes (e.g. "10" => 10:00)
    if (/^\d+(?:[.,]\d+)?$/.test(s)) {
        var mins = parseFloat(s.replace(",", "."))
        var bareMs = Math.round(mins * 60) * 1000
        return clampParsedMs(mins > 0 ? Math.max(1000, bareMs) : 0)
    }
    return -1
}

function parseAlarmTime(raw) {
    if (typeof raw !== "string") return null
    var s = raw.trim()
    if (!s.length) return null
    var h = -1
    var min = -1
    var sep = s.match(/^(\d{1,2})\s*[:.,\s]\s*(\d{1,2})$/)
    if (sep) {
        h = parseInt(sep[1], 10)
        min = parseInt(sep[2], 10)
    } else if (/^\d{3,4}$/.test(s)) {
        h = parseInt(s.slice(0, s.length - 2), 10)
        min = parseInt(s.slice(-2), 10)
    } else if (/^\d{1,2}$/.test(s)) {
        h = parseInt(s, 10)
        min = 0
    } else {
        return null
    }
    if (h < 0 || h > 23 || min < 0 || min > 59) return null
    return { hour: h, minute: min }
}

function addMinutes(hour, minute, delta) {
    var h = finiteInt(hour)
    var m = finiteInt(minute)
    var d = finiteInt(delta)
    var total = (((h * 60 + m + d) % 1440) + 1440) % 1440
    return { hour: Math.floor(total / 60), minute: total % 60 }
}

function minuteKey(date) {
    return date.getFullYear() + "-" + pad2(date.getMonth() + 1) + "-" + pad2(date.getDate())
        + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes())
}

function shouldTriggerAlarm(alarm, nowDate, lastKey) {
    if (!alarm || !alarm.active) return false
    var key = minuteKey(nowDate)
    if (lastKey === key) return false
    return alarm.hour === nowDate.getHours() && alarm.minute === nowDate.getMinutes()
}

// Returns the trigger minuteKey if the alarm matches nowMs or was missed during sleep in (prevMs, nowMs], else "".
function alarmTriggerKey(alarm, prevMs, nowMs, lastKey) {
    if (!alarm || !alarm.active) return ""
    var nowDate = new Date(nowMs)
    if (shouldTriggerAlarm(alarm, nowDate, lastKey)) return minuteKey(nowDate)
    if (!isFinite(prevMs) || prevMs <= 0 || nowMs - prevMs <= 60000) return ""
    var occ = new Date(nowMs)
    occ.setHours(alarm.hour, alarm.minute, 0, 0)
    if (occ.getTime() > nowMs) {
        // Recreate yesterday's wall time rather than shifting today's possibly
        // DST-normalized hour to a day with a different offset.
        occ = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate() - 1,
            alarm.hour, alarm.minute, 0, 0)
    }
    if (occ.getTime() > prevMs && occ.getTime() <= nowMs) {
        var occKey = minuteKey(occ)
        if (lastKey !== occKey) return occKey
    }
    return ""
}

function pruneTriggeredKeys(keys, curKey) {
    if (!keys || typeof curKey !== "string" || curKey.length < 10) return
    var curDate = curKey.slice(0, 10)
    for (var k in keys) {
        if (typeof keys[k] !== "string" || keys[k].slice(0, 10) !== curDate) {
            delete keys[k]
        }
    }
}

function stripUnpairedSurrogates(raw) {
    if (typeof raw !== "string") return ""
    var out = ""
    for (var i = 0; i < raw.length; i++) {
        var c = raw.charCodeAt(i)
        if (c >= 0xD800 && c <= 0xDBFF) {
            if (i + 1 < raw.length) {
                var next = raw.charCodeAt(i + 1)
                if (next >= 0xDC00 && next <= 0xDFFF) {
                    out += raw.charAt(i) + raw.charAt(i + 1)
                    i++
                }
            }
        } else if (c < 0xDC00 || c > 0xDFFF) {
            out += raw.charAt(i)
        }
    }
    return out
}

function sanitizeLabel(raw, maxLen) {
    var limit = (typeof maxLen === "number" && maxLen >= 0) ? Math.floor(maxLen) : 60
    var clean = stripUnpairedSurrogates(raw)
    if (clean.length <= limit) return clean
    var end = limit
    if (end > 0) {
        var last = clean.charCodeAt(end - 1)
        if (last >= 0xD800 && last <= 0xDBFF) {
            end -= 1
        }
    }
    return clean.slice(0, end)
}

function sanitizeAlarms(rawList) {
    if (!Array.isArray(rawList)) return []
    var valid = []
    var claimed = {}
    for (var i = 0; i < rawList.length; i++) {
        var a = rawList[i]
        if (!a || typeof a.hour !== "number" || typeof a.minute !== "number") continue
        if (!isFinite(a.hour) || !isFinite(a.minute)) continue
        var rawId = (typeof a.alarmId === "string") ? stripUnpairedSurrogates(a.alarmId) : ""
        if (rawId.length > 0) claimed["k:" + rawId] = true
        valid.push({ raw: a, rawId: rawId })
    }
    var out = []
    var assigned = {}
    var nextId = 0
    for (var j = 0; j < valid.length; j++) {
        var item = valid[j]
        var src = item.raw
        var id = item.rawId
        if (!id.length || assigned["k:" + id]) {
            while (assigned["k:a-" + nextId] || claimed["k:a-" + nextId]) {
                nextId++
            }
            id = "a-" + nextId
            nextId++
        }
        assigned["k:" + id] = true
        out.push({
            alarmId: id,
            hour: ((Math.floor(src.hour) % 24) + 24) % 24,
            minute: ((Math.floor(src.minute) % 60) + 60) % 60,
            label: sanitizeLabel(src.label),
            active: Boolean(src.active !== undefined ? src.active : src.enabled),
            oneShot: Boolean(src.oneShot)
        })
    }
    out.sort(function(x, y) { return (x.hour * 60 + x.minute) - (y.hour * 60 + y.minute) })
    return out
}
