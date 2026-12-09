import QtQuick

// Material 3 Expressive tonal palette generated from a seed hue (0..1) + light/dark mode.
QtObject {
    id: palette

    property real seedHue: 0.75
    property bool isDark: true

    readonly property var swatches: [
        { name: "Rose",      hue: 0.96, preview: "#E85D75" },
        { name: "Tangerine", hue: 0.05, preview: "#E67347" },
        { name: "Amber",     hue: 0.11, preview: "#D99B26" },
        { name: "Matcha",    hue: 0.34, preview: "#5FA352" },
        { name: "Teal",      hue: 0.49, preview: "#2A9D8F" },
        { name: "Cobalt",    hue: 0.61, preview: "#4A7CF7" },
        { name: "Violet",    hue: 0.75, preview: "#8C63E6" },
        { name: "Berry",     hue: 0.87, preview: "#C955B0" }
    ]

    // Surface hierarchy (M3 tonal elevation tinted subtly by seed hue)
    readonly property color surfaceContainer: isDark
        ? Qt.hsla(seedHue, 0.14, 0.13, 0.94)
        : Qt.hsla(seedHue, 0.22, 0.94, 0.95)

    readonly property color surfaceContainerLow: isDark
        ? Qt.hsla(seedHue, 0.12, 0.10, 0.90)
        : Qt.hsla(seedHue, 0.18, 0.97, 0.92)

    readonly property color surfaceContainerHigh: isDark
        ? Qt.hsla(seedHue, 0.16, 0.18, 1.0)
        : Qt.hsla(seedHue, 0.28, 0.90, 1.0)

    readonly property color surfaceContainerHighest: isDark
        ? Qt.hsla(seedHue, 0.18, 0.22, 1.0)
        : Qt.hsla(seedHue, 0.28, 0.86, 1.0)

    function _lin(c) {
        return c <= 0.04045 ? (c / 12.92) : Math.pow((c + 0.055) / 1.055, 2.4)
    }

    function _lum(col) {
        return 0.2126 * _lin(col.r) + 0.7152 * _lin(col.g) + 0.0722 * _lin(col.b)
    }

    function contrastRatio(a, b) {
        const l1 = _lum(a)
        const l2 = _lum(b)
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
    }

    function _lightPrimary(h, bg) {
        const white = Qt.rgba(1, 1, 1, 1)
        for (let l = 0.42; l >= 0.10; l -= 0.01) {
            const c = Qt.hsla(h, 0.68, l, 1.0)
            if (contrastRatio(c, white) >= 4.6 && contrastRatio(c, bg) >= 4.6) {
                return c
            }
        }
        return Qt.hsla(h, 0.68, 0.25, 1.0)
    }

    // Primary expressive accent
    readonly property color primary: isDark
        ? Qt.hsla(seedHue, 0.78, 0.78, 1.0)
        : _lightPrimary(seedHue, surfaceContainerHigh)

    readonly property color primaryFg: isDark
        ? Qt.hsla(seedHue, 0.65, 0.15, 1.0)
        : "#FFFFFF"

    readonly property color primaryContainer: isDark
        ? Qt.hsla(seedHue, 0.50, 0.28, 1.0)
        : Qt.hsla(seedHue, 0.85, 0.88, 1.0)

    readonly property color primaryContainerFg: isDark
        ? Qt.hsla(seedHue, 0.85, 0.92, 1.0)
        : Qt.hsla(seedHue, 0.75, 0.18, 1.0)

    // Secondary container (used for pills & badges)
    readonly property color secondaryContainer: isDark
        ? Qt.hsla(seedHue, 0.28, 0.25, 1.0)
        : Qt.hsla(seedHue, 0.40, 0.86, 1.0)

    readonly property color secondaryContainerFg: isDark
        ? Qt.hsla(seedHue, 0.45, 0.90, 1.0)
        : Qt.hsla(seedHue, 0.45, 0.20, 1.0)

    // Text & borders
    readonly property color onSurface: isDark
        ? Qt.hsla(seedHue, 0.12, 0.93, 1.0)
        : Qt.hsla(seedHue, 0.16, 0.12, 1.0)

    readonly property color onSurfaceVariant: isDark
        ? Qt.hsla(seedHue, 0.12, 0.70, 1.0)
        : Qt.hsla(seedHue, 0.14, 0.36, 1.0)

    readonly property color outline: isDark
        ? Qt.hsla(seedHue, 0.14, 0.56, 1.0)
        : Qt.hsla(seedHue, 0.14, 0.48, 1.0)

    readonly property color outlineVariant: isDark
        ? Qt.hsla(seedHue, 0.14, 0.28, 1.0)
        : Qt.hsla(seedHue, 0.20, 0.78, 1.0)
}
