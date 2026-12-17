import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  bridgeEndExecutables,
  defaultZipPath,
  layoutIssues,
  licenseIssues,
  ownLiteralIssues,
} from "./check-tui-dist.mjs";
import {
  autostartValue,
  dottedWireNames,
  FLAVORS,
  flavorConf,
  flavorDistName,
  flavorReadme,
  flavorTargetDir,
  forbiddenEntries,
  licenseEntries,
  ME,
  mergePatch,
  ownForbiddenLiterals,
  sourceOrTeamFallback,
  splitFlavorArg,
  STRIPPED_PROTOCOL_FILES,
  TEAM,
  withFlavorFeatures,
} from "./tui-dist-flavor.mjs";
import {
  clientBuildArgs,
  externalBins,
  hostBuildArgs,
  ownExecutables,
  readmeText,
  TERMINAL_HOST_AUTOSTART_VALUE,
  terminalResourceEntries,
} from "./tui-dist-lib.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC_TAURI = path.join(REPO, "src-tauri");
const team = FLAVORS[TEAM];
const me = FLAVORS[ME];

test("--flavor defaults to team and is taken out of the remaining args", () => {
  assert.deepEqual(splitFlavorArg(["--release"]), { flavor: team, rest: ["--release"] });
  const { flavor, rest } = splitFlavorArg(["--skip-build", "--flavor", "me", "--out", "O"]);
  assert.equal(flavor, me);
  assert.deepEqual(rest, ["--skip-build", "--out", "O"]);
});

test("unknown or missing --flavor values are rejected", () => {
  assert.throws(() => splitFlavorArg(["--flavor", "internal"]), /--flavor/);
  assert.throws(() => splitFlavorArg(["--flavor"]), /--flavor/);
});

test("merge patch follows tauri --config: objects merge, arrays replace, null deletes", () => {
  const merged = mergePatch(
    { a: 1, bundle: { externalBin: ["x", "y"], resources: { p: "p/" }, keep: true } },
    { bundle: { externalBin: ["z"], resources: { q: "q/" }, keep: null } },
  );
  assert.deepEqual(merged, {
    a: 1,
    bundle: { externalBin: ["z"], resources: { p: "p/", q: "q/" } },
  });
});

test("the me config swaps in the -me sidecars and adds me-data / me-captable", () => {
  const conf = flavorConf(SRC_TAURI, me);
  assert.deepEqual(conf.bundle.externalBin, [
    "binaries/agent-sidecar-me",
    "binaries/channel-connector-me",
  ]);
  const targets = terminalResourceEntries(conf, "R", "win32").map(({ to }) => to);
  assert.ok(targets.includes("me-data/"), targets.join(", "));
  assert.ok(targets.includes("me-captable/"), targets.join(", "));
  assert.ok(targets.includes("wt/"), "the Windows terminal package still carries wt/");
  const teamTargets = terminalResourceEntries(flavorConf(SRC_TAURI, team), "R", "win32");
  for (const { to } of teamTargets) assert.ok(targets.includes(to), `${to} dropped`);
  const bins = externalBins(conf, "R", "x86_64-pc-windows-msvc", "win32").map(({ to }) => to);
  assert.deepEqual(bins, ["agent-sidecar-me.exe", "channel-connector-me.exe"]);
});

test("the team config is tauri.conf.json unchanged", () => {
  const raw = JSON.parse(fs.readFileSync(path.join(SRC_TAURI, "tauri.conf.json"), "utf8"));
  assert.deepEqual(flavorConf(SRC_TAURI, team), raw);
});

test("me builds add the me feature to client and host, in their own target root", () => {
  const root = flavorTargetDir("T", me);
  assert.equal(root, path.join("T", "me"));
  const client = withFlavorFeatures(clientBuildArgs(root), me);
  assert.equal(client[client.indexOf("--features") + 1], "client-bin,me");
  assert.equal(client[client.indexOf("--target-dir") + 1], path.join("T", "me", "tui-client"));
  const host = withFlavorFeatures(hostBuildArgs(root), me);
  assert.ok(host.includes("--no-default-features"));
  assert.equal(host[host.indexOf("--features") + 1], "terminal-host,me");
  assert.equal(host[host.indexOf("--target-dir") + 1], path.join("T", "me", "no-gui"));
});

test("team builds keep the old arguments and target dir", () => {
  assert.equal(flavorTargetDir("T", team), "T");
  assert.deepEqual(withFlavorFeatures(clientBuildArgs("T"), team), clientBuildArgs("T"));
  assert.deepEqual(withFlavorFeatures(hostBuildArgs("T"), team), hostBuildArgs("T"));
});

test("D5: the me zip is stabledge-me-tui-<version>-windows-x64, the team zip is unchanged", () => {
  assert.equal(flavorDistName(me, "0.4.6", "win32", "x64"), "stabledge-me-tui-0.4.6-windows-x64");
  assert.equal(flavorDistName(team, "0.4.6", "win32", "x64"), "stabledge-tui-0.4.6-windows-x64");
  const zip = defaultZipPath(path.resolve("R"), "0.4.6", "win32", me);
  assert.equal(path.basename(zip), `stabledge-me-tui-0.4.6-windows-${process.arch}.zip`);
});

test("own executables of the me package are the TUI, the host and the -me sidecars", () => {
  const rels = ownExecutables(flavorConf(SRC_TAURI, me), "win32").map(({ rel }) => rel);
  assert.deepEqual(rels, [
    "stabledge-tui.exe",
    "stabledge-host.exe",
    "agent-sidecar-me.exe",
    "channel-connector-me.exe",
  ]);
});

test("autostart value names follow the data dir and match the Rust sources", () => {
  assert.equal(autostartValue(team), TERMINAL_HOST_AUTOSTART_VALUE);
  assert.equal(autostartValue(me), "StablEdge MeTerminalHost");
  const layout = fs.readFileSync(path.join(SRC_TAURI, "storage-locator/src/layout.rs"), "utf8");
  for (const flavor of [team, me]) {
    assert.ok(layout.includes(`pub const DATA_DIR_NAME: &str = "${flavor.dataDir}";`), flavor.id);
  }
  const constants = fs.readFileSync(path.join(SRC_TAURI, "src/autostart/constants.rs"), "utf8");
  assert.ok(constants.includes('TERMINAL_HOST_RUN_VALUE_SUFFIX: &str = "TerminalHost"'));
});

test("the me readme has no login, names the me autostart value and the license", () => {
  const text = flavorReadme(me, "0.4.6", "win32");
  assert.match(text, /^StablEdge Me 终端版 0\.4\.6/);
  assert.match(text, /不用登录/);
  assert.doesNotMatch(text, /登录页|账号密码/);
  assert.ok(text.includes('/v "StablEdge MeTerminalHost" /f'), text);
  assert.doesNotMatch(text, /\/v StablEdgeTerminalHost/);
  assert.match(text, /--stop-host/);
  assert.match(text, /--self-check/);
  assert.match(text, /FSL-1\.1-ALv2/);
  assert.doesNotMatch(flavorReadme(me, "0.4.6", "linux"), /reg delete/);
});

test("the team readme is the existing text", () => {
  assert.equal(flavorReadme(team, "0.4.6", "win32"), readmeText("0.4.6", "win32"));
});

test("the me package carries LICENSE and NOTICE from export/me-root at the zip root", () => {
  assert.deepEqual(licenseEntries(REPO, team), []);
  const entries = licenseEntries(REPO, me);
  assert.deepEqual(
    entries.map(({ to }) => to),
    ["LICENSE", "NOTICE"],
  );
  for (const { from } of entries) assert.ok(fs.existsSync(from), from);
});

test("me internal builds fall back to the team-named sidecar source, release builds do not need to", () => {
  const dir = path.join("R", "binaries");
  const meSidecar = path.join(dir, "agent-sidecar-me-x86_64-pc-windows-msvc.exe");
  const teamSidecar = path.join(dir, "agent-sidecar-x86_64-pc-windows-msvc.exe");
  const has = (set) => (file) => set.has(file);
  assert.equal(sourceOrTeamFallback(meSidecar, me, has(new Set([teamSidecar]))), teamSidecar);
  assert.equal(
    sourceOrTeamFallback(meSidecar, me, has(new Set([meSidecar, teamSidecar]))),
    meSidecar,
  );
  assert.equal(sourceOrTeamFallback(meSidecar, me, has(new Set())), meSidecar);
  const python = path.join("R", "resources", "python");
  assert.equal(sourceOrTeamFallback(python, me, has(new Set())), python);
  assert.equal(sourceOrTeamFallback(teamSidecar, team, has(new Set())), teamSidecar);
});

test("me packages must not carry team-named sidecars or the team GUI", () => {
  assert.deepEqual(forbiddenEntries(team, "win32"), []);
  const files = [
    "stabledge-tui.exe",
    "agent-sidecar.exe",
    "agent-sidecar-me.exe",
    "python/python.exe",
  ];
  assert.deepEqual(layoutIssues(files, me, "win32"), ["me 包里不该有 agent-sidecar.exe"]);
  assert.deepEqual(layoutIssues(files, team, "win32"), []);
  assert.ok(forbiddenEntries(me, "win32").includes("agent-desktop.exe"));
});

test("file names with spaces at the package root are reported for every flavor", () => {
  const files = ["a b.exe", "python/Lib/script (dev).tmpl", "ok.txt"];
  assert.deepEqual(layoutIssues(files, team, "win32"), ["文件名有空格：a b.exe"]);
  assert.deepEqual(layoutIssues(files, me, "win32"), ["文件名有空格：a b.exe"]);
});

test("license files must be byte-identical to export/me-root", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tui-dist-flavor-"));
  try {
    const [license, notice] = licenseEntries(REPO, me);
    fs.copyFileSync(license.from, path.join(root, "LICENSE"));
    fs.writeFileSync(path.join(root, "NOTICE"), "changed\n");
    assert.deepEqual(licenseIssues(root, REPO, me), [
      `NOTICE 和 ${path.relative(REPO, notice.from)} 不一致`,
    ]);
    fs.copyFileSync(notice.from, path.join(root, "NOTICE"));
    assert.deepEqual(licenseIssues(root, REPO, me), []);
    fs.rmSync(path.join(root, "LICENSE"));
    assert.deepEqual(licenseIssues(root, REPO, me), ["包根没有 LICENSE"]);
    assert.deepEqual(licenseIssues(root, REPO, team), []);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("only dotted wire names are taken from protocol sources", () => {
  const source = [
    'pub const A: &str = "team.offices.list";',
    'pub const B: &str = "team_changed";',
    'pub const C: &str = "TUI_BRIDGE_TEAM_NOT_OFFICE";',
    'pub const D: &str = "tui:bridge.team.notOffice";',
    'pub const E: &str = "team.offices.list";',
  ].join("\n");
  assert.deepEqual(dottedWireNames(source), ["team.offices.list"]);
});

test("me packages forbid team updater keys and stripped bridge methods; team has none", () => {
  const files = {
    [path.join("R", "scripts/tauri.updater.dev.conf.json")]: JSON.stringify({
      plugins: { updater: { pubkey: " DEVKEY " } },
    }),
    [path.join("R", STRIPPED_PROTOCOL_FILES[0])]: 'pub const X: &str = "kb.read";',
  };
  const io = {
    env: { STABLEDGE_UPDATER_PUBKEY: "RELEASEKEY" },
    read: (file) => files[file],
    exists: (file) => file in files,
  };
  assert.deepEqual(ownForbiddenLiterals(me, "R", io), {
    everyExe: ["RELEASEKEY", "DEVKEY"],
    bridgeEnds: ["kb.read"],
  });
  assert.deepEqual(ownForbiddenLiterals(team, "R", io), { everyExe: [], bridgeEnds: [] });
  assert.deepEqual(ownForbiddenLiterals(me, "R", { ...io, env: {} }), {
    everyExe: ["DEVKEY"],
    bridgeEnds: ["kb.read"],
  });
  if (STRIPPED_PROTOCOL_FILES.every((rel) => fs.existsSync(path.join(REPO, rel)))) {
    const real = ownForbiddenLiterals(me, REPO, { env: {} }).bridgeEnds;
    for (const name of ["auth.join_with_code", "account.billing", "team.offices.list"]) {
      assert.ok(real.includes(name), name);
    }
  }
});

test("own executables are scanned for forbidden literals in both encodings", () => {
  const bytes = {
    [path.join("P", "a.exe")]: Buffer.concat([
      Buffer.from("xx"),
      Buffer.from("kb.read", "utf16le"),
    ]),
    [path.join("P", "b.exe")]: Buffer.from("clean"),
  };
  const read = (file) => {
    if (!(file in bytes)) throw new Error("missing");
    return bytes[file];
  };
  const rels = ["a.exe", "b.exe", "gone.exe"];
  assert.deepEqual(ownLiteralIssues("P", rels, ["kb.read"], read), [
    "a.exe：含 Me 包不许有的字面量 kb.read",
  ]);
  assert.deepEqual(ownLiteralIssues("P", rels, [], read), []);
});

test("stripped bridge method names are only scanned in the two bridge ends, not the sidecar", () => {
  const ends = bridgeEndExecutables("win32");
  assert.deepEqual(ends, ["stabledge-tui.exe", "stabledge-host.exe"]);
  const own = ownExecutables(flavorConf(SRC_TAURI, me), "win32").map(({ rel }) => rel);
  for (const rel of ends) assert.ok(own.includes(rel), rel);
  assert.ok(own.some((rel) => rel.startsWith("agent-sidecar") && !ends.includes(rel)));
});
