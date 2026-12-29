import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const qml = fs.readFileSync(new URL("../contents/ui/main.qml", import.meta.url), "utf8")
const src = fs.readFileSync(new URL("../contents/ui/clock_logic.js", import.meta.url), "utf8")
    .replace(/^\.pragma library\s*\n/, "")
const logic = {}
vm.runInNewContext(src, logic)

const functions = [
    qml.slice(qml.indexOf("function stopTimerRinging"), qml.indexOf("function stopRinging")),
    qml.slice(qml.indexOf("function setTimerPreset"), qml.indexOf("// --- Alarm actions ---")),
    qml.slice(qml.indexOf("function saveState"), qml.indexOf("function pollState"))
]
let saved
const root = {
    loaded: true, localRev: 1, timerTotalMs: 300000, timerRemainingMs: 200000,
    timerPresetMs: 300000, timerRunning: true, timerRinging: false,
    get isRinging() { return this.timerRinging },
    lastSyncedJson: "", lastBadJson: "", dirtyHue: false, dirtyTimerTotal: false,
    saveInFlight: false, saveQueued: false, saveSeq: 0, instanceTag: "test",
}
const context = vm.createContext({
    root, Logic: logic, m3: {seedHue: 0.75}, collectAlarms() { return [] },
    toUtf8Base64(payload) { saved = JSON.parse(payload); return "stub" },
    saveSource: { connectSource() {} }, stopRingSound() {}
})
vm.runInContext(functions.join("\n") + "\nObject.assign(root,{saveState,loadJson,resetTimer,setTimerPreset,stopTimerRinging})", context)
for (const name of ["saveState","resetTimer","stopTimerRinging"]) {
    context[name] = root[name]
}

// A different widget changes its timer preset while ours is counting down.
const incoming = JSON.stringify({rev: 2, timerTotalMs: 600000})
assert.equal(root.loadJson(incoming, []), true)
assert.equal(root.timerTotalMs, 300000, "running session retains its original duration")
assert.equal(root.timerRemainingMs, 200000, "running session retains its remaining time")
root.saveState() // e.g. a palette edit, which must not revert the new preset.
assert.equal(saved.timerTotalMs, 600000, "unrelated save retains the latest shared preset")
root.resetTimer()
assert.equal(root.timerTotalMs, 600000)
assert.equal(root.timerRemainingMs, 600000)

// Apply a second update while paused; reset applies it without modifying pause.
root.saveInFlight = false
root.timerRemainingMs = 100000
assert.equal(root.loadJson(JSON.stringify({rev: root.localRev + 1, timerTotalMs: 900000}), []), true)
assert.equal(root.timerRemainingMs, 100000)
assert.equal(root.timerTotalMs, 600000)
root.resetTimer()
assert.equal(root.timerTotalMs, 900000)
assert.equal(root.timerRemainingMs, 900000)

// Dismissing an expired timer also restores the latest shared preset.
root.timerRinging = true
root.timerRemainingMs = 0
assert.equal(root.loadJson(JSON.stringify({rev: root.localRev + 1, timerTotalMs: 120000}), []), true)
assert.equal(root.timerRemainingMs, 0)
root.stopTimerRinging()
assert.equal(root.timerRemainingMs, 120000)
assert.equal(root.timerTotalMs, 120000)

// A local preset change supersedes the shared preset.
root.setTimerPreset(180000)
assert.equal(root.timerTotalMs, 180000)
assert.equal(root.timerRemainingMs, 180000)
assert.equal(saved.timerTotalMs, 180000)
console.log("Clock shared preset synchronization: all checks passed")
