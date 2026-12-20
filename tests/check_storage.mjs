import assert from "node:assert/strict"
import fs from "node:fs"
import vm from "node:vm"

const qml = fs.readFileSync(new URL("../contents/ui/main.qml", import.meta.url), "utf8")
const load = qml.slice(qml.indexOf("function loadJson"), qml.indexOf("function pollState"))
const handler = qml.slice(qml.indexOf("onNewData:", qml.indexOf("id: loadSource")), qml.indexOf("id: saveSource"))
const receive = handler.slice(handler.indexOf("function("), handler.lastIndexOf("        }") + 9)
const saved = []
const root = {
    loaded: false, lastBadJson: "", lastSyncedJson: "", localRev: 0,
    dirtyHue: true, dirtyBeforeLoad: true, saveState() { saved.push(this.alarms) }
}
const ctx = vm.createContext({
    root, loadSource: {disconnectSource() {}}, Logic: {sanitizeAlarms: rows => rows},
    applyAlarms(rows) { root.alarms = rows }
})
vm.runInContext(load + "\nroot.loadJson = loadJson", ctx)
const run = vm.runInContext("(" + receive + ")", ctx)
for (const [status, stdout] of [[1, ""], [0, ""], [0, "{bad"], [0, "null"], [0, '{"alarms":0}']]) {
    run("read", {"exit code": status, stdout})
    assert.equal(root.loaded, false)
    assert.equal(root.dirtyBeforeLoad, true)
    assert.equal(saved.length, 0)
}
const alarms = [{alarmId:"a", hour:8, minute:30}]
run("read", {"exit code":0, stdout:JSON.stringify({alarms})})
assert.equal(JSON.stringify(saved), JSON.stringify([alarms]))
assert.equal(root.loaded, true)
assert.equal(root.readFailed, false)
console.log("Clock read failure and recovery passed")
