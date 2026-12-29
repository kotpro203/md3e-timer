import QtQuick

// Qt 6.6 (early Plasma 6) has only a uniform Rectangle radius.
Rectangle {
    id: card

    property real topRadius: 0
    property real bottomRadius: 0
    radius: Math.max(topRadius, bottomRadius)

    // Per-corner radii were introduced in Qt 6.7. Resolve them at runtime
    // instead of making the entire widget fail to load on earlier Qt.
    Component.onCompleted: {
        if ("topLeftRadius" in card) {
            card["topLeftRadius"] = Qt.binding(function() { return card.topRadius })
            card["topRightRadius"] = Qt.binding(function() { return card.topRadius })
            card["bottomLeftRadius"] = Qt.binding(function() { return card.bottomRadius })
            card["bottomRightRadius"] = Qt.binding(function() { return card.bottomRadius })
        }
    }
}
