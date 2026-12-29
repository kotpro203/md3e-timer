import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const script = fileURLToPath(new URL("../install.sh", import.meta.url))
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "m3clock-install-rollback-"))

try {
    const xdg = path.join(tmp, "xdg data")
    const packages = path.join(xdg, "plasma", "plasmoids")
    const target = path.join(packages, "m3expressiveclock")
    const syspath = path.join(tmp, "system", "plasma", "plasmoids", "m3expressiveclock")
    const home = path.join(tmp, "home")
    fs.mkdirSync(home)
    const bin = path.join(tmp, "bin")
    const logfile = path.join(tmp, "operations.log")
    fs.mkdirSync(bin)
    fs.mkdirSync(syspath, {recursive: true})
    fs.writeFileSync(path.join(syspath, "system-marker"), "never modify me")
    // --show sees either the installed user package or a packaged system copy.
    // Model KPackage's remove-before-install upgrade behavior and a failed replacement.
    fs.writeFileSync(path.join(bin, "kpackagetool6"), `#!/usr/bin/env bash
set -eu
root=""
op=""
stage=""
while (($#)); do
    case "$1" in
        --type) shift ;;
        --packageroot) root="$2"; shift ;;
        --show) exit 0 ;;
        --install|--upgrade) op="$1"; stage="$2"; shift ;;
        *) exit 99 ;;
    esac
    shift
done
root=\${root:-$XDG_DATA_HOME/plasma/plasmoids}
[[ "$root" == "$XDG_DATA_HOME/plasma/plasmoids" ]]
dest="$root/m3expressiveclock"
printf '%s\\n' "$op" >> "$TEST_LOG"
case "$op" in
    --upgrade)
        [ -d "$dest" ] || exit 3
        rm -rf -- "$dest"
        if [ "$TEST_MODE" = conflict ]; then
            mkdir -p "$dest"
            printf concurrent > "$dest/concurrent-marker"
            exit 4
        elif [ "$TEST_MODE" = fail ]; then
            exit 4
        fi
        ;;
    --install)
        [ ! -e "$dest" ] || exit 3
        ;;
    *) exit 99 ;;
esac
mkdir -p "$dest"
cp -a "$stage/." "$dest/"
`, {mode: 0o755})
    const env = {
        ...process.env, HOME: home, XDG_DATA_HOME: xdg, TEST_LOG: logfile,
        PATH: bin + path.delimiter + process.env.PATH
    }
    function run(mode) {
        return spawnSync("bash", [script], {env: {...env, TEST_MODE: mode}, encoding: "utf8"})
    }
    const marker = path.join(target, "old-marker")
    fs.mkdirSync(path.join(target, "contents/ui"), {recursive: true})
    fs.writeFileSync(path.join(target, "contents/ui/main.qml"), "old main")
    fs.writeFileSync(marker, "previous install")
    // --upgrade removes old package then errors; exact original files must survive.
    const failed = run("fail")
    assert.equal(failed.status, 4)
    assert.equal(fs.readFileSync(marker, "utf8"), "previous install")
    assert.equal(fs.readFileSync(path.join(target, "contents/ui/main.qml"), "utf8"), "old main")

    fs.rmSync(target, {recursive: true})
    fs.rmSync(logfile)
    // A system package does not count as a local install.
    const initial = run("ok")
    assert.equal(initial.status, 0, initial.stderr)
    assert.equal(fs.readFileSync(logfile, "utf8"), "--install\n")
    assert.equal(fs.readFileSync(path.join(syspath, "system-marker"), "utf8"), "never modify me")
    fs.writeFileSync(marker, "previous install")

    // Successful upgrade replaces the old package.
    const success = run("ok")
    assert.equal(success.status, 0, success.stderr)
    assert.ok(!fs.existsSync(marker))
    assert.equal(fs.readdirSync(path.dirname(packages)).filter(name => name.startsWith(".m3expressiveclock-backup.")).length, 0)
    fs.writeFileSync(marker, "another previous install")

    // A concurrent replacement must never be overwritten by rollback.
    const conflict = run("conflict")
    assert.equal(conflict.status, 4)
    assert.equal(fs.readFileSync(path.join(target, "concurrent-marker"), "utf8"), "concurrent")
    assert.ok(!fs.existsSync(marker))
    const backupRoot = path.dirname(packages)
    const backups = fs.readdirSync(backupRoot).filter(name => name.startsWith(".m3expressiveclock-backup."))
    assert.equal(backups.length, 1)
    assert.equal(fs.readFileSync(path.join(backupRoot, backups[0], "m3expressiveclock", "old-marker"), "utf8"), "another previous install")
    assert.ok(conflict.stderr.includes(backups[0]), "recovery backup location reported")
    // A local symlink must not cause the installer to modify a system package.
    fs.rmSync(target, {recursive: true})
    fs.symlinkSync(syspath, target)
    const calls = fs.readFileSync(logfile, "utf8")
    const symlink = run("ok")
    assert.equal(symlink.status, 1)
    assert.ok(fs.lstatSync(target).isSymbolicLink())
    assert.equal(fs.readFileSync(logfile, "utf8"), calls)
    assert.equal(fs.readFileSync(path.join(syspath, "system-marker"), "utf8"), "never modify me")
    console.log("install.sh mocked rollback & conflict checks: all checks passed")
} finally {
    fs.rmSync(tmp, {recursive: true, force: true})
}
