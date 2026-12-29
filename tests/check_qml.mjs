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
        .replace(/^PlasmoidItem\s*\{/m, "Item {\n    property int testFormFactor: PlasmaCore.Types.Planar\n    property Component fullRepresentation\n    property var preferredRepresentation\n    property real switchWidth\n    property real switchHeight")
        .replace(/^\s*Plasmoid\.backgroundHints:.*$/m, "")
        .replace(/^\s*Plasmoid\.status:/m, "    property int plasmoidStatus:")
        .replace(/Plasmoid\.formFactor/g, "root.testFormFactor")

    fs.writeFileSync(path.join(qmlDir, "ClockMain.qml"), adaptedMain, "utf8")
    fs.symlinkSync(path.join(uiDir, "M3Palette.qml"), path.join(qmlDir, "M3Palette.qml"))
    fs.symlinkSync(path.join(uiDir, "SegmentCard.qml"), path.join(qmlDir, "SegmentCard.qml"))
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
    for (const bad of ["TypeError", "ReferenceError", "URIError", "Binding loop", "QProcess: Destroyed", "Accessible attached property", "Cannot set activeFocusOnTab"]) {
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
import QtQuick.Layouts
import QtMultimedia
import org.kde.plasma.core as PlasmaCore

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

        // Plasma 6 panel/popup sizing & representation checks
        expect(clock.switchWidth === 220 && clock.switchHeight === 240, "switchWidth/switchHeight set")
        expect(clock.preferredRepresentation === clock.fullRepresentation, "Planar prefers fullRepresentation")
        clock.testFormFactor = PlasmaCore.Types.Horizontal
        expect(clock.preferredRepresentation === null, "Horizontal panel collapses to compact representation")
        clock.testFormFactor = PlasmaCore.Types.Planar
        expect(rep.Layout.minimumWidth === 220 && rep.Layout.minimumHeight === 240, "fullRepresentation Layout.minimum* set")
        expect(rep.Layout.preferredWidth === 340 && rep.Layout.preferredHeight === 440, "fullRepresentation Layout.preferred* set")
        expect(clock.plasmoidStatus === PlasmaCore.Types.PassiveStatus, "idle status is PassiveStatus")
        clock.swRunning = true
        expect(clock.plasmoidStatus === PlasmaCore.Types.ActiveStatus, "running status is ActiveStatus")
        clock.swRunning = false
        clock.timerRinging = true
        expect(clock.plasmoidStatus === PlasmaCore.Types.RequiresAttentionStatus, "ringing status is RequiresAttentionStatus")
        clock.timerRinging = false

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

        // Backward clock jump must not inflate timerRemainingMs or stall stopwatch
        clock.timerEndMs = Date.now() + 750000
        expect(clock.sampleTimerRemaining() === 150000, "backward jump clamps timerRemainingMs")
        expect(clock.timerEndMs <= Date.now() + 150050, "backward jump re-anchors timerEndMs")

        clock.toggleStopwatch()
        clock.swElapsedMs = 12000
        clock.swStartMs = Date.now() + 600000
        expect(clock.sampleStopwatchElapsed() === 12000, "backward jump preserves swElapsedMs")
        expect(clock.swStartMs <= Date.now() - 11950, "backward jump re-anchors swStartMs")
        clock.resetStopwatch()

        clock.toggleTimer()
        expect(!clock.timerRunning && clock.timerRemainingMs < clock.timerTotalMs, "timer paused mid-countdown")
        clock.loadJson(JSON.stringify({ rev: clock.localRev + 30, timerTotalMs: 60000 }))
        expect(clock.timerTotalMs === 180000, "paused loadJson preserves timerTotalMs")
        clock.resetTimer()
        expect(clock.timerTotalMs === 60000 && clock.timerRemainingMs === 60000, "reset applies the latest shared preset")

        // A Pause click after the deadline but before the timer tick must not swallow completion.
        clock.toggleTimer()
        clock.timerEndMs = Date.now() - 1
        clock.toggleTimer()
        expect(!clock.timerRunning && clock.timerRinging && clock.timerRemainingMs === 0,
            "pausing an expired timer enters the ringing state")
        clock.stopRinging()

        // 3a. timerEdit must not accept/retain focus while readOnly is true
        timerEdit.forceActiveFocus()
        expect(timerEdit.activeFocus, "idle timerEdit accepts focus")
        timerEdit.text = "99:99"
        timerEdit.dirty = true
        clock.toggleTimer()
        expect(timerEdit.readOnly && !timerEdit.enabled && !timerEdit.activeFocusOnTab, "running timer disables timerEdit focus")
        expect(!timerEdit.dirty && timerEdit.text === "01:00", "starting timer restores dirty timerEdit binding")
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

        // 4b. handleActivateKey ignores key auto-repeat
        let repeatCalls = 0
        const repEv = { key: Qt.Key_Space, isAutoRepeat: true, accepted: false }
        clock.handleActivateKey(repEv, function() { repeatCalls += 1 })
        expect(repEv.accepted && repeatCalls === 0, "handleActivateKey ignores auto-repeat")
        const tapEv = { key: Qt.Key_Return, isAutoRepeat: false, accepted: false }
        clock.handleActivateKey(tapEv, function() { repeatCalls += 1 })
        expect(tapEv.accepted && repeatCalls === 1, "handleActivateKey activates on initial press")

        // 5. Corrupt / "null" / array JSON preserves state and logs only once per bad payload
        clock.loadJson("null")
        clock.loadJson("null")
        clock.loadJson("{broken")
        clock.loadJson("{broken")
        clock.loadJson("[1,2]")
        clock.loadJson("[1,2]")
        expect(clock.timerTotalMs === 60000, "corrupt JSON preserves timerTotalMs")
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

    // --- Suite C: A failed initial read keeps pending changes in memory ---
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
            if (!clock.readFailed) return
            if (!win.saveTriggered) {
                win.saveTriggered = true
                clock.selectHue(0.15)
                return
            }
            if (clock.saveInFlight || clock.watchInFlight) return
            if (clock.loaded || !clock.dirtyBeforeLoad || clock.lastSyncedJson !== "") {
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
    assert.ok(failOutput.includes("cannot load state"), "read failure logged")
    const leftoverEntries = fs.readdirSync(failStateDir)
    assert.deepEqual(leftoverEntries, ["state.json"], `unexpected leftover .tmp files: ${leftoverEntries.join(", ")}`)

    // --- Suite D: Palette WCAG contrast, extreme size layout/clipping, keyboard focus & Accessible metadata ---
    const layoutHome = path.join(tmpDir, "home-layout")
    fs.mkdirSync(layoutHome, { recursive: true })

    runHarness("suite-layout", layoutHome, `import QtQuick
import QtQuick.Window
import QtTest

Window {
    id: win
    width: 500
    height: 500
    visible: true

    property var sizes: [[220, 240], [220, 500], [500, 240], [400, 500]]
    property int stepIdx: -1
    property int settleTicks: 0
    property var rep: null
    property int phase: 0
    property var a11yNames: ({})
    property var focusableNames: ({})

    M3Palette { id: pal }
    TestEvent { id: testEv }
    ClockMain {
        id: clock
        anchors.fill: parent
    }

    function collectNodes(rootObj, pred, out, seen) {
        if (!rootObj) return
        if (!seen) seen = []
        if (seen.indexOf(rootObj) !== -1) return
        seen.push(rootObj)
        if (pred(rootObj)) out.push(rootObj)
        const lists = [rootObj.children || [], rootObj.data || [], rootObj.resources || []]
        for (let l = 0; l < lists.length; l++) {
            const arr = lists[l]
            for (let i = 0; i < arr.length; i++) {
                collectNodes(arr[i], pred, out, seen)
            }
        }
    }

    function fail(msg) {
        console.log("TEST_FAIL:" + msg)
        Qt.exit(2)
    }

    function blendOver(fg, bg, alpha) {
        return Qt.rgba(
            fg.r * alpha + bg.r * (1 - alpha),
            fg.g * alpha + bg.g * (1 - alpha),
            fg.b * alpha + bg.b * (1 - alpha),
            1.0
        )
    }

    function checkPalette() {
        for (let d = 0; d < 2; d++) {
            pal.isDark = (d === 1)
            for (let i = 0; i < pal.swatches.length; i++) {
                const sw = pal.swatches[i]
                pal.seedHue = sw.hue
                const pairs = [
                    ["primary/primaryFg", pal.primary, pal.primaryFg],
                    ["primary/surfaceContainerHigh", pal.primary, pal.surfaceContainerHigh],
                    ["primaryContainer/primaryContainerFg", pal.primaryContainer, pal.primaryContainerFg],
                    ["secondaryContainer/secondaryContainerFg", pal.secondaryContainer, pal.secondaryContainerFg],
                    ["onSurface/surfaceContainerHigh", pal.onSurface, pal.surfaceContainerHigh],
                    ["onSurface/surfaceContainer", pal.onSurface, pal.surfaceContainer],
                    ["onSurface/surfaceContainerLow", pal.onSurface, pal.surfaceContainerLow],
                    ["onSurfaceVariant/surfaceContainerHigh", pal.onSurfaceVariant, pal.surfaceContainerHigh],
                    ["onSurfaceVariant/surfaceContainer", pal.onSurfaceVariant, pal.surfaceContainer],
                    ["onSurfaceVariant/surfaceContainerLow", pal.onSurfaceVariant, pal.surfaceContainerLow]
                ]
                for (let p = 0; p < pairs.length; p++) {
                    const cr = pal.contrastRatio(pairs[p][1], pairs[p][2])
                    if (cr < 4.5) {
                        fail((pal.isDark ? "DARK " : "LIGHT ") + sw.name + " " + pairs[p][0] + " contrast=" + cr.toFixed(2))
                    }
                }
                const uiPairs = [
                    ["outline/surfaceContainerHighest", pal.outline, pal.surfaceContainerHighest],
                    ["delIcon85/surfaceContainerHigh", blendOver(pal.onSurfaceVariant, pal.surfaceContainerHigh, 0.85), pal.surfaceContainerHigh],
                    ["delIcon85/surfaceContainerLow", blendOver(pal.onSurfaceVariant, pal.surfaceContainerLow, 0.85), pal.surfaceContainerLow]
                ]
                for (let u = 0; u < uiPairs.length; u++) {
                    const ucr = pal.contrastRatio(uiPairs[u][1], uiPairs[u][2])
                    if (ucr < 3.0) {
                        fail((pal.isDark ? "DARK " : "LIGHT ") + sw.name + " " + uiPairs[u][0] + " contrast=" + ucr.toFixed(2))
                    }
                }
            }
        }
    }

    function scanA11y() {
        const nodes = []
        collectNodes(rep, function(o) { return o.activeFocusOnTab !== undefined }, nodes)
        for (let i = 0; i < nodes.length; i++) {
            const n = nodes[i]
            const aname = n.Accessible ? n.Accessible.name : ""
            if (typeof aname === "string" && aname.length > 0) win.a11yNames[aname] = true
            if (n.activeFocusOnTab === true && typeof aname === "string" && aname.length > 0) {
                win.focusableNames[aname] = true
            }
        }
    }

    function verifyAccessibility() {
        const expected = [
            "Выбрать цвет", "Rose", "Таймер", "Будильник", "Секундомер",
            "Отложить будильник на 5 минут", "Остановить сигнал", "Время таймера",
            "Сброс таймера", "Добавить будильник", "Время нового будильника",
            "Подпись будильника", "Старт секундомера", "Сброс секундомера"
        ]
        for (let k = 0; k < expected.length; k++) {
            if (!win.a11yNames[expected[k]]) fail("missing Accessible.name: " + expected[k])
            if (!win.focusableNames[expected[k]]) fail("missing activeFocusOnTab on: " + expected[k])
        }
        let hasAlarmSwitch = false
        let hasAlarmDel = false
        for (const nm in win.focusableNames) {
            if (nm.indexOf("Будильник 08:15") === 0) hasAlarmSwitch = true
            if (nm.indexOf("Удалить будильник 08:15") === 0) hasAlarmDel = true
        }
        if (!hasAlarmSwitch || !hasAlarmDel) fail("missing alarm switch/delete accessibility")

        // Space on focused banner Stop clears focus cleanly without activeFocusOnTab warning
        const stopNodes = []
        collectNodes(rep, function(o) { return o.activeFocusOnTab !== undefined && o.Accessible && o.Accessible.name === "Остановить сигнал" }, stopNodes)
        if (stopNodes.length !== 1) fail("stopBtn not found")
        const sb = stopNodes[0]
        sb.forceActiveFocus()
        if (!sb.activeFocus) fail("stopBtn did not accept focus")
        testEv.keyClick(Qt.Key_Space, Qt.NoModifier, 0)
        if (clock.isRinging || sb.activeFocus || sb.focus || win.activeFocusItem === sb) {
            fail("stopBtn Space left ringing or stranded focus")
        }

        clock.paletteOpen = false
        clock.activeTab = 0
    }

    function checkCurrentSize(w, h) {
        if (Math.round(rep.width) !== w || Math.round(rep.height) !== h) {
            fail("expected rep size " + w + "x" + h + ", got " + rep.width + "x" + rep.height)
        }
        const tabs = []
        collectNodes(rep, function(o) {
            return o.text === "Таймер" || o.text === "Будильник" || o.text === "Секундомер"
        }, tabs)
        let seenTabs = 0
        for (let i = 0; i < tabs.length; i++) {
            const t = tabs[i]
            if (t.parent && t.parent.parent && t.elide !== undefined) {
                seenTabs += 1
                if (t.truncated) fail(w + "x" + h + " truncated tab: " + t.text + " w=" + t.width + " imp=" + t.implicitWidth)
                if (t.implicitWidth > t.width + 0.5) fail(w + "x" + h + " overflow tab: " + t.text)
            }
        }
        if (seenTabs < 3) fail(w + "x" + h + " did not find all 3 tab texts")

        const edits = []
        collectNodes(rep, function(o) { return typeof o.commitEdit === "function" }, edits)
        if (edits.length !== 1) fail("timerEdit not found")
        const te = edits[0]
        if (te.text !== "23:59:59") fail("expected 23:59:59, got " + te.text)
        if (te.contentWidth > te.width + 0.5) {
            fail(w + "x" + h + " timerEdit clipped: contentWidth=" + te.contentWidth + " width=" + te.width + " px=" + te.font.pixelSize)
        }
    }

    Timer {
        interval: 60
        running: true
        repeat: true
        onTriggered: {
            if (!clock.loaded) return
            if (win.phase === 0) {
                checkPalette()
                win.rep = clock.fullRepresentation.createObject(clock, { width: 400, height: 500 })
                if (!win.rep) fail("rep failed")
                clock.addAlarm(8, 15, "Test", false)
                clock.paletteOpen = true
                clock.alarmRinging = true
                clock.activeTab = 0
                win.phase = 1
                win.settleTicks = 0
                return
            }
            if (win.phase >= 1 && win.phase <= 3) {
                win.settleTicks += 1
                if (win.settleTicks < 2) return
                scanA11y()
                if (win.phase === 1) {
                    const teList = []
                    collectNodes(rep, function(o) { return typeof o.commitEdit === "function" }, teList)
                    if (teList.length !== 1) fail("timerEdit not found in phase 1")
                    const te = teList[0]
                    testEv.mouseClick(te, te.width / 2, te.height / 2, Qt.LeftButton, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_1, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_Colon, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_3, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_0, Qt.NoModifier, 0)
                    if (te.text !== "1:30") fail("timerEdit fast typing clobbered: " + te.text)
                    te.cancelEdit()
                }
                if (win.phase === 2) {
                    const atfList = []
                    collectNodes(rep, function(o) { return typeof o.syncFromText === "function" }, atfList)
                    if (atfList.length !== 1) fail("alarmTimeField not found")
                    const atf = atfList[0]
                    testEv.mouseClick(atf, atf.width / 2, atf.height / 2, Qt.LeftButton, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_0, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_7, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_Colon, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_4, Qt.NoModifier, 0)
                    testEv.keyClick(Qt.Key_5, Qt.NoModifier, 0)
                    if (atf.text !== "07:45") fail("alarmTimeField fast typing clobbered: " + atf.text)
                    atf.bindTime()
                    atf.focus = false
                    const wheels = []
                    collectNodes(atfList[0].parent, function(o) { return o.acceptedButtons === Qt.NoButton && o !== atfList[0] }, wheels)
                    if (wheels.length !== 1) fail("alarmTimeField wheel MouseArea not found")
                    const wa = wheels[0]
                    const h0 = clock.newAlarmHour
                    const m0 = clock.newAlarmMinute
                    testEv.mouseWheel(wa, wa.width / 2, wa.height / 2, Qt.NoButton, Qt.NoModifier, 120, 0, 0)
                    if (clock.newAlarmHour !== h0 || clock.newAlarmMinute !== m0) fail("horizontal wheel changed alarm time")
                    testEv.mouseWheel(wa, wa.width / 2, wa.height / 2, Qt.NoButton, Qt.NoModifier, 0, 120, 0)
                    if (clock.newAlarmMinute !== (m0 + 1) % 60) fail("vertical wheel did not increment alarm minute")
                    clock.newAlarmHour = h0
                    clock.newAlarmMinute = m0
                }
                if (win.phase < 3) {
                    clock.activeTab = win.phase
                    win.phase += 1
                    win.settleTicks = 0
                    return
                }
                verifyAccessibility()
                clock.paletteOpen = true
                clock.timerRinging = true
                clock.alarmRinging = true
                clock.swRunning = true
                clock.timerTotalMs = (23 * 3600 + 59 * 60 + 59) * 1000
                clock.timerRemainingMs = clock.timerTotalMs
                win.phase = 4
                win.stepIdx = 0
                win.settleTicks = 0
                win.width = win.sizes[0][0]
                win.height = win.sizes[0][1]
                return
            }
            if (win.phase === 4) {
                win.settleTicks += 1
                if (win.settleTicks < 3) return
                const sz = win.sizes[win.stepIdx]
                checkCurrentSize(sz[0], sz[1])
                win.stepIdx += 1
                if (win.stepIdx >= win.sizes.length) {
                    clock.stopRinging()
                    clock.swRunning = false
                    win.phase = 5
                } else {
                    win.settleTicks = 0
                    win.width = win.sizes[win.stepIdx][0]
                    win.height = win.sizes[win.stepIdx][1]
                    return
                }
            }
            if (win.phase === 5) {
                if (clock.saveInFlight || clock.watchInFlight) return
                console.log("TEST_PASS:ok")
                Qt.quit()
            }
        }
    }

    Timer {
        interval: 8000
        running: true
        onTriggered: fail("layout timeout")
    }
}
`)

    console.log("main.qml offscreen QML checks: all checks passed")
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
}
