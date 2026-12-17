import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  BUILD_INFO_FILE,
  KEY_BINARY_VERSION,
  KEY_SOURCE_URL,
  KEY_VERSION,
  KEY_ZIP_SHA,
  MANIFEST_FILE,
  OWN_FILES,
  PORTABLE_MARKER,
  REQUIRED_UPSTREAM_FILES,
  RESOURCE_SOURCE,
  RESOURCE_TARGET,
  TAURI_CONFIG,
  UNINSTALL_DIR_DEFINE,
  UNINSTALL_NSH,
  VERSIONED_EXE,
  WT_RESOURCE_DIR,
  buildInfoIssues,
  exeHasVersion,
  hasResourceMapping,
  parseBuildInfo,
  parseManifest,
  runReleaseWtCheck,
  uninstallDirMatches,
} from "./check-release-wt.mjs";

const VERSION = "9.9.1000.0";
const BINARY_VERSION = "9.9.250101001";
const ZIP_SHA = "a".repeat(64);
const SOURCE_URL = `https://github.com/microsoft/terminal/releases/download/v${VERSION}/Microsoft.WindowsTerminal_${VERSION}_x64.zip`;
const SETTINGS_LEFTOVER = "settings/settings.json";

const sha256 = (body) => crypto.createHash("sha256").update(body).digest("hex");

function upstreamFiles(binaryVersion = BINARY_VERSION) {
  const files = {};
  for (const name of REQUIRED_UPSTREAM_FILES) files[name] = Buffer.from(`fake ${name}`);
  files[VERSIONED_EXE] = Buffer.concat([
    Buffer.from("MZ fake header "),
    Buffer.from(binaryVersion, "utf16le"),
  ]);
  return files;
}

function manifestFor(files) {
  return Object.entries(files)
    .map(([rel, body]) => `${sha256(body)}  ${rel}`)
    .join("\n")
    .concat("\n");
}

function buildInfo({ version = VERSION, url = SOURCE_URL, binary = BINARY_VERSION } = {}) {
  return [
    "# Windows Terminal portable",
    `${KEY_VERSION}=${version}`,
    `${KEY_BINARY_VERSION}=${binary}`,
    `${KEY_SOURCE_URL}=${url}`,
    `${KEY_ZIP_SHA}=${ZIP_SHA}`,
    "",
  ].join("\n");
}

function nshText(dir = "wt") {
  return `!define /ifndef ${UNINSTALL_DIR_DEFINE} "${dir}"\n`;
}

/**
 * 在临时目录造一份最小仓库：随包 WT 目录、tauri.conf.json 和卸载钩子 nsh。
 * `mutate(dir)` 在写完合规内容后再改动 WT 目录，用来造各种不合规场景。
 */
function withRepo(
  {
    files = upstreamFiles(),
    manifest,
    info = buildInfo(),
    mapping = false,
    terminalOnly,
    nsh = nshText(),
    mutate,
  } = {},
  fn,
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wt-check-"));
  try {
    const dir = path.join(root, WT_RESOURCE_DIR);
    fs.mkdirSync(dir, { recursive: true });
    for (const [rel, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), body);
    }
    for (const name of OWN_FILES) fs.writeFileSync(path.join(dir, name), "");
    fs.writeFileSync(path.join(dir, MANIFEST_FILE), manifest ?? manifestFor(files));
    fs.writeFileSync(path.join(dir, BUILD_INFO_FILE), info);
    const resources = mapping ? { [RESOURCE_SOURCE]: RESOURCE_TARGET } : {};
    fs.writeFileSync(path.join(root, TAURI_CONFIG), JSON.stringify({ bundle: { resources } }));
    const nshPath = path.join(root, UNINSTALL_NSH);
    fs.mkdirSync(path.dirname(nshPath), { recursive: true });
    fs.writeFileSync(nshPath, nsh);
    mutate?.(dir);
    return fn(runReleaseWtCheck({ desktopRoot: root, ...(terminalOnly ? { terminalOnly } : {}) }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function assertBlocked(result, fragment) {
  assert.equal(result.exitCode, 1, result.lines.join("\n"));
  assert.ok(
    result.lines.some((l) => l.includes(fragment)),
    `期望提到「${fragment}」：\n${result.lines.join("\n")}`,
  );
}

test("合规的随包 WT 通过", () => {
  withRepo({}, (result) => assert.equal(result.exitCode, 0, result.lines.join("\n")));
});

test("缺便携标记 .portable 时拦下", () => {
  withRepo({ mutate: (dir) => fs.rmSync(path.join(dir, PORTABLE_MARKER)) }, (result) =>
    assertBlocked(result, PORTABLE_MARKER),
  );
});

test("文件被改过、SHA 与清单不一致时拦下", () => {
  withRepo({ mutate: (dir) => fs.writeFileSync(path.join(dir, "wt.exe"), "resigned") }, (result) =>
    assertBlocked(result, "SHA-256 不一致"),
  );
});

test("清单列了但磁盘上缺的文件拦下", () => {
  withRepo({ mutate: (dir) => fs.rmSync(path.join(dir, "OpenConsole.exe")) }, (result) =>
    assertBlocked(result, "OpenConsole.exe"),
  );
});

test("在仓库里运行过 WT 留下的 settings\\ 会被拦下", () => {
  withRepo(
    {
      mutate: (dir) => {
        fs.mkdirSync(path.join(dir, path.dirname(SETTINGS_LEFTOVER)), { recursive: true });
        fs.writeFileSync(path.join(dir, SETTINGS_LEFTOVER), "{}");
      },
    },
    (result) => assertBlocked(result, SETTINGS_LEFTOVER),
  );
});

test("source_url 不是 wt_version 那个 release 时拦下", () => {
  const url = SOURCE_URL.replaceAll(VERSION, "9.9.999.0");
  withRepo({ info: buildInfo({ url }) }, (result) => assertBlocked(result, KEY_SOURCE_URL));
});

test("WindowsTerminal.exe 的版本资源与 wt_binary_version 不符时拦下", () => {
  withRepo({ files: upstreamFiles("9.9.240101001") }, (result) =>
    assertBlocked(result, KEY_BINARY_VERSION),
  );
});

test("Q-296：图形版 tauri.conf 还带 wt 映射、纯终端包漏了 wt、卸载目录名不一致时拦下", () => {
  withRepo({ mapping: true }, (result) => assertBlocked(result, TAURI_CONFIG));
  withRepo({ terminalOnly: {} }, (result) => assertBlocked(result, "TERMINAL_ONLY_RESOURCES"));
  withRepo({ nsh: nshText("terminal") }, (result) => assertBlocked(result, UNINSTALL_DIR_DEFINE));
  withRepo({ nsh: "" }, (result) => assertBlocked(result, UNINSTALL_DIR_DEFINE));
});

test("清单没列必需的官方文件时拦下", () => {
  const files = upstreamFiles();
  const listed = { ...files };
  delete listed["NOTICE.html"];
  withRepo({ files, manifest: manifestFor(listed) }, (result) => {
    assertBlocked(result, `${MANIFEST_FILE} 没列 NOTICE.html`);
    assertBlocked(result, `${WT_RESOURCE_DIR}/NOTICE.html 不在`);
  });
});

test("清单的重复行、坏行、越出目录的路径和自带文件都算问题", () => {
  const sha = "b".repeat(64);
  const cases = [
    [`${sha}  wt.exe\n${sha}  wt.exe\n`, "重复"],
    ["not a manifest line\n", "格式不对"],
    [`${sha}  ../escape.exe\n`, "路径不规范"],
    [`${sha}  a/./b.dll\n`, "路径不规范"],
    [`${sha}  ${PORTABLE_MARKER}\n`, PORTABLE_MARKER],
  ];
  for (const [text, fragment] of cases) {
    const { issues } = parseManifest(text);
    assert.ok(
      issues.some((s) => s.includes(fragment)),
      `${JSON.stringify(text)} → ${issues.join(" | ")}`,
    );
  }
  const { entries, issues } = parseManifest(`${sha}  wt.exe\r\n\r\n${sha}  sub/x.dll\r\n`);
  assert.deepEqual(issues, []);
  assert.deepEqual([...entries.keys()], ["wt.exe", "sub/x.dll"]);
});

test("清单格式有问题时整体判失败", () => {
  const files = upstreamFiles();
  withRepo({ files, manifest: `${manifestFor(files)}garbage\n` }, (result) =>
    assertBlocked(result, "格式不对"),
  );
});

test("parseBuildInfo 跳过 # 注释，buildInfoIssues 查缺项", () => {
  const info = parseBuildInfo(`# ${KEY_VERSION}=commented\n${buildInfo()}`);
  assert.equal(info.get(KEY_VERSION), VERSION);
  assert.equal(info.get(KEY_ZIP_SHA), ZIP_SHA);
  assert.deepEqual(buildInfoIssues(info), []);
  assert.ok(buildInfoIssues(new Map()).length >= 3);
  const badSha = parseBuildInfo(buildInfo().replace(ZIP_SHA, "xyz"));
  assert.ok(buildInfoIssues(badSha).some((s) => s.includes(KEY_ZIP_SHA)));
});

test("辅助判断：版本串按 UTF-16LE 匹配，映射必须是对象形式", () => {
  const exe = Buffer.from(BINARY_VERSION, "utf16le");
  assert.equal(exeHasVersion(exe, BINARY_VERSION), true);
  assert.equal(exeHasVersion(Buffer.from(BINARY_VERSION), BINARY_VERSION), false);
  assert.equal(exeHasVersion(exe, ""), false);
  assert.equal(hasResourceMapping({ bundle: { resources: [RESOURCE_SOURCE] } }), false);
  assert.equal(hasResourceMapping({ bundle: { resources: { [RESOURCE_SOURCE]: "x/" } } }), false);
  assert.equal(uninstallDirMatches(nshText()), true);
  assert.equal(uninstallDirMatches(nshText("wt/")), false);
});

test("仓库里实际随包的 WT 通过检查", () => {
  const result = runReleaseWtCheck();
  assert.equal(result.exitCode, 0, result.lines.join("\n"));
});
