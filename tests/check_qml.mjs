import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")
const uiDir = path.join(repoRoot, "contents", "ui")

const qmlBin = fs.existsSync("/usr/bin/qml6") ? "/usr/bin/qml6" : "qml6"
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3clock-qml-"))

try {
    // Prepare isolated ClockMain.qml from real contents/ui/main.qml without PlasmoidItem attached requirement.
    const mainSrc = fs.readFileSync(path.join(uiDir, "main.qml"), "utf8")
    const adaptedMain = mainSrc
        .replace(/^import org\.kde\.plasma\.plasmoid\s*\n/m, "")
        .replace(/^PlasmoidItem\s*\{/m, "Item {\n    property Component fullRepresentation\n    property var preferredRepresentation")
        .replace(/^\s*Plasmoid\.backgroundHints:.*$/m, "")

    fs.writeFileSync(path.join(tmpDir, "ClockMain.qml"), adaptedMain, "utf8")
    fs.symlinkSync(path.join(uiDir, "M3Palette.qml"), path.join(tmpDir, "M3Palette.qml"))
    fs.symlinkSync(path.join(uiDir, "clock_logic.js"), path.join(tmpDir, "clock_logic.js"))

    const harnessQml = `import QtQuick
import QtQuick.Window
import QtMultimedia

Window {
    id: win
    width: 360
    height: 480
    visible: true

    property bool ranTests: false
    property bool waitingFallback: false

    ClockMain {
        id: clock
        anchors.fill: parent
    }

    function findChild(rootObj, pred) {
        if (!rootObj) return null
        if (pred(rootObj)) return rootObj
        const lists = [rootObj.children || [], rootObj.data || [], rootObj.resources || []]
        for (let l = 0; l < lists.length; l++) {
            const arr = lists[l]
            for (let i = 0; i < arr.length; i++) {
                const found = findChild(arr[i], pred)
                if (found) return found
            }
        }
        return null
    }

    function fail(msg) {
        console.log("TEST_FAIL:" + msg)
        Qt.exit(2)
    }

    function expect(cond, msg) {
        if (!cond) fail(msg)
    }

    Timer {
        interval: 50
        running: true
        repeat: true
        onTriggered: {
            if (!win.ranTests) {
                if (!clock.loaded) return
                win.ranTests = true
                runPhase1()
                return
            }
            if (win.waitingFallback) {
                const player = win.findChild(clock, function(o) { return typeof o.play === "function" && o.source !== undefined })
                if (player.source.toString() === clock.fallbackRingSource && player.error === MediaPlayer.NoError) {
                    win.waitingFallback = false
                    clock.stopRinging()
                    finishWhenIdle()
                }
                return
            }
            finishWhenIdle()
        }
    }

    Timer {
        interval: 5000
        running: true
        onTriggered: fail("timeout waiting for async QML checks")
    }

    function finishWhenIdle() {
        if (clock.saveInFlight || clock.watchInFlight) return
        console.log("TEST_PASS:all_qml_checks_passed")
        Qt.quit()
    }

    function runPhase1() {
        const rep = clock.fullRepresentation.createObject(clock, { width: 340, height: 440 })
        expect(rep !== null, "fullRepresentation created")

        const player = findChild(clock, function(o) { return typeof o.play === "function" && o.source !== undefined })
        expect(player !== null, "ringPlayer found")
        player.audioOutput.muted = true
        player.audioOutput.volume = 0

        const timerEdit = findChild(rep, function(o) { return typeof o.commitEdit === "function" })
        expect(timerEdit !== null, "timerEdit found")

        // 1. Timer stop/reset/preset must NOT dismiss an actively ringing alarm
        clock.alarmRinging = true
        clock.ringingAlarmText = "08:00 — Wake"
        clock.timerRinging = true
        clock.timerRemainingMs = 0
        clock.toggleTimer()
        expect(!clock.timerRinging, "toggleTimer clears timerRinging")
        expect(clock.alarmRinging, "toggleTimer preserves alarmRinging")
        expect(clock.ringingAlarmText === "08:00 — Wake", "toggleTimer preserves ringingAlarmText")
        expect(clock.isRinging, "isRinging stays true while alarmRinging")
        expect(clock.timerRemainingMs === clock.timerTotalMs, "toggleTimer restores timerRemainingMs")

        clock.timerRinging = true
        clock.timerRemainingMs = 0
        clock.resetTimer()
        expect(!clock.timerRinging, "resetTimer clears timerRinging")
        expect(clock.alarmRinging, "resetTimer preserves alarmRinging")

        clock.timerRinging = true
        clock.setTimerPreset(120000)
        expect(!clock.timerRinging, "setTimerPreset clears timerRinging")
        expect(clock.alarmRinging, "setTimerPreset preserves alarmRinging")
        expect(clock.timerTotalMs === 120000, "setTimerPreset updates timerTotalMs")

        clock.stopRinging()
        expect(!clock.alarmRinging && !clock.timerRinging && !clock.isRinging, "stopRinging clears both")
        expect(clock.ringingAlarmText === "", "stopRinging clears ringingAlarmText")

        // 2. loadJson() must not overwrite timerTotalMs when timer is running or paused mid-countdown
        clock.loadJson(JSON.stringify({ rev: clock.localRev + 10, timerTotalMs: 180000 }))
        expect(clock.timerTotalMs === 180000 && clock.timerRemainingMs === 180000, "idle loadJson updates timerTotalMs")

        clock.toggleTimer()
        expect(clock.timerRunning, "timer is running")
        clock.timerEndMs = Date.now() + 150000
        clock.timerRemainingMs = 150000
        clock.loadJson(JSON.stringify({ rev: clock.localRev + 20, timerTotalMs: 60000 }))
        expect(clock.timerTotalMs === 180000, "running loadJson preserves timerTotalMs")

        clock.toggleTimer() // pause mid-countdown
        expect(!clock.timerRunning && clock.timerRemainingMs < clock.timerTotalMs, "timer paused mid-countdown")
        clock.loadJson(JSON.stringify({ rev: clock.localRev + 30, timerTotalMs: 60000 }))
        expect(clock.timerTotalMs === 180000, "paused loadJson preserves timerTotalMs")
        clock.resetTimer()

        // 3a. timerEdit must not accept/retain focus while readOnly is true
        timerEdit.forceActiveFocus()
        expect(timerEdit.activeFocus, "idle timerEdit accepts focus")
        timerEdit.text = "99:99"
        timerEdit.dirty = true
        clock.toggleTimer()
        expect(timerEdit.readOnly && !timerEdit.enabled && !timerEdit.activeFocusOnTab, "running timer disables timerEdit focus")
        expect(!timerEdit.dirty && timerEdit.text === "03:00", "starting timer restores dirty timerEdit binding")
        expect(!timerEdit.activeFocus && !timerEdit.focus, "running timer clears activeFocus and focus")
        timerEdit.forceActiveFocus()
        expect(!timerEdit.activeFocus, "running timerEdit rejects forceActiveFocus")
        clock.toggleTimer() // pause -> readOnly becomes false
        expect(!timerEdit.activeFocus, "pausing does not re-enable stale activeFocus")

        timerEdit.forceActiveFocus()
        expect(timerEdit.activeFocus, "paused timerEdit accepts focus")
        clock.timerRinging = true
        expect(timerEdit.readOnly, "ringing timerEdit is readOnly")
        expect(!timerEdit.activeFocus && !timerEdit.focus, "ringing clears timerEdit focus")
        timerEdit.forceActiveFocus()
        expect(!timerEdit.activeFocus, "ringing timerEdit rejects forceActiveFocus")
        clock.stopRinging()
        expect(!timerEdit.activeFocus, "banner Stop leaves timerEdit unfocused")
        clock.resetTimer()

        // 4. UTF-16 surrogate-safe addAlarm + saveState (no URIError)
        const emoji60 = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\uD83D\uDD25"
        clock.addAlarm(8, 30, emoji60, false)
        const savedAlarms = clock.collectAlarms()
        expect(savedAlarms.length === 1 && savedAlarms[0].label.length === 59, "addAlarm truncates safely without surrogate split")

        // 3b. ringPlayer error recovery falls back to fallbackRingSource
        win.waitingFallback = true
        player.source = "file:///nonexistent/missing-alarm-sound.oga"
        clock.alarmRinging = true
        clock.playRingSound()
    }
}
`
    fs.writeFileSync(path.join(tmpDir, "Harness.qml"), harnessQml, "utf8")

    const res = spawnSync(qmlBin, [path.join(tmpDir, "Harness.qml")], {
        env: {
            ...process.env,
            HOME: tmpDir,
            XDG_RUNTIME_DIR: tmpDir,
            QT_QPA_PLATFORM: "offscreen",
        },
        encoding: "utf8",
        timeout: 15000,
    })

    const combined = (res.stdout || "") + "\n" + (res.stderr || "")
    assert.equal(res.status, 0, `qml6 exited with ${res.status}:\n${combined}`)
    assert.ok(combined.includes("TEST_PASS:all_qml_checks_passed"), `Missing pass marker:\n${combined}`)
    for (const bad of ["TypeError", "ReferenceError", "URIError", "Binding loop", "QProcess: Destroyed"]) {
        assert.ok(!combined.includes(bad), `Unexpected ${bad} in qml6 output:\n${combined}`)
    }
    console.log("main.qml offscreen QML checks: all checks passed")
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
}
