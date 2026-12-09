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

function runHarness(name, homeDir, harnessBody) {
    const qmlDir = path.join(tmpDir, name)
    fs.mkdirSync(qmlDir, { recursive: true })
    const mainSrc = fs.readFileSync(path.join(uiDir, "main.qml"), "utf8")
    const adaptedMain = mainSrc
        .replace(/^import org\.kde\.plasma\.plasmoid\s*\n/m, "")
        .replace(/^PlasmoidItem\s*\{/m, "Item {\n    property Component fullRepresentation\n    property var preferredRepresentation")
        .replace(/^\s*Plasmoid\.backgroundHints:.*$/m, "")

    fs.writeFileSync(path.join(qmlDir, "ClockMain.qml"), adaptedMain, "utf8")
    fs.symlinkSync(path.join(uiDir, "M3Palette.qml"), path.join(qmlDir, "M3Palette.qml"))
    fs.symlinkSync(path.join(uiDir, "clock_logic.js"), path.join(qmlDir, "clock_logic.js"))
    const harnessPath = path.join(qmlDir, "Harness.qml")
    fs.writeFileSync(harnessPath, harnessBody, "utf8")

    const res = spawnSync(qmlBin, [harnessPath], {
        env: {
            ...process.env,
            HOME: homeDir,
            XDG_RUNTIME_DIR: tmpDir,
            QT_QPA_PLATFORM: "offscreen",
        },
        encoding: "utf8",
        timeout: 15000,
    })

    const combined = (res.stdout || "") + "\n" + (res.stderr || "")
    assert.equal(res.status, 0, `[${name}] qml6 exited with ${res.status}:\n${combined}`)
    assert.ok(combined.includes("TEST_PASS:ok"), `[${name}] missing pass marker:\n${combined}`)
    for (const bad of ["TypeError", "ReferenceError", "URIError", "Binding loop", "QProcess: Destroyed"]) {
        assert.ok(!combined.includes(bad), `[${name}] unexpected ${bad} in output:\n${combined}`)
    }
    return combined
}

try {
    // --- Suite A: Main UI state machine, focus, audio fallback, corrupt JSON, unchanged alarm sync ---
    const mainHome = path.join(tmpDir, "home-main")
    fs.mkdirSync(mainHome, { recursive: true })

    const mainOutput = runHarness("suite-main", mainHome, `import QtQuick
import QtQuick.Window
import QtMultimedia

Window {
    id: win
    width: 360
    height: 480
    visible: true

    property bool ranTests: false
    property bool waitingFallback: false
    property int alarmModelResets: 0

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
                runChecks()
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
        console.log("TEST_PASS:ok")
        Qt.quit()
    }

    function runChecks() {
        const rep = clock.fullRepresentation.createObject(clock, { width: 340, height: 440 })
        expect(rep !== null, "fullRepresentation created")

        const player = findChild(clock, function(o) { return typeof o.play === "function" && o.source !== undefined })
        expect(player !== null, "ringPlayer found")
        player.audioOutput.muted = true
        player.audioOutput.volume = 0

        const timerEdit = findChild(rep, function(o) { return typeof o.commitEdit === "function" })
        expect(timerEdit !== null, "timerEdit found")

        const alarmList = findChild(rep, function(o) { return o.spacing === 3 && o.model !== undefined && o.boundsBehavior !== undefined })
        expect(alarmList !== null, "alarmList found")
        alarmList.model.modelReset.connect(function() { win.alarmModelResets += 1 })
        alarmList.model.rowsRemoved.connect(function() { win.alarmModelResets += 1 })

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

        clock.toggleTimer()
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
        clock.toggleTimer()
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

        // 4. UTF-16 surrogate-safe addAlarm + unchanged alarms re-sync preserves alarmList model
        const emoji60 = "xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\uD83D\uDD25"
        clock.addAlarm(8, 30, emoji60, false)
        const savedAlarms = clock.collectAlarms()
        expect(savedAlarms.length === 1 && savedAlarms[0].label.length === 59, "addAlarm truncates safely without surrogate split")

        const resetsBeforeSync = win.alarmModelResets
        clock.loadJson(JSON.stringify({ rev: clock.localRev + 40, seedHue: 0.42, alarms: savedAlarms }))
        expect(win.alarmModelResets === resetsBeforeSync, "unchanged alarms sync does not clear alarmsModel")

        // 5. Corrupt / "null" / array JSON preserves state and logs only once per bad payload
        clock.loadJson("null")
        clock.loadJson("null")
        clock.loadJson("{broken")
        clock.loadJson("{broken")
        clock.loadJson("[1,2]")
        clock.loadJson("[1,2]")
        expect(clock.timerTotalMs === 180000, "corrupt JSON preserves timerTotalMs")
        expect(clock.collectAlarms().length === 1, "corrupt JSON preserves alarms")

        // 3b. ringPlayer error recovery falls back to fallbackRingSource
        win.waitingFallback = true
        player.source = "file:///nonexistent/missing-alarm-sound.oga"
        clock.alarmRinging = true
        clock.playRingSound()
    }
}
`)

    // Verify corrupt/"null" warnings only fired once per distinct invalid payload (not on repeated polls)
    assert.equal(mainOutput.match(/invalid state\.json root object/g)?.length, 2, "expected 1 warning each for null and [1,2]")
    assert.equal(mainOutput.match(/failed to parse state\.json/g)?.length, 1, "expected 1 warning for {broken")

    // --- Suite B: Pre-load dirty edit (selectHue) must preserve disk alarms & timerTotalMs ---
    const preloadHome = path.join(tmpDir, "home-preload")
    const preloadStateDir = path.join(preloadHome, ".local", "share", "m3-expressive-clock")
    fs.mkdirSync(preloadStateDir, { recursive: true })
    const preloadStateFile = path.join(preloadStateDir, "state.json")
    fs.writeFileSync(preloadStateFile, JSON.stringify({
        rev: 100,
        seedHue: 0.75,
        timerTotalMs: 600000,
        alarms: [
            { alarmId: "keep-1", hour: 7, minute: 30, label: "Morning", active: true, oneShot: false },
            { alarmId: "keep-2", hour: 9, minute: 0, label: "Standup", active: false, oneShot: false },
        ],
    }, null, 2), "utf8")

    runHarness("suite-preload", preloadHome, `import QtQuick

Item {
    id: win
    property bool actedBeforeLoad: false
    property bool checked: false

    ClockMain {
        id: clock
        Component.onCompleted: {
            if (clock.loaded) {
                console.log("TEST_FAIL:expected async load")
                Qt.exit(2)
            }
            clock.selectHue(0.05)
            win.actedBeforeLoad = true
        }
    }

    Timer {
        interval: 40
        running: true
        repeat: true
        onTriggered: {
            if (!win.actedBeforeLoad || !clock.loaded || clock.saveInFlight || clock.watchInFlight) return
            if (win.checked) return
            win.checked = true
            const alarms = clock.collectAlarms()
            if (alarms.length !== 2 || alarms[0].alarmId !== "keep-1" || alarms[1].alarmId !== "keep-2") {
                console.log("TEST_FAIL:preload wiped alarms count=" + alarms.length)
                Qt.exit(2)
            }
            if (clock.timerTotalMs !== 600000) {
                console.log("TEST_FAIL:preload wiped timerTotalMs=" + clock.timerTotalMs)
                Qt.exit(2)
            }
            console.log("TEST_PASS:ok")
            Qt.quit()
        }
    }

    Timer {
        interval: 5000
        running: true
        onTriggered: { console.log("TEST_FAIL:preload timeout"); Qt.exit(2) }
    }
}
`)

    const diskAfterPreload = JSON.parse(fs.readFileSync(preloadStateFile, "utf8"))
    assert.ok(Math.abs(diskAfterPreload.seedHue - 0.05) < 1e-6, "pre-load selectHue persisted")
    assert.equal(diskAfterPreload.timerTotalMs, 600000, "disk timerTotalMs preserved after pre-load selectHue")
    assert.equal(diskAfterPreload.alarms.length, 2, "disk alarms preserved after pre-load selectHue")

    // --- Suite C: Failed saveState() (os.replace target is a directory) unlocks saveInFlight, preserves lastSyncedJson, leaves no .tmp ---
    const failHome = path.join(tmpDir, "home-savefail")
    const failStateDir = path.join(failHome, ".local", "share", "m3-expressive-clock")
    fs.mkdirSync(path.join(failStateDir, "state.json"), { recursive: true })

    const failOutput = runHarness("suite-savefail", failHome, `import QtQuick

Item {
    id: win
    property bool saveTriggered: false

    ClockMain { id: clock }

    Timer {
        interval: 40
        running: true
        repeat: true
        onTriggered: {
            if (!clock.loaded) return
            if (!win.saveTriggered) {
                win.saveTriggered = true
                clock.selectHue(0.15)
                return
            }
            if (clock.saveInFlight) return
            if (clock.lastSyncedJson !== "") {
                console.log("TEST_FAIL:lastSyncedJson updated despite save failure")
                Qt.exit(2)
            }
            console.log("TEST_PASS:ok")
            Qt.quit()
        }
    }

    Timer {
        interval: 5000
        running: true
        onTriggered: { console.log("TEST_FAIL:savefail timeout"); Qt.exit(2) }
    }
}
`)
    assert.ok(failOutput.includes("M3 Expressive Clock save error:"), "save error logged")
    const leftoverEntries = fs.readdirSync(failStateDir)
    assert.deepEqual(leftoverEntries, ["state.json"], `unexpected leftover .tmp files: ${leftoverEntries.join(", ")}`)

    console.log("main.qml offscreen QML checks: all checks passed")
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
}
