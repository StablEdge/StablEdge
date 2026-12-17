import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { FIELDS_FILE, run } from "./check-terminal-fields.mjs";
import {
  CODE_FLAVORS,
  compareVersions,
  mirrorFailures,
  nameFailures,
  parseTuiNames,
  shapeFailures,
  sharedSourceFailures,
} from "./terminal-fields-rules.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const realFields = () => JSON.parse(fs.readFileSync(path.join(REPO, FIELDS_FILE), "utf8"));
const has = (failures, piece) => failures.some((failure) => failure.includes(piece));

const TUI_SOURCE = `#[cfg(not(feature = "me"))]
mod values {
    pub const TERMINAL_CLI_NAME: &str = "stabledge-tui";
    pub const NPM_CLI_NAME: Option<&str> = None;
    pub const CLI_NAME: &str = "se";
    pub const CLI_LEGACY_ALIASES: &[&str] = &["stabledge"];
}

#[cfg(feature = "me")]
mod values {
    pub const TERMINAL_CLI_NAME: &str = if cfg!(target_os = "linux") {
        "seme"
    } else {
        "stabledge-tui"
    };
    pub const NPM_CLI_NAME: Option<&str> = Some("seme");
    pub const CLI_NAME: &str = "seme";
    pub const CLI_LEGACY_ALIASES: &[&str] = &[];
}
`;
const tuiByFlavor = () => ({
  official: parseTuiNames(TUI_SOURCE, CODE_FLAVORS.official.cfg),
  me: parseTuiNames(TUI_SOURCE, CODE_FLAVORS.me.cfg),
});

const SOURCES = Object.freeze({
  commandSet: "pub fn help_text(program: &str) -> String {}\npub fn print_help(program: &str) {}",
  terminal: "pub fn print_help() {\n    command_set::print_help(&program);\n}",
  client: "Cli::Help => return tui::print_help(),",
  gui: [
    'const SHARED_COMMAND: bool = cfg!(all(feature = "me", windows));',
    "_ if SHARED_COMMAND => shared_command(&args, &name),",
    "command_set::print_help(name);",
  ].join("\n"),
});

test("仓库里的终端字段和代码对得上", () => {
  assert.deepEqual(run({ only: "me" }), []);
});

test("--flavor 只核一个形态；不认识的形态报错", () => {
  assert.deepEqual(run({ only: "me" }), []);
  assert.ok(has(run({ only: "nope" }), "没有这个形态"));
});

test("版本比较只看 X.Y.Z 三段数字", () => {
  assert.ok(compareVersions("0.4.9", "0.4.8") > 0);
  assert.ok(compareVersions("0.4.10", "0.4.9") > 0);
  assert.equal(compareVersions("0.4.8", "0.4.8"), 0);
  assert.ok(compareVersions("0.4.7", "0.4.8") < 0);
});

test("格式：缺字段、zip 名没带版本位、理由太短、到期版本写错都报", () => {
  const fields = realFields();
  delete fields.me.terminal.npmCacheDir;
  fields.me.terminal.zipName = "stabledge-me-tui-windows-x64";
  fields.official.terminal.sameName[0].reason = "短";
  fields.official.terminal.sameName[0].until = "0.4";
  const failures = shapeFailures(fields);
  assert.ok(has(failures, "me.terminal.npmCacheDir"));
  assert.ok(has(failures, "zipName 要带 {version}"));
  assert.ok(has(failures, "reason 至少"));
  assert.ok(has(failures, "until 只能是"));
  assert.deepEqual(shapeFailures(realFields()), []);
});

test("从 tui/src/flavor.rs 取 Windows 上的命令名", () => {
  const names = tuiByFlavor();
  assert.deepEqual(names.official, {
    cli: "se",
    aliases: ["stabledge"],
    terminalCli: "stabledge-tui",
    npmCli: null,
  });
  assert.deepEqual(names.me, {
    cli: "seme",
    aliases: [],
    terminalCli: "stabledge-tui",
    npmCli: "seme",
  });
  assert.equal(parseTuiNames(TUI_SOURCE.replace(/\n/g, "\r\n"), CODE_FLAVORS.me.cfg).cli, "seme");
  assert.equal(parseTuiNames("", CODE_FLAVORS.me.cfg), null);
});

test("镜像：zip 名、npm 命令、guiSameCommand 和代码不一致都报", () => {
  const terminal = realFields().me.terminal;
  const npmManifest = JSON.parse(
    fs.readFileSync(path.join(REPO, "npm/stabledge-me/package.json"), "utf8"),
  );
  const ctx = { tuiNames: tuiByFlavor().me, npmManifest };
  assert.deepEqual(mirrorFailures("me", terminal, ctx), []);
  assert.ok(has(mirrorFailures("me", { ...terminal, zipName: "x-{version}" }, ctx), "zipName"));
  assert.ok(has(mirrorFailures("me", { ...terminal, npmBins: ["seme", "x"] }, ctx), "npmBins"));
  assert.ok(has(mirrorFailures("me", { ...terminal, sameName: [] }, ctx), "guiSameCommand"));
  assert.ok(has(mirrorFailures("me", terminal, { ...ctx, npmManifest: null }), "没有 name 为"));
  assert.ok(has(mirrorFailures("me", terminal, { ...ctx, tuiNames: null }), "找不到"));
  assert.ok(has(mirrorFailures("other", terminal, ctx), "CODE_FLAVORS"));
});

test("撞名：跨形态同名一律报", () => {
  const fields = realFields();
  fields.me.terminal.autostartValue = fields.official.terminal.autostartValue;
  assert.ok(has(nameFailures(fields, tuiByFlavor(), "0.4.7"), "跨形态不许同名"));
  const names = tuiByFlavor();
  names.me.cli = "se";
  assert.ok(has(nameFailures(realFields(), names, "0.4.7"), "se 同时出现在 official、me"));
});

test("撞名：同一形态同名要登记、到期报、登记了却不同名也报", () => {
  assert.deepEqual(nameFailures(realFields(), tuiByFlavor(), "0.4.8"), []);
  assert.ok(has(nameFailures(realFields(), tuiByFlavor(), "0.4.9"), "只放行到 0.4.8"));
  const missing = realFields();
  missing.me.terminal.sameName = [];
  assert.ok(has(nameFailures(missing, tuiByFlavor(), "0.4.7"), "没在 sameName 里登记"));
  const names = tuiByFlavor();
  names.official.aliases = [];
  assert.ok(has(nameFailures(realFields(), names, "0.4.7"), "删掉这条"));
});

test("同源：两个入口都走 command_set、图形包按 feature 打开转交", () => {
  const fields = realFields();
  assert.deepEqual(sharedSourceFailures(fields, SOURCES), []);
  const own = { ...SOURCES, gui: SOURCES.gui.replace("command_set::print_help", "print_own_help") };
  assert.ok(has(sharedSourceFailures(fields, own), "command_set::print_help"));
  const table = { ...SOURCES, terminal: `${SOURCES.terminal}\nt!("tui:cli.usage")` };
  assert.ok(has(sharedSourceFailures(fields, table), "另起了一张帮助表"));
  const off = { ...SOURCES, gui: SOURCES.gui.replace('feature = "me", ', "") };
  assert.ok(has(sharedSourceFailures(fields, off), "SHARED_COMMAND"));
  const client = { ...SOURCES, client: "Cli::Help => print_other()," };
  assert.ok(has(sharedSourceFailures(fields, client), "tui::print_help()"));
  fields.official.terminal.sameName[0].with = "cli";
  assert.ok(has(sharedSourceFailures(fields, SOURCES), "没有 feature"));
});
