import QtQuick
import QtTest
import "../contents/ui"

TestCase {
    name: "SegmentCard"

    SegmentCard {
        id: card
        width: 100
        height: 40
        topRadius: 20
        bottomRadius: 4
    }

    function test_radii() {
        const hasCorners = "topLeftRadius" in card
        compare(card.radius, 20)
        if (hasCorners) {
            compare(card["topLeftRadius"], 20)
            compare(card["topRightRadius"], 20)
            compare(card["bottomLeftRadius"], 4)
            compare(card["bottomRightRadius"], 4)
        }
        card.topRadius = 4
        card.bottomRadius = 18
        compare(card.radius, 18)
        if (hasCorners) {
            compare(card["topLeftRadius"], 4)
            compare(card["topRightRadius"], 4)
            compare(card["bottomLeftRadius"], 18)
            compare(card["bottomRightRadius"], 18)
        }
    }
}
