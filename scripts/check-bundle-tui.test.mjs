import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  checkCliInInstaller,
  checkNoTerminalInInstaller,
  cliEntryIssues,
  formatBytes,
  PE_SUBSYSTEM_CONSOLE,
  peSubsystem,
  HOST_EXE_NAME,
  parseTuiVersion,
  TERMINAL_ONLY_EXES,
  terminalEntryIssues,
  TUI_EXE_NAME,
  versionIssue,
} from "./check-bundle-tui.mjs";
import {
  CLI_COMMAND,
  CLI_INSTALL_DEST,
  CLI_INSTALL_DESTS,
  CLI_LEGACY_ALIASES,
  CLI_STAGED,
  cliResources,
} from "./tui-dist-lib.mjs";

const RELEASE = path.join("C:", "build", "target", "release");
const NSI = path.join(RELEASE, "nsis", "x64", "installer.nsi");
const GUI_LINES = [
  '!define MAINBINARYSRCPATH "C:\\build\\target\\release\\agent-desktop.exe"',
  'File "${MAINBINARYSRCPATH}"',
  'File /a "/oname=agent-sidecar.exe" "C:\\build\\src-tauri\\binaries\\agent-sidecar.exe"',
  'File /a "/oname=terminal\\conpty.dll" "C:\\build\\src-tauri\\resources\\terminal\\conpty.dll"',
];
const nsiText = (extra = []) => [...GUI_LINES, ...extra].join("\r\n");

const run = (text, nsiPath = NSI, exists = (file) => file === NSI) =>
  checkNoTerminalInInstaller({ nsiPath }, { readFile: () => text, exists });

test("parses the version line printed by --version", () => {
  assert.equal(parseTuiVersion("stabledge-tui 0.4.6\r\n"), "0.4.6");
  assert.equal(parseTuiVersion("something else"), null);
  assert.equal(parseTuiVersion(undefined), null);
});

test("version problems are reported in plain words", () => {
  assert.equal(versionIssue({ status: 0, stdout: "stabledge-tui 0.4.6" }, "0.4.6"), null);
  assert.match(versionIssue({ status: 0, stdout: "stabledge-tui 0.1.0" }, "0.4.6"), /0\.1\.0/);
  assert.match(versionIssue({ status: 3, stdout: "" }, "0.4.6"), /退出码 3/);
  assert.match(versionIssue({ error: new Error("ENOENT") }, "0.4.6"), /ENOENT/);
});

test("Q-296: a GUI-only installer passes", () => {
  const result = run(nsiText());
  assert.deepEqual(result.issues, []);
  assert.ok(result.notes.some((note) => note.includes("没有")));
  // resources/terminal/（宿主自己的 ConPTY）不是终端版，不算。
  assert.deepEqual(terminalEntryIssues([{ dest: "terminal\\conpty.dll", source: "x" }]), []);
});

test("Q-296: the TUI client, the terminal host or bundled WT in the installer all fail", () => {
  assert.deepEqual(TERMINAL_ONLY_EXES, [TUI_EXE_NAME, HOST_EXE_NAME]);
  const result = run(
    nsiText([
      `File /a "/oname=${TUI_EXE_NAME}" "C:\\build\\target\\release\\${TUI_EXE_NAME}"`,
      'File /a "/oname=Stabledge-Host.exe" "C:\\build\\target\\release\\stabledge-host.exe"',
      'File /a "/oname=wt\\wt.exe" "C:\\build\\src-tauri\\resources\\wt\\wt.exe"',
      'File /a "/oname=wt\\.portable" "C:\\build\\src-tauri\\resources\\wt\\.portable"',
    ]),
  );
  assert.equal(result.issues.length, 3, result.issues.join("\n"));
  assert.match(result.issues[0], /stabledge-tui\.exe/);
  assert.match(result.issues[1], /stabledge-host\.exe/);
  assert.match(result.issues[2], /wt\\wt\.exe、wt\\\.portable/);
  assert.deepEqual(result.notes, []);
});

test("a long WT listing is cut short", () => {
  const files = Array.from({ length: 9 }, (_, i) => ({ dest: `wt/f${i}.dll`, source: "x" }));
  const [issue] = terminalEntryIssues(files);
  assert.match(issue, /等 9 个/);
  assert.doesNotMatch(issue, /f5\.dll/);
});

test("no NSIS this time skips the check; a missing or broken nsi fails it", () => {
  assert.deepEqual(run(nsiText(), null).issues, []);
  assert.match(run(nsiText(), null).notes.join(), /跳过/);
  assert.match(run(nsiText(), NSI, () => false).issues.join(), /installer\.nsi/);
  assert.match(run("File bogus").issues.join(), /解析 installer\.nsi 失败/);
});

test("sizes are printed in MB", () => {
  assert.equal(formatBytes(174 * 1024 * 1024), "174.0 MB");
});

/** 最小的 PE 头：MZ、e_lfanew=0x80、"PE\0\0"、可选头的 Subsystem。 */
function peHead(subsystem) {
  const buffer = Buffer.alloc(0x200);
  buffer.writeUInt16LE(0x5a4d, 0);
  buffer.writeUInt32LE(0x80, 0x3c);
  buffer.writeUInt32LE(0x00004550, 0x80);
  buffer.writeUInt16LE(subsystem, 0x80 + 24 + 68);
  return buffer;
}

const CLI_LINE = 'File /a "/oname=bin\\se.exe" "C:\\build\\src-tauri\\binaries\\se.exe"';
const ALIAS_LINE =
  'File /a "/oname=bin\\stabledge.exe" "C:\\build\\src-tauri\\binaries\\stabledge.exe"';
const CLI_LINES = [CLI_LINE, ALIAS_LINE];
const runCli = (text, readHead, nsiPath = NSI) =>
  checkCliInInstaller(
    { nsiPath },
    { readFile: () => text, exists: (file) => file === NSI, readHead },
  );

test("PE subsystem is read from the optional header", () => {
  assert.equal(peSubsystem(peHead(PE_SUBSYSTEM_CONSOLE)), PE_SUBSYSTEM_CONSOLE);
  assert.equal(peSubsystem(peHead(2)), 2);
  assert.equal(peSubsystem(Buffer.from("not a pe")), null);
});

test("Q-316: console bin\\se.exe and its alias pass; missing, GUI or unreadable fails", () => {
  const ok = runCli(nsiText(CLI_LINES), () => peHead(PE_SUBSYSTEM_CONSOLE));
  assert.deepEqual(ok.issues, []);
  assert.match(ok.notes.join(), /控制台/);

  const none = runCli(nsiText(), () => peHead(3)).issues.join();
  assert.match(none, /缺 bin\\se\.exe/);
  assert.match(none, /缺 bin\\stabledge\.exe/);
  const noAlias = runCli(nsiText([CLI_LINE]), () => peHead(3)).issues;
  assert.deepEqual(noAlias, ["图形版安装包缺 bin\\stabledge.exe（Q-316/318 命令行小程序）"]);
  assert.match(runCli(nsiText(CLI_LINES), () => peHead(2)).issues.join(), /Subsystem=2/);
  const unreadable = () => {
    throw new Error("EACCES");
  };
  assert.match(runCli(nsiText(CLI_LINES), unreadable).issues.join(), /EACCES/);
  assert.match(runCli(nsiText(), unreadable, null).notes.join(), /跳过/);
  assert.deepEqual(
    cliEntryIssues([{ dest: "bin/SE.exe", source: "x" }], () => peHead(3), ["bin\\se.exe"]),
    [],
  );
});

test("cli names: se first, old name as alias, both staged and mapped into bin\\", () => {
  assert.equal(CLI_COMMAND, "se");
  assert.deepEqual([...CLI_LEGACY_ALIASES], ["stabledge"]);
  assert.equal(CLI_INSTALL_DEST, "bin\\se.exe");
  assert.deepEqual([...CLI_INSTALL_DESTS], ["bin\\se.exe", "bin\\stabledge.exe"]);
  assert.deepEqual(cliResources(), {
    "binaries/se.exe": "bin/se.exe",
    "binaries/stabledge.exe": "bin/stabledge.exe",
  });
  assert.equal(new Set(CLI_STAGED.map((entry) => entry.source)).size, CLI_STAGED.length);
});

test("cli names match the team values in tui/src/flavor.rs", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const flavor = fs.readFileSync(path.join(here, "..", "tui", "src", "flavor.rs"), "utf8");
  const team = flavor.split('#[cfg(feature = "me")]')[0];
  assert.match(team, new RegExp(`CLI_NAME: &str = "${CLI_COMMAND}";`));
  const aliases = CLI_LEGACY_ALIASES.map((name) => `"${name}"`).join(", ");
  assert.ok(team.includes(`CLI_LEGACY_ALIASES: &[&str] = &[${aliases}];`));
});
