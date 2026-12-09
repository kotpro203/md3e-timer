#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ID="m3expressiveclock"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cp -a "$DIR/metadata.json" "$DIR/contents" "$DIR/LICENSE" "$STAGE/"

if kpackagetool6 --type Plasma/Applet --show "$ID" >/dev/null 2>&1; then
    kpackagetool6 --type Plasma/Applet --upgrade "$STAGE"
else
    kpackagetool6 --type Plasma/Applet --install "$STAGE"
fi
