/**
 * 形态矩阵终端字段门禁的规则（纯函数，只收数据和源码文本、返回失败说明）；读文件和命令行在
 * check-terminal-fields.mjs，单测在 check-terminal-fields.test.mjs。规则说明见 check-terminal-fields.mjs 开头。
 */
import { autostartValue, FLAVORS, flavorDistName } from "../tui-dist-flavor.mjs";
import { BIN_NAME, HOST_BIN_NAME } from "../tui-dist-lib.mjs";

export const TUI_FLAVOR_FILE = "tui/src/flavor.rs";
export const NPM_DIR = "npm";
const LAUNCHER_FIELD = "stabledgeLauncher";
/** 同 npm/launcher-core/lib/paths.mjs 的 RUNTIME_DIR。 */
const RUNTIME_DIR = "npm-runtime";
const VERSION_SLOT = "{version}";
const WIN_PLATFORM = "win32";
const WIN_ARCH = "x64";
const WIN_EXE = ".exe";
const MIN_REASON = 6;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const STRING_FIELDS = Object.freeze(["zipName", "autostartValue", "npmPackage", "npmCacheDir"]);
/** sameName.with：cli 是图形包命令名（CLI_NAME），cliAlias 是它的旧名别名（CLI_LEGACY_ALIASES）。 */
const WITH_CLI = "cli";
const WITH_ALIAS = "cliAlias";

/** 矩阵形态 → 代码里的形态：tui-dist 的 --flavor、tui/src/flavor.rs 的 cfg、cargo feature。 */
export const CODE_FLAVORS = Object.freeze({
  official: Object.freeze({ dist: "team", cfg: '#[cfg(not(feature = "me"))]', feature: null }),
  me: Object.freeze({ dist: "me", cfg: '#[cfg(feature = "me")]', feature: "me" }),
});

/** 同源检查看的源码（相对仓库根）。 */
export const ENTRY_SOURCES = Object.freeze({
  commandSet: "tui/src/headless/command_set.rs",
  terminal: "tui/src/cli.rs",
  client: "tui/src/bin/client.rs",
  gui: "tui/src/bin/cli.rs",
});
const PRINT_HELP_CALL = "command_set::print_help(";
/** 另起一张帮助表的迹象：自己拼「用法」那一行。 */
const OWN_USAGE_KEY = '"tui:cli.usage"';
const SHARED_COMMAND_RE = /const SHARED_COMMAND: bool = cfg!\(([^;]*)\);/;

const json = (value) => JSON.stringify(value);
const isText = (value) =>
  typeof value === "string" && value.trim() !== "" && value.trim() === value;

/** `a` 比 `b` 新返回正数（只认 X.Y.Z）。 */
export function compareVersions(a, b) {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pa[i] - pb[i];
  return 0;
}

/** 数据本身的格式：每个形态 `terminal` 为 null（没有终端产品）或字段齐全的对象。 */
export function shapeFailures(fields) {
  const failures = [];
  for (const [id, entry] of Object.entries(fields)) {
    if (id.startsWith("$")) continue;
    const terminal = entry?.terminal;
    if (terminal === null) continue;
    const at = `${id}.terminal`;
    if (!terminal || typeof terminal !== "object") {
      failures.push(`${at} 只能是 null 或对象`);
      continue;
    }
    for (const key of STRING_FIELDS) {
      if (!isText(terminal[key])) failures.push(`${at}.${key} 必须是非空字符串`);
    }
    if (isText(terminal.zipName) && !terminal.zipName.includes(VERSION_SLOT)) {
      failures.push(`${at}.zipName 要带 ${VERSION_SLOT}`);
    }
    for (const key of ["exe", "npmBins"]) {
      const list = terminal[key];
      if (!Array.isArray(list) || list.length === 0 || !list.every(isText)) {
        failures.push(`${at}.${key} 必须是非空字符串数组`);
      } else if (new Set(list).size !== list.length) failures.push(`${at}.${key} 有重复`);
    }
    if (!Array.isArray(terminal.sameName)) {
      failures.push(`${at}.sameName 必须是数组（没有同名就写 []）`);
      continue;
    }
    terminal.sameName.forEach((item, i) => {
      const where = `${at}.sameName[${i}]`;
      if (!isText(item?.name)) failures.push(`${where}.name 必须是非空字符串`);
      if (![WITH_CLI, WITH_ALIAS].includes(item?.with)) {
        failures.push(`${where}.with 只能是 ${WITH_CLI} / ${WITH_ALIAS}`);
      }
      if (!isText(item?.reason) || item.reason.length < MIN_REASON) {
        failures.push(`${where}.reason 至少 ${MIN_REASON} 个字`);
      }
      if (item?.until !== null && !VERSION_RE.test(item?.until ?? "")) {
        failures.push(`${where}.until 只能是 null 或 X.Y.Z`);
      }
    });
  }
  return failures;
}

/** tui/src/flavor.rs 里某个形态的命令名（Windows 取值）；找不到这个形态的 `mod values` 返回 null。 */
export function parseTuiNames(source, cfg) {
  const text = source.replace(/\r\n/g, "\n");
  const start = text.indexOf(`${cfg}\nmod values {`);
  if (start < 0) return null;
  const end = text.indexOf("\n}", start);
  const block = text.slice(start, end < 0 ? undefined : end);
  const terminal =
    /pub const TERMINAL_CLI_NAME: &str = (?:if cfg!\(target_os = "linux"\) \{\s*"[^"]*"\s*\} else \{\s*"([^"]*)"\s*\}|"([^"]*)");/.exec(
      block,
    );
  const npm = /pub const NPM_CLI_NAME: Option<&str> = (?:Some\("([^"]*)"\)|None);/.exec(block);
  const aliases = /pub const CLI_LEGACY_ALIASES: &\[&str\] = &\[([^\]]*)\];/.exec(block);
  return {
    cli: /pub const CLI_NAME: &str = "([^"]*)";/.exec(block)?.[1] ?? null,
    aliases: aliases ? [...aliases[1].matchAll(/"([^"]*)"/g)].map((m) => m[1]) : [],
    terminalCli: terminal ? (terminal[1] ?? terminal[2]) : null,
    npmCli: npm ? (npm[1] ?? null) : null,
  };
}

/** 一个形态的镜像：数据和代码逐项对上。`npmManifest` 是 name 等于 npmPackage 的那份 package.json。 */
export function mirrorFailures(id, terminal, { tuiNames, npmManifest }) {
  const code = CODE_FLAVORS[id];
  if (!code)
    return [`${id} 有终端字段，但门禁不认识这个形态：先在 CODE_FLAVORS 里补它和代码形态的对应`];
  const dist = FLAVORS[code.dist];
  const failures = [];
  const expect = (field, actual, wanted) => {
    if (json(actual) !== json(wanted)) {
      failures.push(`${id}.terminal.${field} 是 ${json(actual)}，代码里是 ${json(wanted)}`);
    }
  };
  expect("zipName", terminal.zipName, flavorDistName(dist, VERSION_SLOT, WIN_PLATFORM, WIN_ARCH));
  expect(
    "exe",
    terminal.exe,
    [BIN_NAME, HOST_BIN_NAME].map((stem) => `${stem}${WIN_EXE}`),
  );
  expect("autostartValue", terminal.autostartValue, autostartValue(dist));
  if (!npmManifest) {
    failures.push(`${id}：${NPM_DIR}/ 下没有 name 为 ${terminal.npmPackage} 的包`);
  } else {
    const launcher = npmManifest[LAUNCHER_FIELD] ?? {};
    expect("npmBins", [...terminal.npmBins].sort(), Object.keys(npmManifest.bin ?? {}).sort());
    expect("npmCacheDir", terminal.npmCacheDir, `${launcher.cacheDir?.win32}\\${RUNTIME_DIR}`);
    if (launcher.archiveStem !== dist.zipStem) {
      failures.push(
        `${terminal.npmPackage} 的 archiveStem ${json(launcher.archiveStem)} 和 zip 名前缀 ${dist.zipStem} 不同`,
      );
    }
    if (!terminal.npmBins.includes(launcher.command)) {
      failures.push(
        `${terminal.npmPackage} 的 ${LAUNCHER_FIELD}.command ${json(launcher.command)} 不在 npmBins 里`,
      );
    }
    const shared = terminal.sameName.some((item) => item.with === WITH_CLI);
    if ((launcher.guiSameCommand ?? false) !== shared) {
      failures.push(
        `${terminal.npmPackage} 的 ${LAUNCHER_FIELD}.guiSameCommand 应为 ${shared}（sameName 里${shared ? "有" : "没有"} with=${WITH_CLI} 的登记）`,
      );
    }
  }
  if (!tuiNames) {
    failures.push(`${TUI_FLAVOR_FILE} 找不到 ${code.cfg} 下的 mod values`);
  } else {
    const told = tuiNames.npmCli ?? tuiNames.terminalCli;
    if (!terminal.npmBins.includes(told)) {
      failures.push(
        `${TUI_FLAVOR_FILE} 里 ${id} 让 npm 用户敲的命令 ${json(told)} 不在 npmBins 里`,
      );
    }
  }
  return failures;
}

/** 撞名：跨形态一律不许同名；同一形态 npm 命令和图形包命令同名要登记，到期失败，登记了却不同名也失败。 */
export function nameFailures(fields, tuiByFlavor, appVersion) {
  const failures = [];
  const owners = new Map();
  for (const [id, entry] of Object.entries(fields)) {
    const terminal = entry?.terminal;
    if (id.startsWith("$") || !terminal) continue;
    const tui = tuiByFlavor[id] ?? { cli: null, aliases: [] };
    const guiNames = new Map([
      [tui.cli, WITH_CLI],
      ...tui.aliases.map((alias) => [alias, WITH_ALIAS]),
    ]);
    guiNames.delete(null);
    const names = new Set([
      terminal.zipName,
      terminal.npmPackage,
      ...terminal.npmBins,
      terminal.autostartValue,
      ...guiNames.keys(),
    ]);
    for (const name of names) owners.set(name, [...(owners.get(name) ?? []), id]);
    const overlaps = terminal.npmBins.filter((bin) => guiNames.has(bin));
    for (const name of overlaps) {
      const want = guiNames.get(name);
      const item = terminal.sameName.find((x) => x.name === name && x.with === want);
      if (!item) {
        failures.push(
          `${id}：npm 命令 ${name} 和图形包的${want === WITH_CLI ? "命令" : "别名"}同名，没在 sameName 里登记（with=${want}）`,
        );
      } else if (item.until && compareVersions(appVersion, item.until) > 0) {
        failures.push(
          `${id}：${name} 同名只放行到 ${item.until}，现在是 ${appVersion}：按登记的理由删别名或改名`,
        );
      }
    }
    for (const item of terminal.sameName) {
      if (!overlaps.includes(item.name) || guiNames.get(item.name) !== item.with) {
        failures.push(
          `${id}.terminal.sameName 登记了 ${item.name}（with=${item.with}），现在已不是这样同名，删掉这条`,
        );
      }
    }
  }
  for (const [name, ids] of owners) {
    if (ids.length > 1) failures.push(`${name} 同时出现在 ${ids.join("、")}：跨形态不许同名`);
  }
  return failures;
}

/** 同源：with=cli 的形态，两个入口的帮助都调 command_set::print_help，图形包按这个形态的 feature 打开转交。 */
export function sharedSourceFailures(fields, sources) {
  const failures = [];
  for (const [id, entry] of Object.entries(fields)) {
    if (!entry?.terminal?.sameName?.some((item) => item.with === WITH_CLI)) continue;
    const feature = CODE_FLAVORS[id]?.feature;
    if (!feature) {
      failures.push(
        `${id}：with=${WITH_CLI} 要图形包按 cargo feature 打开 SHARED_COMMAND，这个形态没有 feature`,
      );
      continue;
    }
    const where = (key) => ENTRY_SOURCES[key];
    if (!sources.commandSet.includes("pub fn print_help(")) {
      failures.push(`${where("commandSet")} 没有 print_help：两个入口的命令表应出自这里`);
    }
    if (!sources.client.includes("tui::print_help()")) {
      failures.push(`${where("client")} 的 --help 没走 tui::print_help()`);
    }
    for (const key of ["terminal", "gui"]) {
      if (!sources[key].includes(PRINT_HELP_CALL))
        failures.push(`${where(key)} 的帮助没走 ${PRINT_HELP_CALL}…)`);
      if (sources[key].includes(OWN_USAGE_KEY))
        failures.push(`${where(key)} 自己拼了 ${OWN_USAGE_KEY}：另起了一张帮助表`);
    }
    const shared = SHARED_COMMAND_RE.exec(sources.gui)?.[1] ?? "";
    if (!shared.includes(`feature = "${feature}"`) || !sources.gui.includes("if SHARED_COMMAND")) {
      failures.push(
        `${where("gui")} 的 SHARED_COMMAND 没按 feature = "${feature}" 打开，或 main 里没按它分流`,
      );
    }
  }
  return failures;
}
