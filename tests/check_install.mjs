import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, "..")
const installScript = path.join(repoRoot, "install.sh")

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "m3clock-install-"))

try {
    const xdgData = path.join(tmpDir, "xdg data")
    fs.mkdirSync(xdgData, { recursive: true })
    const env = { ...process.env, XDG_DATA_HOME: xdgData }

    // 1. Fresh install into isolated XDG_DATA_HOME
    execFileSync("bash", [installScript], { env, encoding: "utf8" })

    const installedDir = path.join(xdgData, "plasma", "plasmoids", "m3expressiveclock")
    for (const rel of [
        "metadata.json",
        "LICENSE",
        "contents/ui/main.qml",
        "contents/ui/M3Palette.qml",
        "contents/ui/SegmentCard.qml",
        "contents/ui/clock_logic.js",
    ]) {
        assert.ok(fs.existsSync(path.join(installedDir, rel)), `missing installed runtime file: ${rel}`)
    }
    for (const forbidden of ["tests", "install.sh", "README.md", ".git"]) {
        assert.ok(!fs.existsSync(path.join(installedDir, forbidden)), `dev file leaked into plasmoid dir: ${forbidden}`)
    }

    // 2. Upgrade removes stale dev files left by earlier installs
    fs.mkdirSync(path.join(installedDir, "tests"), { recursive: true })
    fs.writeFileSync(path.join(installedDir, "tests", "stale.mjs"), "// stale\n", "utf8")
    fs.writeFileSync(path.join(installedDir, "install.sh"), "# stale\n", "utf8")

    execFileSync("bash", [installScript], { env, encoding: "utf8" })
    assert.ok(!fs.existsSync(path.join(installedDir, "tests")), "upgrade did not remove stale tests/")
    assert.ok(!fs.existsSync(path.join(installedDir, "install.sh")), "upgrade did not remove stale install.sh")
    assert.ok(fs.existsSync(path.join(installedDir, "contents/ui/main.qml")), "runtime main.qml missing after upgrade")

    console.log("install.sh isolated package checks: all checks passed")
} finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
}
