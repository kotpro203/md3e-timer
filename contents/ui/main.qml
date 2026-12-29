import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import QtMultimedia
import org.kde.kirigami as Kirigami
import org.kde.plasma.core as PlasmaCore
import org.kde.plasma.plasmoid
import org.kde.plasma.plasma5support as Plasma5Support
import "clock_logic.js" as Logic

PlasmoidItem {
    id: root

    Plasmoid.backgroundHints: PlasmaCore.Types.NoBackground
    Plasmoid.status: root.isRinging ? PlasmaCore.Types.RequiresAttentionStatus : ((root.timerRunning || root.swRunning) ? PlasmaCore.Types.ActiveStatus : PlasmaCore.Types.PassiveStatus)
    preferredRepresentation: Plasmoid.formFactor === PlasmaCore.Types.Planar ? fullRepresentation : null
    switchWidth: 220
    switchHeight: 240

    Layout.minimumWidth: 220
    Layout.minimumHeight: 240
    Layout.preferredWidth: 340
    Layout.preferredHeight: 440

    // 0 = Timer, 1 = Alarm, 2 = Stopwatch
    property int activeTab: 0
    property bool paletteOpen: false

    // Persistence state
    property bool loaded: false
    property bool dirtyBeforeLoad: false
    property bool dirtyHue: false
    property bool dirtyTimerTotal: false
    property bool dirtyAlarms: false
    property int saveSeq: 0
    property bool saveInFlight: false
    property bool saveQueued: false
    property bool watchInFlight: false
    property double localRev: 0
    property string lastSyncedJson: ""
    property string lastBadJson: ""
    property string pendingSaveJson: ""
    property int execSeq: 0
    property int alarmSeq: 0
    readonly property string instanceTag: Math.floor(Math.random() * 1000000).toString(36)
    property bool readFailed: false
    // Keep the 1 Hz poll lightweight. Confirm ENOENT separately from failed reads.
    readonly property string readCmd: "f=\"$HOME/.local/share/m3-expressive-clock/state.json\"; "
        + "if [ -f \"$f\" ]; then cat \"$f\"; "
        + "elif [ -e \"$f\" ] || [ -L \"$f\" ]; then exit 1; "
        + "else python3 -c \"import os,sys\n"
        + "try: os.stat(sys.argv[1])\n"
        + "except FileNotFoundError: sys.exit(4)\n"
        + "sys.exit(1)\" \"$f\"; fi #load-" + instanceTag

    // Timer state
    // The shared preset may change while this instance has its own running/paused session.
    property double timerPresetMs: 5 * 60 * 1000
    property double timerTotalMs: 5 * 60 * 1000
    property double timerRemainingMs: 5 * 60 * 1000
    property double timerEndMs: 0
    property bool timerRunning: false
    property bool timerRinging: false

    // Alarm state
    property int newAlarmHour: 8
    property int newAlarmMinute: 0
    property bool alarmRinging: false
    property string ringingAlarmText: ""
    property var lastTriggeredKeys: ({})
    property double lastAlarmCheckMs: Date.now()

    // Stopwatch state
    property double swElapsedMs: 0
    property double swStartMs: 0
    property bool swRunning: false
    property double swLastLapTotalMs: 0

    readonly property bool isRinging: timerRinging || alarmRinging
    readonly property var tabNames: ["Таймер", "Будильник", "Секундомер"]

    readonly property bool systemIsDark: {
        const c = Kirigami.Theme.backgroundColor
        return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) < 0.5
    }

    M3Palette {
        id: m3
        isDark: root.systemIsDark
        seedHue: 0.75
    }

    ListModel { id: alarmsModel }
    ListModel { id: lapsModel }

    readonly property string primaryRingSource: "file:///usr/share/sounds/freedesktop/stereo/alarm-clock-elapsed.oga"
    readonly property string fallbackRingSource: "file:///usr/share/sounds/freedesktop/stereo/complete.oga"

    MediaPlayer {
        id: ringPlayer
        source: root.primaryRingSource
        loops: MediaPlayer.Infinite
        audioOutput: AudioOutput { volume: 1.0 }
        onErrorOccurred: function(error, errorString) {
            console.warn("M3 Expressive Clock: audio error:", error, errorString)
            if (source.toString() !== root.fallbackRingSource) {
                source = root.fallbackRingSource
                if (root.isRinging) play()
            }
        }
    }

    function handleActivateKey(e, fn) {
        if (e.key === Qt.Key_Return || e.key === Qt.Key_Enter || e.key === Qt.Key_Space) {
            e.accepted = true
            if (!e.isAutoRepeat) fn()
        }
    }

    // --- Encoding & safe subprocess helpers ---
    function toUtf8Base64(str) {
        const clean = Logic.stripUnpairedSurrogates(String(str))
        const utf8 = unescape(encodeURIComponent(clean))
        const bytes = new Uint8Array(utf8.length)
        for (let i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i)
        return Qt.btoa(bytes.buffer)
    }

    function sendNotification(title, body) {
        const b64 = toUtf8Base64(JSON.stringify({ title: String(title), body: String(body) }))
        root.execSeq += 1
        // Base64-decoded JSON avoids shell interpolation of user-entered alarm labels.
        const cmd = "python3 -c \"import base64, json, shutil, subprocess; "
            + "d=json.loads(base64.b64decode('" + b64 + "')); "
            + "bin=shutil.which('notify-send'); "
            + "bin and subprocess.Popen([bin, '-a', 'M3 Expressive Clock', '-u', 'critical', '--', d['title'], d['body']])\" "
            + "#notify-" + root.execSeq
        execSource.connectSource(cmd)
    }

    function playRingSound() {
        if (!root.isRinging) return
        if (ringPlayer.error !== MediaPlayer.NoError) {
            const nextSource = (ringPlayer.source.toString() === root.fallbackRingSource)
                ? root.primaryRingSource : root.fallbackRingSource
            ringPlayer.source = ""
            ringPlayer.source = nextSource
        }
        if (ringPlayer.playbackState !== MediaPlayer.PlayingState) {
            ringPlayer.play()
        }
    }

    function stopRingSound() {
        ringPlayer.stop()
    }

    function stopTimerRinging() {
        const wasTimer = root.timerRinging
        root.timerRinging = false
        if (wasTimer && !root.timerRunning && root.timerRemainingMs <= 0) {
            root.timerTotalMs = root.timerPresetMs
            root.timerRemainingMs = root.timerTotalMs
        }
        if (!root.isRinging) stopRingSound()
    }

    function stopRinging() {
        root.alarmRinging = false
        root.ringingAlarmText = ""
        stopTimerRinging()
    }

    function snoozeAlarm() {
        const now = new Date()
        const next = Logic.addMinutes(now.getHours(), now.getMinutes(), 5)
        addAlarm(next.hour, next.minute, "Повтор (+5м)", true)
        root.alarmRinging = false
        root.ringingAlarmText = ""
        if (!root.isRinging) stopRingSound()
    }

    // --- Timer actions ---
    function setTimerPreset(ms) {
        if (!isFinite(ms) || ms <= 0) return
        root.timerRunning = false
        if (root.timerRinging) stopTimerRinging()
        root.timerPresetMs = ms
        root.timerTotalMs = ms
        root.timerRemainingMs = ms
        if (!root.loaded) root.dirtyTimerTotal = true
        saveState()
    }

    function sampleTimerRemaining() {
        const nowMs = Date.now()
        let rem = root.timerEndMs - nowMs
        if (rem > root.timerRemainingMs) {
            rem = root.timerRemainingMs
            root.timerEndMs = nowMs + rem
        }
        return Math.max(0, rem)
    }

    function finishTimer() {
        root.timerRemainingMs = 0
        root.timerRunning = false
        root.timerRinging = true
        sendNotification("Таймер", "Время вышло")
        playRingSound()
    }

    function toggleTimer() {
        if (root.timerRinging) {
            stopTimerRinging()
            resetTimer()
            return
        }
        if (root.timerRunning) {
            const remaining = sampleTimerRemaining()
            if (remaining <= 0) {
                finishTimer()
            } else {
                root.timerRemainingMs = remaining
                root.timerRunning = false
            }
        } else {
            if (root.timerRemainingMs <= 0) {
                if (root.timerPresetMs <= 0) return
                root.timerTotalMs = root.timerPresetMs
                root.timerRemainingMs = root.timerTotalMs
            }
            root.timerEndMs = Date.now() + root.timerRemainingMs
            root.timerRunning = true
        }
    }

    function resetTimer() {
        root.timerRunning = false
        if (root.timerRinging) stopTimerRinging()
        root.timerTotalMs = root.timerPresetMs
        root.timerRemainingMs = root.timerTotalMs
    }

    // --- Alarm actions ---
    function addAlarm(hour, minute, rawLabel, isOneShot) {
        const label = Logic.sanitizeLabel(Logic.stripUnpairedSurrogates(typeof rawLabel === "string" ? rawLabel : "").trim())
        root.alarmSeq += 1
        const id = "a-" + Date.now() + "-" + root.instanceTag + "-" + root.alarmSeq
        const list = collectAlarms()
        list.push({ alarmId: id, hour: hour, minute: minute, label: label, active: true, oneShot: Boolean(isOneShot) })
        applyAlarms(Logic.sanitizeAlarms(list))
        if (!root.loaded) root.dirtyAlarms = true
        saveState()
    }

    function toggleAlarm(idx) {
        if (idx < 0 || idx >= alarmsModel.count) return
        alarmsModel.setProperty(idx, "active", !alarmsModel.get(idx).active)
        if (!root.loaded) root.dirtyAlarms = true
        saveState()
    }

    function removeAlarm(idx) {
        if (idx < 0 || idx >= alarmsModel.count) return
        delete root.lastTriggeredKeys[alarmsModel.get(idx).alarmId]
        alarmsModel.remove(idx)
        if (!root.loaded) root.dirtyAlarms = true
        saveState()
    }

    function collectAlarms() {
        const items = []
        for (let i = 0; i < alarmsModel.count; i++) {
            const a = alarmsModel.get(i)
            items.push({
                alarmId: String(a.alarmId),
                hour: Number(a.hour),
                minute: Number(a.minute),
                label: String(a.label),
                active: Boolean(a.active),
                oneShot: Boolean(a.oneShot)
            })
        }
        return items
    }

    function applyAlarms(list) {
        if (JSON.stringify(list) === JSON.stringify(collectAlarms())) return
        alarmsModel.clear()
        for (let i = 0; i < list.length; i++) {
            alarmsModel.append(list[i])
        }
    }

    // --- Stopwatch actions ---
    function sampleStopwatchElapsed() {
        const nowMs = Date.now()
        const delta = nowMs - root.swStartMs
        if (delta < root.swElapsedMs) {
            root.swStartMs = nowMs - root.swElapsedMs
            return root.swElapsedMs
        }
        return delta
    }

    function toggleStopwatch() {
        if (root.swRunning) {
            root.swElapsedMs = sampleStopwatchElapsed()
            root.swRunning = false
        } else {
            root.swStartMs = Date.now() - root.swElapsedMs
            root.swRunning = true
        }
    }

    function lapStopwatch() {
        if (!root.swRunning) return
        const total = sampleStopwatchElapsed()
        root.swElapsedMs = total
        const delta = Math.max(0, total - root.swLastLapTotalMs)
        root.swLastLapTotalMs = total
        lapsModel.insert(0, { lapNum: lapsModel.count + 1, lapMs: delta, totalMs: total })
    }

    function resetStopwatch() {
        root.swRunning = false
        root.swElapsedMs = 0
        root.swLastLapTotalMs = 0
        lapsModel.clear()
    }

    function selectHue(hue) {
        m3.seedHue = hue
        if (!root.loaded) root.dirtyHue = true
        saveState()
    }

    // --- Persistence (~/.local/share/m3-expressive-clock/state.json) ---
    function saveState() {
        if (!root.loaded) {
            root.dirtyBeforeLoad = true
            return
        }
        if (root.saveInFlight) {
            root.saveQueued = true
            return
        }
        root.localRev = Math.max(root.localRev + 1, Date.now())
        const payload = JSON.stringify({
            rev: root.localRev,
            seedHue: m3.seedHue,
            timerTotalMs: root.timerPresetMs,
            alarms: collectAlarms()
        }, null, 2)
        const b64 = toUtf8Base64(payload)
        root.pendingSaveJson = payload
        root.saveSeq += 1
        root.saveInFlight = true
        root.saveQueued = false
        const cmd = "python3 -c \"import base64, os, pathlib\n"
            + "p=pathlib.Path.home()/'.local/share/m3-expressive-clock/state.json'\n"
            + "p.parent.mkdir(parents=True, exist_ok=True)\n"
            + "t=p.with_name(f'state.{os.getpid()}.tmp')\n"
            + "try:\n"
            + "    t.write_bytes(base64.b64decode('" + b64 + "'))\n"
            + "    os.replace(t, p)\n"
            + "except BaseException:\n"
            + "    t.unlink(missing_ok=True)\n"
            + "    raise\" #save-" + root.instanceTag + "-" + root.saveSeq
        saveSource.connectSource(cmd)
    }

    function loadJson(raw, preLoadAlarms) {
        if (!raw || raw === root.lastBadJson) return false
        if (raw === root.lastSyncedJson) return true
        try {
            const parsed = JSON.parse(raw)
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
                    || ("alarms" in parsed && !Array.isArray(parsed.alarms))) {
                root.lastBadJson = raw
                console.warn("M3 Expressive Clock: invalid state.json root object")
                return
            }
            root.lastBadJson = ""
            const rev = (typeof parsed.rev === "number" && isFinite(parsed.rev)) ? parsed.rev : 0
            if (rev < root.localRev) return true
            if (rev > root.localRev) root.localRev = rev
            root.lastSyncedJson = raw
            if (!root.dirtyHue && typeof parsed.seedHue === "number" && isFinite(parsed.seedHue)) {
                m3.seedHue = Math.max(0, Math.min(1, parsed.seedHue))
            }
            if (!root.dirtyTimerTotal && typeof parsed.timerTotalMs === "number" && isFinite(parsed.timerTotalMs) && parsed.timerTotalMs > 0) {
                const nextTotal = Logic.adjustDuration(0, parsed.timerTotalMs)
                const isIdle = !root.timerRunning && !root.timerRinging && root.timerRemainingMs === root.timerTotalMs
                root.timerPresetMs = nextTotal
                if (isIdle && nextTotal !== root.timerTotalMs) {
                    root.timerTotalMs = nextTotal
                    root.timerRemainingMs = nextTotal
                }
            }
            const diskAlarms = Array.isArray(parsed.alarms) ? Logic.sanitizeAlarms(parsed.alarms) : null
            if (preLoadAlarms && preLoadAlarms.length > 0) {
                if (diskAlarms !== null) {
                    applyAlarms(Logic.sanitizeAlarms(diskAlarms.concat(preLoadAlarms)))
                }
            } else if (diskAlarms !== null) {
                applyAlarms(diskAlarms)
            }
            return true
        } catch (e) {
            root.lastBadJson = raw
            console.warn("M3 Expressive Clock: failed to parse state.json:", e)
        }
    }

    function pollState() {
        if (root.watchInFlight || root.saveInFlight || root.saveQueued) return
        root.watchInFlight = true
        loadSource.connectSource(root.readCmd)
    }

    Component.onCompleted: pollState()

    Plasma5Support.DataSource {
        id: loadSource
        engine: "executable"
        connectedSources: []
        onNewData: function(sourceName, data) {
            loadSource.disconnectSource(sourceName)
            root.watchInFlight = false
            if (root.saveInFlight || root.saveQueued) return
            const preLoadAlarms = root.dirtyAlarms ? root.collectAlarms() : []
            const hadPreLoadDirty = root.dirtyBeforeLoad || root.dirtyHue || root.dirtyTimerTotal || root.dirtyAlarms
            const status = Number(data["exit code"] ?? 0)
            const missing = status === 4
            if (!missing && (status !== 0 || !root.loadJson((data["stdout"] || "").trim(), preLoadAlarms))) {
                if (!root.readFailed) console.warn("M3 Expressive Clock: cannot load state, retrying")
                root.readFailed = true
                return
            }
            root.readFailed = false
            root.loaded = true
            root.dirtyBeforeLoad = false
            root.dirtyHue = false
            root.dirtyTimerTotal = false
            root.dirtyAlarms = false
            if (hadPreLoadDirty) root.saveState()
        }
    }

    Plasma5Support.DataSource {
        id: saveSource
        engine: "executable"
        connectedSources: []
        onNewData: function(sourceName, data) {
            const exitCode = data["exit code"] !== undefined ? Number(data["exit code"]) : 0
            const errText = data["stderr"] ? data["stderr"].trim() : ""
            if (exitCode !== 0 || errText.length > 0) {
                console.warn("M3 Expressive Clock save error:", exitCode, errText)
            } else {
                root.lastSyncedJson = root.pendingSaveJson
                root.lastBadJson = ""
            }
            root.pendingSaveJson = ""
            saveSource.disconnectSource(sourceName)
            root.saveInFlight = false
            if (root.saveQueued) root.saveState()
        }
    }

    Plasma5Support.DataSource {
        id: execSource
        engine: "executable"
        connectedSources: []
        onNewData: function(sourceName) {
            execSource.disconnectSource(sourceName)
        }
    }

    // --- Ticks ---
    // Timer tick (100ms while running)
    Timer {
        interval: 100
        running: root.timerRunning
        repeat: true
        onTriggered: {
            const rem = root.sampleTimerRemaining()
            if (rem <= 0) {
                root.finishTimer()
            } else {
                root.timerRemainingMs = rem
            }
        }
    }

    // Stopwatch tick (~30fps while running)
    Timer {
        interval: 33
        running: root.swRunning
        repeat: true
        onTriggered: root.swElapsedMs = root.sampleStopwatchElapsed()
    }

    // Alarm checker + cross-instance state sync (1s)
    // shortcut: 1s poll for alarms & state.json sync; alarms catch up after sleep while widget is alive.
    Timer {
        interval: 1000
        running: true
        repeat: true
        onTriggered: {
            const nowMs = Date.now()
            const prevMs = root.lastAlarmCheckMs
            root.lastAlarmCheckMs = nowMs
            const curKey = Logic.minuteKey(new Date(nowMs))
            const triggered = []
            const removeIndices = []
            for (let i = 0; i < alarmsModel.count; i++) {
                const a = alarmsModel.get(i)
                const trigKey = Logic.alarmTriggerKey(a, prevMs, nowMs, root.lastTriggeredKeys[a.alarmId])
                if (trigKey.length > 0) {
                    root.lastTriggeredKeys[a.alarmId] = trigKey
                    triggered.push(Logic.formatHM(a.hour, a.minute) + (a.label.length ? " — " + a.label : ""))
                    if (a.oneShot) removeIndices.push(i)
                }
            }
            Logic.pruneTriggeredKeys(root.lastTriggeredKeys, curKey)
            if (removeIndices.length > 0) {
                for (let j = removeIndices.length - 1; j >= 0; j--) {
                    alarmsModel.remove(removeIndices[j])
                }
                root.saveState()
            }
            if (triggered.length > 0) {
                const summary = triggered.join(", ")
                root.alarmRinging = true
                root.ringingAlarmText = summary
                root.sendNotification("Будильник", summary)
                root.playRingSound()
            }
            root.pollState()
        }
    }

    fullRepresentation: Item {
        anchors.fill: parent
        Layout.minimumWidth: 220
        Layout.minimumHeight: 240
        Layout.preferredWidth: 340
        Layout.preferredHeight: 440
        implicitWidth: 340
        implicitHeight: 440

        // Outer M3 Expressive container (Extra Large Increased: 32px radius)
        Rectangle {
            id: surface
            anchors.fill: parent
            readonly property int pad: Math.max(10, Math.min(18, Math.round(Math.min(width, height) * 0.05)))
            readonly property int gap: Math.max(6, Math.min(12, Math.round(height * 0.025)))
            readonly property int btnH: Math.max(36, Math.min(44, Math.round(height * 0.11)))

            radius: Math.max(20, Math.min(32, Math.round(Math.min(width, height) * 0.1)))
            color: m3.surfaceContainer
            border.width: 1
            border.color: m3.outlineVariant
            clip: true

            Behavior on color { ColorAnimation { duration: 240; easing.type: Easing.OutCubic } }
            Behavior on border.color { ColorAnimation { duration: 240; easing.type: Easing.OutCubic } }

            Flickable {
                id: scrollArea
                anchors.fill: parent
                anchors.margins: surface.pad
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                contentWidth: width
                contentHeight: Math.max(height, mainCol.implicitHeight)
                interactive: contentHeight > height + 1
                onContentHeightChanged: if (contentHeight <= height) contentY = 0

                ColumnLayout {
                    id: mainCol
                    width: scrollArea.width
                    height: Math.max(scrollArea.height, implicitHeight)
                    spacing: surface.gap

                // Header: Title + color picker toggle
                RowLayout {
                    Layout.fillWidth: true
                    spacing: 8

                    Text {
                        text: root.tabNames[root.activeTab]
                        color: m3.onSurface
                        font.pixelSize: Math.max(16, Math.min(22, Math.round(surface.width * 0.068)))
                        font.weight: Font.Bold
                        font.letterSpacing: -0.3
                        elide: Text.ElideRight
                        Layout.alignment: Qt.AlignVCenter
                        Behavior on color { ColorAnimation { duration: 200 } }
                    }

                    Item { Layout.fillWidth: true }

                    // Color picker toggle button (morphs circle <-> squircle when open)
                    Rectangle {
                        id: colorToggleBtn
                        Layout.preferredWidth: 38
                        Layout.preferredHeight: 38
                        radius: root.paletteOpen ? 12 : 19
                        color: root.paletteOpen ? m3.primaryContainer : m3.surfaceContainerHigh
                        border.width: activeFocus ? 2 : 0
                        border.color: m3.primary
                        scale: colorToggleMouse.pressed ? 0.90 : 1.0
                        activeFocusOnTab: true
                        Accessible.role: Accessible.Button
                        Accessible.name: "Выбрать цвет"
                        Accessible.checkable: true
                        Accessible.checked: root.paletteOpen
                        Keys.onPressed: function(e) {
                            root.handleActivateKey(e, function() { root.paletteOpen = !root.paletteOpen })
                        }

                        Behavior on radius { NumberAnimation { duration: 300; easing.type: Easing.OutBack; easing.overshoot: 1.2 } }
                        Behavior on color { ColorAnimation { duration: 200 } }
                        Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutBack } }

                        Rectangle {
                            anchors.centerIn: parent
                            width: 18
                            height: 18
                            radius: 9
                            color: m3.primary
                            border.width: 2
                            border.color: root.paletteOpen ? m3.primaryContainerFg : m3.surfaceContainer
                            Behavior on color { ColorAnimation { duration: 200 } }
                        }

                        MouseArea {
                            id: colorToggleMouse
                            anchors.fill: parent
                            cursorShape: Qt.PointingHandCursor
                            onClicked: root.paletteOpen = !root.paletteOpen
                        }

                        QQC2.ToolTip.visible: colorToggleMouse.containsMouse
                        QQC2.ToolTip.text: "Выбрать цвет"
                        QQC2.ToolTip.delay: 500
                    }
                }

                // Expandable M3 Expressive color swatch bar
                Item {
                    visible: Layout.preferredHeight > 1
                    Layout.fillWidth: true
                    Layout.preferredHeight: root.paletteOpen ? 46 : 0
                    opacity: root.paletteOpen ? 1.0 : 0.0
                    clip: true

                    Behavior on Layout.preferredHeight {
                        NumberAnimation { duration: 300; easing.type: Easing.OutBack; easing.overshoot: 0.7 }
                    }
                    Behavior on opacity { NumberAnimation { duration: 180 } }

                    Rectangle {
                        anchors.fill: parent
                        radius: 23
                        color: m3.surfaceContainerHigh
                        Behavior on color { ColorAnimation { duration: 220 } }

                        RowLayout {
                            anchors.fill: parent
                            anchors.leftMargin: 10
                            anchors.rightMargin: 10
                            spacing: 4

                            Repeater {
                                model: m3.swatches
                                delegate: Item {
                                    id: swatchItem
                                    required property var modelData
                                    readonly property bool selected: Math.abs(m3.seedHue - modelData.hue) < 0.02
                                    Layout.fillWidth: true
                                    Layout.fillHeight: true
                                    activeFocusOnTab: activeFocus || root.paletteOpen
                                    Accessible.role: Accessible.RadioButton
                                    Accessible.name: modelData.name
                                    Accessible.checkable: true
                                    Accessible.checked: selected
                                    onVisibleChanged: if (!visible && focus) focus = false
                                    Connections {
                                        target: root
                                        function onPaletteOpenChanged() {
                                            if (!root.paletteOpen && swatchItem.focus) swatchItem.focus = false
                                        }
                                    }
                                    Keys.onPressed: function(e) {
                                        root.handleActivateKey(e, function() { root.selectHue(modelData.hue) })
                                    }

                                    Rectangle {
                                        readonly property real sz: Math.max(12, Math.min(selected ? 26 : 20, parent.width - 2))
                                        anchors.centerIn: parent
                                        width: sz
                                        height: sz
                                        radius: selected ? Math.round(sz * 0.34) : (sz / 2)
                                        color: modelData.preview
                                        border.width: parent.activeFocus ? 2 : 0
                                        border.color: m3.onSurface
                                        scale: swatchMouse.pressed ? 0.85 : 1.0

                                        Behavior on width { NumberAnimation { duration: 260; easing.type: Easing.OutBack; easing.overshoot: 1.2 } }
                                        Behavior on height { NumberAnimation { duration: 260; easing.type: Easing.OutBack; easing.overshoot: 1.2 } }
                                        Behavior on radius { NumberAnimation { duration: 260; easing.type: Easing.OutBack; easing.overshoot: 1.2 } }
                                        Behavior on scale { NumberAnimation { duration: 120 } }

                                        Rectangle {
                                            anchors.centerIn: parent
                                            width: 8
                                            height: 8
                                            radius: 4
                                            color: "#FFFFFF"
                                            visible: selected
                                            opacity: selected ? 1.0 : 0.0
                                            Behavior on opacity { NumberAnimation { duration: 160 } }
                                        }
                                    }

                                    MouseArea {
                                        id: swatchMouse
                                        anchors.fill: parent
                                        cursorShape: Qt.PointingHandCursor
                                        onClicked: root.selectHue(modelData.hue)
                                    }
                                }
                            }
                        }
                    }
                }

                // Connected M3 Expressive mode switcher
                Rectangle {
                    Layout.fillWidth: true
                    Layout.preferredHeight: 34
                    radius: 17
                    color: m3.surfaceContainerHigh
                    Behavior on color { ColorAnimation { duration: 220 } }

                    RowLayout {
                        anchors.fill: parent
                        anchors.margins: surface.width < 260 ? 2 : 3
                        spacing: surface.width < 260 ? 2 : 3

                        Repeater {
                            model: root.tabNames
                            delegate: Rectangle {
                                id: tabBtn
                                required property int index
                                required property string modelData
                                readonly property bool active: root.activeTab === index
                                readonly property bool hasActivity: (index === 0 && (root.timerRunning || root.timerRinging))
                                    || (index === 1 && root.alarmRinging)
                                    || (index === 2 && root.swRunning)

                                Layout.fillWidth: true
                                Layout.fillHeight: true
                                Layout.preferredWidth: tabTxt.implicitWidth + (hasActivity ? (tabDot.width + tabRow.spacing) : 0) + (surface.width < 260 ? 6 : 12)
                                Layout.minimumWidth: 0
                                radius: active ? 14 : 10
                                color: active ? m3.primaryContainer : "transparent"
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.primary
                                scale: tabMouse.pressed ? 0.96 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.PageTab
                                Accessible.name: modelData
                                Accessible.checkable: true
                                Accessible.checked: active
                                Keys.onPressed: function(e) {
                                    root.handleActivateKey(e, function() { root.activeTab = index })
                                }

                                Behavior on radius { NumberAnimation { duration: 240; easing.type: Easing.OutBack } }
                                Behavior on color { ColorAnimation { duration: 180 } }
                                Behavior on scale { NumberAnimation { duration: 120 } }

                                Row {
                                    id: tabRow
                                    anchors.centerIn: parent
                                    spacing: surface.width < 260 ? 2 : 4

                                    Rectangle {
                                        id: tabDot
                                        visible: tabBtn.hasActivity
                                        width: surface.width < 260 ? 5 : 6
                                        height: width
                                        radius: width / 2
                                        color: m3.primary
                                        anchors.verticalCenter: parent.verticalCenter
                                    }

                                    Text {
                                        id: tabTxt
                                        text: tabBtn.modelData
                                        color: tabBtn.active ? m3.primaryContainerFg : m3.onSurfaceVariant
                                        font.pixelSize: surface.width < 260 ? 10 : (surface.width < 290 ? 11 : 12)
                                        font.weight: tabBtn.active ? Font.DemiBold : Font.Medium
                                        elide: Text.ElideRight
                                        width: Math.min(implicitWidth, Math.max(0, tabBtn.width - (tabBtn.hasActivity ? (tabDot.width + tabRow.spacing) : 0) - 4))
                                        anchors.verticalCenter: parent.verticalCenter
                                        Behavior on color { ColorAnimation { duration: 180 } }
                                    }
                                }

                                MouseArea {
                                    id: tabMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: root.activeTab = index
                                }
                            }
                        }
                    }
                }

                // Active ringing banner (visible across all tabs)
                Rectangle {
                    visible: root.isRinging
                    Layout.fillWidth: true
                    Layout.preferredHeight: 46
                    radius: 18
                    color: m3.primaryContainer

                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: 14
                        anchors.rightMargin: 8
                        spacing: 8

                        Text {
                            text: (root.timerRinging && root.alarmRinging)
                                ? ("Таймер + " + root.ringingAlarmText)
                                : (root.alarmRinging ? ("Будильник " + root.ringingAlarmText) : "Таймер завершён")
                            color: m3.primaryContainerFg
                            font.pixelSize: 13
                            font.weight: Font.DemiBold
                            elide: Text.ElideRight
                            Layout.fillWidth: true
                        }

                        Rectangle {
                            id: snoozeBtn
                            visible: root.alarmRinging
                            Layout.preferredWidth: snoozeTxt.implicitWidth + 16
                            Layout.preferredHeight: 30
                            radius: 15
                            color: m3.surfaceContainerHigh
                            border.width: activeFocus ? 2 : 0
                            border.color: m3.primary
                            activeFocusOnTab: activeFocus || root.alarmRinging
                            Accessible.role: Accessible.Button
                            Accessible.name: "Отложить будильник на 5 минут"
                            onVisibleChanged: if (!visible && focus) focus = false
                            Keys.onPressed: function(e) {
                                root.handleActivateKey(e, function() {
                                    snoozeBtn.focus = false
                                    root.snoozeAlarm()
                                })
                            }

                            Text {
                                id: snoozeTxt
                                anchors.centerIn: parent
                                text: "+5м"
                                color: m3.onSurface
                                font.pixelSize: 12
                                font.weight: Font.DemiBold
                            }

                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.snoozeAlarm()
                            }
                        }

                        Rectangle {
                            id: stopBtn
                            Layout.preferredWidth: stopTxt.implicitWidth + 20
                            Layout.preferredHeight: 30
                            radius: 15
                            color: m3.primary
                            border.width: activeFocus ? 2 : 0
                            border.color: m3.onSurface
                            activeFocusOnTab: activeFocus || root.isRinging
                            Accessible.role: Accessible.Button
                            Accessible.name: "Остановить сигнал"
                            onVisibleChanged: if (!visible && focus) focus = false
                            Keys.onPressed: function(e) {
                                root.handleActivateKey(e, function() {
                                    stopBtn.focus = false
                                    root.stopRinging()
                                })
                            }

                            Text {
                                id: stopTxt
                                anchors.centerIn: parent
                                text: "Стоп"
                                color: m3.primaryFg
                                font.pixelSize: 12
                                font.weight: Font.Bold
                            }

                            MouseArea {
                                anchors.fill: parent
                                cursorShape: Qt.PointingHandCursor
                                onClicked: root.stopRinging()
                            }
                        }
                    }
                }

                // --- Content area (direct visibility avoids StackLayout inheriting hidden tabs' implicitHeight) ---

                // ==================== TAB 0: TIMER ====================
                ColumnLayout {
                    visible: root.activeTab === 0
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: surface.gap

                        // Circular progress ring + time
                        Item {
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Layout.minimumHeight: 104

                            readonly property real ringSize: Math.max(64, Math.min(width - 4, height - 2, 184))
                            readonly property real progress: root.timerRinging ? 1.0
                                : (root.timerTotalMs > 0 ? Math.max(0, Math.min(1, root.timerRemainingMs / root.timerTotalMs)) : 0)

                            Canvas {
                                id: timerRing
                                width: parent.ringSize
                                height: parent.ringSize
                                anchors.centerIn: parent

                                property real animProgress: parent.progress
                                Behavior on animProgress {
                                    NumberAnimation { duration: 120; easing.type: Easing.OutCubic }
                                }
                                onAnimProgressChanged: requestPaint()
                                onWidthChanged: requestPaint()
                                onVisibleChanged: if (visible) requestPaint()
                                onAvailableChanged: if (available) requestPaint()

                                Connections {
                                    target: m3
                                    function onPrimaryChanged() { timerRing.requestPaint() }
                                    function onSurfaceContainerHighestChanged() { timerRing.requestPaint() }
                                }

                                onPaint: {
                                    const ctx = getContext("2d")
                                    ctx.reset()
                                    const cx = width / 2
                                    const cy = height / 2
                                    const stroke = Math.max(5, Math.min(10, Math.round(width * 0.06)))
                                    const r = Math.max(10, Math.min(cx, cy) - stroke)

                                    // Track
                                    ctx.beginPath()
                                    ctx.arc(cx, cy, r, 0, Math.PI * 2)
                                    ctx.strokeStyle = m3.surfaceContainerHighest
                                    ctx.lineWidth = stroke
                                    ctx.stroke()

                                    // Active arc
                                    if (animProgress > 0.001) {
                                        ctx.beginPath()
                                        const start = -Math.PI / 2
                                        ctx.arc(cx, cy, r, start, start + Math.PI * 2 * animProgress)
                                        ctx.strokeStyle = m3.primary
                                        ctx.lineWidth = stroke
                                        ctx.lineCap = "round"
                                        ctx.stroke()
                                    }
                                }
                            }

                            MouseArea {
                                anchors.fill: timerRing
                                enabled: !timerEdit.readOnly
                                cursorShape: Qt.IBeamCursor
                                onClicked: timerEdit.forceActiveFocus()
                            }

                            Column {
                                anchors.centerIn: parent
                                width: Math.max(40, timerRing.width - 24)
                                spacing: 2

                                TextInput {
                                    id: timerEdit
                                    property bool dirty: false

                                    width: parent.width
                                    clip: true
                                    maximumLength: 12
                                    horizontalAlignment: TextInput.AlignHCenter
                                    readOnly: root.timerRunning || root.timerRinging
                                    enabled: !readOnly
                                    activeFocusOnTab: activeFocus || !readOnly
                                    selectByMouse: !readOnly
                                    cursorVisible: activeFocus && !readOnly
                                    text: Logic.formatTimer(root.timerRemainingMs)
                                    color: root.timerRinging ? m3.primary : m3.onSurface
                                    selectionColor: m3.primaryContainer
                                    selectedTextColor: m3.primaryContainerFg
                                    font.pixelSize: Math.max(11, Math.round(timerRing.width * (text.length > 8 ? 0.11 : (text.length > 5 ? 0.145 : 0.21))))
                                    font.weight: Font.Bold
                                    font.letterSpacing: -0.5
                                    Accessible.role: Accessible.EditableText
                                    Accessible.name: "Время таймера"

                                    Behavior on color { ColorAnimation { duration: 180 } }

                                    function restoreBinding() {
                                        dirty = false
                                        text = Qt.binding(function() { return Logic.formatTimer(root.timerRemainingMs) })
                                    }

                                    function cancelEdit() {
                                        restoreBinding()
                                        focus = false
                                    }

                                    function commitEdit() {
                                        if (dirty) {
                                            const ms = Logic.parseTimerInput(text)
                                            if (ms > 0) root.setTimerPreset(ms)
                                        }
                                        restoreBinding()
                                    }

                                    onTextEdited: dirty = true

                                    onReadOnlyChanged: {
                                        if (readOnly) {
                                            if (dirty) restoreBinding()
                                            focus = false
                                        }
                                    }

                                    onFocusChanged: {
                                        if (readOnly && focus) focus = false
                                    }

                                    onActiveFocusChanged: {
                                        if (readOnly) {
                                            focus = false
                                            return
                                        }
                                        if (activeFocus) {
                                            dirty = false
                                            selectAll()
                                            // Defer selectAll so mousePressEvent doesn't clear the selection.
                                            Qt.callLater(function() {
                                                if (timerEdit.activeFocus && !timerEdit.readOnly && !timerEdit.dirty) timerEdit.selectAll()
                                            })
                                        } else {
                                            commitEdit()
                                        }
                                    }

                                    onVisibleChanged: {
                                        if (!visible && (activeFocus || dirty)) cancelEdit()
                                    }

                                    onAccepted: {
                                        commitEdit()
                                        focus = false
                                    }

                                    Keys.onEscapePressed: cancelEdit()
                                }

                                Text {
                                    anchors.horizontalCenter: parent.horizontalCenter
                                    visible: timerRing.width >= 100
                                    text: root.timerRinging ? "Готово"
                                        : (root.timerRunning ? "Идёт отсчёт" : (timerEdit.activeFocus ? "Enter — ок" : "Клик для ввода"))
                                    color: m3.onSurfaceVariant
                                    font.pixelSize: 10
                                    font.weight: Font.Medium
                                }
                            }
                        }

                        // Primary Play/Pause + Reset controls
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Rectangle {
                                Layout.fillWidth: true
                                Layout.preferredHeight: surface.btnH
                                radius: (root.timerRunning || timerPlayMouse.pressed) ? 14 : (surface.btnH / 2)
                                color: root.timerRunning ? m3.primaryContainer : m3.primary
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.onSurface
                                opacity: (!root.timerRunning && root.timerTotalMs <= 0 && !root.timerRinging) ? 0.45 : 1.0
                                scale: timerPlayMouse.pressed ? 0.96 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.Button
                                Accessible.name: root.timerRinging ? "Остановить" : (root.timerRunning ? "Пауза" : "Старт")
                                function trigger() {
                                    if (timerEdit.activeFocus) {
                                        timerEdit.commitEdit()
                                        timerEdit.focus = false
                                    }
                                    root.toggleTimer()
                                }
                                Keys.onPressed: function(e) { root.handleActivateKey(e, trigger) }

                                Behavior on radius { NumberAnimation { duration: 260; easing.type: Easing.OutBack; easing.overshoot: 1.1 } }
                                Behavior on color { ColorAnimation { duration: 180 } }
                                Behavior on scale { NumberAnimation { duration: 120 } }

                                Text {
                                    anchors.centerIn: parent
                                    text: root.timerRinging ? "Остановить" : (root.timerRunning ? "Пауза" : "Старт")
                                    color: root.timerRunning ? m3.primaryContainerFg : m3.primaryFg
                                    font.pixelSize: 14
                                    font.weight: Font.Bold
                                }

                                MouseArea {
                                    id: timerPlayMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: parent.trigger()
                                }
                            }

                            Rectangle {
                                Layout.preferredWidth: Math.min(84, Math.max(64, Math.round(surface.width * 0.27)))
                                Layout.preferredHeight: surface.btnH
                                radius: timerResetMouse.pressed ? 12 : (surface.btnH / 2)
                                color: m3.surfaceContainerHigh
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.primary
                                scale: timerResetMouse.pressed ? 0.94 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.Button
                                Accessible.name: "Сброс таймера"
                                function trigger() {
                                    timerEdit.cancelEdit()
                                    root.resetTimer()
                                }
                                Keys.onPressed: function(e) { root.handleActivateKey(e, trigger) }

                                Behavior on radius { NumberAnimation { duration: 220; easing.type: Easing.OutBack } }
                                Behavior on color { ColorAnimation { duration: 180 } }
                                Behavior on scale { NumberAnimation { duration: 120 } }

                                Text {
                                    anchors.centerIn: parent
                                    text: "Сброс"
                                    color: m3.onSurface
                                    font.pixelSize: 13
                                    font.weight: Font.Medium
                                }

                                MouseArea {
                                    id: timerResetMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: parent.trigger()
                                }
                            }
                        }
                    }

                // ==================== TAB 1: ALARM ====================
                ColumnLayout {
                    visible: root.activeTab === 1
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: surface.gap

                        // Segmented M3 Expressive alarm list
                        ListView {
                            id: alarmList
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Layout.minimumHeight: 72
                            model: alarmsModel
                            spacing: 3
                            clip: true
                            boundsBehavior: Flickable.StopAtBounds

                            Text {
                                anchors.centerIn: parent
                                width: parent.width - 16
                                visible: alarmsModel.count === 0
                                text: "Нет будильников — добавь ниже"
                                color: m3.onSurfaceVariant
                                font.pixelSize: 13
                                wrapMode: Text.WordWrap
                                horizontalAlignment: Text.AlignHCenter
                            }

                            delegate: Rectangle {
                                id: alarmCard
                                required property int index
                                required property int hour
                                required property int minute
                                required property string label
                                required property bool active

                                readonly property bool isFirst: index === 0
                                readonly property bool isLast: index === alarmsModel.count - 1
                                readonly property real targetTopRadius: active ? (isFirst ? 20 : 4) : 16
                                readonly property real targetBottomRadius: active ? (isLast ? 20 : 4) : 16

                                width: alarmList.width
                                height: 56
                                color: active ? m3.surfaceContainerHigh : m3.surfaceContainerLow

                                topLeftRadius: targetTopRadius
                                topRightRadius: targetTopRadius
                                bottomLeftRadius: targetBottomRadius
                                bottomRightRadius: targetBottomRadius

                                Behavior on topLeftRadius { NumberAnimation { duration: 280; easing.type: Easing.OutBack; easing.overshoot: 0.9 } }
                                Behavior on topRightRadius { NumberAnimation { duration: 280; easing.type: Easing.OutBack; easing.overshoot: 0.9 } }
                                Behavior on bottomLeftRadius { NumberAnimation { duration: 280; easing.type: Easing.OutBack; easing.overshoot: 0.9 } }
                                Behavior on bottomRightRadius { NumberAnimation { duration: 280; easing.type: Easing.OutBack; easing.overshoot: 0.9 } }
                                Behavior on color { ColorAnimation { duration: 200 } }

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: 14
                                    anchors.rightMargin: 10
                                    spacing: 10

                                    Column {
                                        Layout.fillWidth: true
                                        Layout.alignment: Qt.AlignVCenter
                                        spacing: 1

                                        Text {
                                            text: Logic.formatHM(alarmCard.hour, alarmCard.minute)
                                            color: alarmCard.active ? m3.onSurface : m3.onSurfaceVariant
                                            font.pixelSize: 19
                                            font.weight: Font.Bold
                                        }

                                        Text {
                                            visible: alarmCard.label.length > 0
                                            text: alarmCard.label
                                            color: m3.onSurfaceVariant
                                            font.pixelSize: 11
                                            elide: Text.ElideRight
                                            width: parent.width
                                        }
                                    }

                                    // M3 Expressive switch
                                    Rectangle {
                                        Layout.preferredWidth: 44
                                        Layout.preferredHeight: 26
                                        radius: 13
                                        color: alarmCard.active ? m3.primary : m3.surfaceContainerHighest
                                        border.width: activeFocus ? 2 : (alarmCard.active ? 0 : 1.5)
                                        border.color: activeFocus ? (alarmCard.active ? m3.onSurface : m3.primary) : m3.outline
                                        Layout.alignment: Qt.AlignVCenter
                                        activeFocusOnTab: true
                                        Accessible.role: Accessible.CheckBox
                                        Accessible.name: "Будильник " + Logic.formatHM(alarmCard.hour, alarmCard.minute) + (alarmCard.label.length ? " " + alarmCard.label : "")
                                        Accessible.checkable: true
                                        Accessible.checked: alarmCard.active
                                        Keys.onPressed: function(e) {
                                            root.handleActivateKey(e, function() { root.toggleAlarm(alarmCard.index) })
                                        }

                                        Behavior on color { ColorAnimation { duration: 180 } }

                                        Rectangle {
                                            width: alarmCard.active ? 20 : 14
                                            height: width
                                            radius: width / 2
                                            y: (parent.height - height) / 2
                                            x: alarmCard.active ? (parent.width - width - 3) : 5
                                            color: alarmCard.active ? m3.primaryFg : m3.outline

                                            Behavior on x { NumberAnimation { duration: 240; easing.type: Easing.OutBack; easing.overshoot: 1.1 } }
                                            Behavior on width { NumberAnimation { duration: 200; easing.type: Easing.OutBack } }
                                            Behavior on color { ColorAnimation { duration: 180 } }
                                        }

                                        MouseArea {
                                            anchors.fill: parent
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.toggleAlarm(alarmCard.index)
                                        }
                                    }

                                    // Delete button
                                    Rectangle {
                                        Layout.preferredWidth: 28
                                        Layout.preferredHeight: 28
                                        radius: 14
                                        color: delAlarmMouse.containsMouse ? m3.surfaceContainerHighest : "transparent"
                                        border.width: activeFocus ? 2 : 0
                                        border.color: m3.primary
                                        opacity: (delAlarmMouse.containsMouse || activeFocus) ? 1.0 : 0.85
                                        Layout.alignment: Qt.AlignVCenter
                                        activeFocusOnTab: true
                                        Accessible.role: Accessible.Button
                                        Accessible.name: "Удалить будильник " + Logic.formatHM(alarmCard.hour, alarmCard.minute)
                                        Keys.onPressed: function(e) {
                                            root.handleActivateKey(e, function() { root.removeAlarm(alarmCard.index) })
                                        }

                                        Text {
                                            anchors.centerIn: parent
                                            text: "×"
                                            color: m3.onSurfaceVariant
                                            font.pixelSize: 18
                                        }

                                        MouseArea {
                                            id: delAlarmMouse
                                            anchors.fill: parent
                                            hoverEnabled: true
                                            cursorShape: Qt.PointingHandCursor
                                            onClicked: root.removeAlarm(alarmCard.index)
                                        }
                                    }
                                }
                            }
                        }

                        // Bottom Add Alarm Bar: HH : MM steppers + label + squircle "+"
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 6

                            // Editable alarm time input (type HH:MM or scroll with mouse wheel)
                            Rectangle {
                                Layout.preferredHeight: surface.btnH
                                Layout.preferredWidth: surface.width < 270 ? 64 : 74
                                radius: surface.btnH / 2
                                color: m3.surfaceContainerHighest
                                border.width: alarmTimeField.activeFocus ? 2 : 0
                                border.color: m3.primary

                                TextInput {
                                    id: alarmTimeField
                                    property bool edited: false
                                    anchors.fill: parent
                                    horizontalAlignment: TextInput.AlignHCenter
                                    verticalAlignment: TextInput.AlignVCenter
                                    text: Logic.formatHM(root.newAlarmHour, root.newAlarmMinute)
                                    color: m3.onSurface
                                    selectionColor: m3.primaryContainer
                                    selectedTextColor: m3.primaryContainerFg
                                    font.pixelSize: surface.width < 270 ? 14 : 15
                                    font.weight: Font.Bold
                                    maximumLength: 8
                                    activeFocusOnTab: true
                                    selectByMouse: true
                                    Accessible.role: Accessible.EditableText
                                    Accessible.name: "Время нового будильника"

                                    function bindTime() {
                                        edited = false
                                        text = Qt.binding(function() { return Logic.formatHM(root.newAlarmHour, root.newAlarmMinute) })
                                    }

                                    function syncFromText() {
                                        const parsed = Logic.parseAlarmTime(text)
                                        if (parsed) {
                                            root.newAlarmHour = parsed.hour
                                            root.newAlarmMinute = parsed.minute
                                        }
                                        bindTime()
                                        return parsed !== null
                                    }

                                    onTextEdited: edited = true

                                    onActiveFocusChanged: {
                                        if (activeFocus) {
                                            edited = false
                                            selectAll()
                                            Qt.callLater(function() {
                                                if (alarmTimeField.activeFocus && !alarmTimeField.edited) alarmTimeField.selectAll()
                                            })
                                        } else {
                                            syncFromText()
                                        }
                                    }

                                    onVisibleChanged: {
                                        if (!visible && activeFocus) {
                                            syncFromText()
                                            focus = false
                                        }
                                    }

                                    onAccepted: {
                                        if (syncFromText()) {
                                            root.addAlarm(root.newAlarmHour, root.newAlarmMinute, alarmLabelField.text)
                                            alarmLabelField.text = ""
                                        }
                                        focus = false
                                    }

                                    Keys.onEscapePressed: {
                                        bindTime()
                                        focus = false
                                    }
                                }

                                MouseArea {
                                    anchors.fill: parent
                                    acceptedButtons: Qt.NoButton
                                    onWheel: function(w) {
                                        if (w.angleDelta.y === 0) {
                                            w.accepted = false
                                            return
                                        }
                                        if (alarmTimeField.activeFocus) alarmTimeField.syncFromText()
                                        const next = Logic.addMinutes(root.newAlarmHour, root.newAlarmMinute, w.angleDelta.y > 0 ? 1 : -1)
                                        root.newAlarmHour = next.hour
                                        root.newAlarmMinute = next.minute
                                        alarmTimeField.bindTime()
                                    }
                                }
                            }

                            Rectangle {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 50
                                Layout.preferredHeight: surface.btnH
                                radius: surface.btnH / 2
                                color: m3.surfaceContainerHighest
                                border.width: alarmLabelField.activeFocus ? 2 : 0
                                border.color: m3.primary

                                QQC2.TextField {
                                    id: alarmLabelField
                                    anchors.fill: parent
                                    anchors.leftMargin: 12
                                    anchors.rightMargin: 12
                                    placeholderText: "Подпись…"
                                    placeholderTextColor: m3.onSurfaceVariant
                                    color: m3.onSurface
                                    font.pixelSize: 13
                                    background: Item {}
                                    verticalAlignment: TextInput.AlignVCenter
                                    selectByMouse: true
                                    Accessible.name: "Подпись будильника"
                                    onVisibleChanged: if (!visible && activeFocus) focus = false
                                    onAccepted: {
                                        if (alarmTimeField.syncFromText()) {
                                            root.addAlarm(root.newAlarmHour, root.newAlarmMinute, text)
                                            text = ""
                                        }
                                    }
                                }
                            }

                            Rectangle {
                                Layout.preferredWidth: surface.btnH
                                Layout.preferredHeight: surface.btnH
                                radius: addAlarmMouse.pressed ? 10 : 16
                                color: m3.primary
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.onSurface
                                scale: addAlarmMouse.pressed ? 0.92 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.Button
                                Accessible.name: "Добавить будильник"
                                function trigger() {
                                    if (alarmTimeField.syncFromText()) {
                                        root.addAlarm(root.newAlarmHour, root.newAlarmMinute, alarmLabelField.text)
                                        alarmLabelField.text = ""
                                    }
                                }
                                Keys.onPressed: function(e) { root.handleActivateKey(e, trigger) }

                                Behavior on radius { NumberAnimation { duration: 220; easing.type: Easing.OutBack; easing.overshoot: 1.2 } }
                                Behavior on color { ColorAnimation { duration: 200 } }
                                Behavior on scale { NumberAnimation { duration: 140; easing.type: Easing.OutBack } }

                                Text {
                                    anchors.centerIn: parent
                                    text: "+"
                                    color: m3.primaryFg
                                    font.pixelSize: 22
                                    font.weight: Font.Bold
                                }

                                MouseArea {
                                    id: addAlarmMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: parent.trigger()
                                }
                            }
                        }
                    }

                // ==================== TAB 2: STOPWATCH ====================
                ColumnLayout {
                    visible: root.activeTab === 2
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: surface.gap

                        // Big expressive readout card
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.preferredHeight: Math.max(64, Math.min(108, Math.round(surface.height * 0.24)))
                            radius: root.swRunning ? 26 : 20
                            color: root.swRunning ? m3.primaryContainer : m3.surfaceContainerHigh

                            Behavior on radius { NumberAnimation { duration: 280; easing.type: Easing.OutBack } }
                            Behavior on color { ColorAnimation { duration: 220 } }

                            Text {
                                anchors.centerIn: parent
                                text: Logic.formatStopwatch(root.swElapsedMs)
                                color: root.swRunning ? m3.primaryContainerFg : m3.onSurface
                                font.pixelSize: Math.max(20, Math.min(38, Math.round(parent.width * (root.swElapsedMs >= 3600000 ? 0.10 : 0.125))))
                                font.weight: Font.Bold
                                font.letterSpacing: -0.5
                                Behavior on color { ColorAnimation { duration: 180 } }
                            }
                        }

                        // Segmented laps list
                        ListView {
                            id: lapsList
                            Layout.fillWidth: true
                            Layout.fillHeight: true
                            Layout.minimumHeight: 56
                            model: lapsModel
                            spacing: 3
                            clip: true
                            boundsBehavior: Flickable.StopAtBounds

                            Text {
                                anchors.centerIn: parent
                                width: parent.width - 16
                                visible: lapsModel.count === 0
                                text: "Круги появятся здесь"
                                color: m3.onSurfaceVariant
                                font.pixelSize: 13
                                wrapMode: Text.WordWrap
                                horizontalAlignment: Text.AlignHCenter
                            }

                            delegate: Rectangle {
                                required property int index
                                required property int lapNum
                                required property double lapMs
                                required property double totalMs

                                readonly property bool isFirst: index === 0
                                readonly property bool isLast: index === lapsModel.count - 1

                                width: lapsList.width
                                height: 40
                                color: m3.surfaceContainerHigh
                                topLeftRadius: isFirst ? 18 : 4
                                topRightRadius: isFirst ? 18 : 4
                                bottomLeftRadius: isLast ? 18 : 4
                                bottomRightRadius: isLast ? 18 : 4

                                RowLayout {
                                    anchors.fill: parent
                                    anchors.leftMargin: 12
                                    anchors.rightMargin: 12
                                    spacing: 6

                                    Text {
                                        text: "#" + lapNum
                                        color: m3.primary
                                        font.pixelSize: surface.width < 270 ? 11 : 13
                                        font.weight: Font.Bold
                                    }

                                    Text {
                                        text: "+" + Logic.formatStopwatch(lapMs)
                                        color: m3.onSurfaceVariant
                                        font.pixelSize: surface.width < 270 ? 11 : 13
                                        Layout.fillWidth: true
                                        horizontalAlignment: Text.AlignHCenter
                                    }

                                    Text {
                                        text: Logic.formatStopwatch(totalMs)
                                        color: m3.onSurface
                                        font.pixelSize: surface.width < 270 ? 11 : 13
                                        font.weight: Font.DemiBold
                                    }
                                }
                            }
                        }

                        // Stopwatch Start/Pause + Lap/Reset controls
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: 8

                            Rectangle {
                                Layout.fillWidth: true
                                Layout.preferredHeight: surface.btnH
                                radius: (root.swRunning || swPlayMouse.pressed) ? 14 : (surface.btnH / 2)
                                color: root.swRunning ? m3.primaryContainer : m3.primary
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.onSurface
                                scale: swPlayMouse.pressed ? 0.96 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.Button
                                Accessible.name: root.swRunning ? "Пауза секундомера" : "Старт секундомера"
                                Keys.onPressed: function(e) {
                                    root.handleActivateKey(e, function() { root.toggleStopwatch() })
                                }

                                Behavior on radius { NumberAnimation { duration: 260; easing.type: Easing.OutBack; easing.overshoot: 1.1 } }
                                Behavior on color { ColorAnimation { duration: 180 } }
                                Behavior on scale { NumberAnimation { duration: 120 } }

                                Text {
                                    anchors.centerIn: parent
                                    text: root.swRunning ? "Пауза" : "Старт"
                                    color: root.swRunning ? m3.primaryContainerFg : m3.primaryFg
                                    font.pixelSize: 14
                                    font.weight: Font.Bold
                                }

                                MouseArea {
                                    id: swPlayMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: root.toggleStopwatch()
                                }
                            }

                            Rectangle {
                                Layout.preferredWidth: Math.min(84, Math.max(64, Math.round(surface.width * 0.27)))
                                Layout.preferredHeight: surface.btnH
                                radius: swSecMouse.pressed ? 12 : (surface.btnH / 2)
                                color: m3.surfaceContainerHigh
                                border.width: activeFocus ? 2 : 0
                                border.color: m3.primary
                                opacity: (!root.swRunning && root.swElapsedMs === 0) ? 0.45 : 1.0
                                scale: swSecMouse.pressed ? 0.94 : 1.0
                                activeFocusOnTab: true
                                Accessible.role: Accessible.Button
                                Accessible.name: root.swRunning ? "Круг" : "Сброс секундомера"
                                function trigger() {
                                    if (root.swRunning) root.lapStopwatch()
                                    else root.resetStopwatch()
                                }
                                Keys.onPressed: function(e) { root.handleActivateKey(e, trigger) }

                                Behavior on radius { NumberAnimation { duration: 220; easing.type: Easing.OutBack } }
                                Behavior on color { ColorAnimation { duration: 180 } }
                                Behavior on scale { NumberAnimation { duration: 120 } }

                                Text {
                                    anchors.centerIn: parent
                                    text: root.swRunning ? "Круг" : "Сброс"
                                    color: m3.onSurface
                                    font.pixelSize: 13
                                    font.weight: Font.Medium
                                }

                                MouseArea {
                                    id: swSecMouse
                                    anchors.fill: parent
                                    cursorShape: Qt.PointingHandCursor
                                    onClicked: parent.trigger()
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
