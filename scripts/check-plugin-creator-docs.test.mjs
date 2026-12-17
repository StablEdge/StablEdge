import assert from "node:assert/strict";
import test from "node:test";

import { checkRepo } from "./check-plugin-creator-docs.mjs";
import { RULE, SKILL_MAX_LINES, SKILL_MIN_LINES } from "./plugin-creator-docs-constants.mjs";
import {
  checkErrorCodesForward,
  checkErrorCodesReverse,
  checkPermissions,
  checkSdkForward,
  checkSdkReverse,
  checkSkillLines,
  checkWorkerHostMethods,
  countLines,
  negated,
} from "./plugin-creator-docs-rules.mjs";
import { sdkMembers, stripRustTests, rustErrorCodes } from "./plugin-creator-docs-sources.mjs";

const SDK_TS = `
/** 根接口 */
export interface StablEdgePluginApi {
  storage: PluginStorage;
  ui: { setTitle(title: string): Promise<void>; capture: { register(fn: () => void): void } };
  window?: PluginWindowApi;
  readonly version: string;
  pick<T extends object>(items: T[]): Promise<T>;
}
interface PluginStorage {
  get<T>(key: string): Promise<T>;
  // getBlob(): never;
  /* list(): never; */
  blob: { put(blob: Blob): Promise<void> };
}
interface PluginWindowApi {
  open(options: { width: number; height: number }): Promise<void>;
}
`;

const PERMISSIONS = ["storage.kv", "window.open", "network.fetch"];

function fakeSources(overrides = {}) {
  return {
    bridgeErrors: ["PLUGIN_A_FAILED"],
    bridgeMethods: ["net.fetch"],
    bridgeEvents: ["host.files_dropped"],
    workerErrors: ["WORKER_X"],
    workerMethods: ["host.fs.read"],
    workerToHost: ["host.fs.read"],
    workerHostUnion: ["host.fs.read"],
    registeredCodes: ["PLUGIN_A_FAILED", "PLUGIN_WINDOW_CLOSED"],
    implementationCodes: ["PLUGIN_IMPL_ONLY"],
    sdk: sdkMembers(SDK_TS),
    workerContextMembers: ["signal"],
    browserGlobalMembers: ["stabledgePlugin"],
    permissions: PERMISSIONS,
    rustPermissions: PERMISSIONS,
    ...overrides,
  };
}

const ids = (hits) => hits.map((item) => `${item.rule}:${item.id}`);
const at = (hits) => hits.map((item) => `${item.rule}:${item.id}@${item.where}`);
const lines = (...rows) => rows.join("\n");

test("sdkMembers expands inline objects, interface refs, optional and generic members", () => {
  assert.deepEqual(Object.fromEntries(sdkMembers(SDK_TS)), {
    storage: "object",
    "storage.get": "method",
    "storage.blob": "object",
    "storage.blob.put": "method",
    ui: "object",
    "ui.setTitle": "method",
    "ui.capture": "object",
    "ui.capture.register": "method",
    window: "object",
    "window.open": "method",
    version: "property",
    pick: "method",
  });
  assert.deepEqual(sdkMembers(SDK_TS, "Missing").size, 0);
});

test("rust test modules are stripped before collecting implementation literals", () => {
  const rust = 'const A: &str = "PLUGIN_REAL";\n#[cfg(test)]\nmod tests { "PLUGIN_FAKE"; }';
  assert.deepEqual(rustErrorCodes(stripRustTests(rust)), ["PLUGIN_REAL"]);
});

test("R1 worker host methods must appear in the worker chapters", () => {
  const ok = { "worker-security.md": "调用 `host.fs.read`。" };
  assert.deepEqual(checkWorkerHostMethods(ok, fakeSources()), []);
  const prefixOnly = {
    "worker-security.md": "调用 `host.fs.reader`。",
    "SKILL.md": "host.fs.read",
  };
  assert.deepEqual(ids(checkWorkerHostMethods(prefixOnly, fakeSources())), [
    `${RULE.WORKER_METHOD_MISSING}:host.fs.read`,
  ]);
});

test("R1 registry and SDK union must agree", () => {
  const sources = fakeSources({ workerHostUnion: ["host.fs.read", "host.fs.stat"] });
  const manual = { "sdk-reference.md": "`host.fs.read` `host.fs.stat`" };
  assert.deepEqual(ids(checkWorkerHostMethods(manual, sources)), [
    `${RULE.WORKER_METHOD_SOURCES}:host.fs.stat`,
  ]);
});

test("R2 every registry code must be documented unless exempt", () => {
  const manual = { "a.md": "PLUGIN_A_FAILED 与 WORKER_X" };
  assert.deepEqual(checkErrorCodesForward(manual, fakeSources(), []), []);
  const longer = { "a.md": "PLUGIN_A_FAILED_TWICE" };
  assert.deepEqual(ids(checkErrorCodesForward(longer, fakeSources(), [])), [
    `${RULE.ERROR_CODE_MISSING}:PLUGIN_A_FAILED`,
    `${RULE.ERROR_CODE_MISSING}:WORKER_X`,
  ]);
});

test("R2 exemptions suppress missing codes and go stale when no longer needed", () => {
  const exempt = [{ code: "WORKER_X", reason: "内部码" }];
  assert.deepEqual(
    checkErrorCodesForward({ "a.md": "PLUGIN_A_FAILED" }, fakeSources(), exempt),
    [],
  );
  const both = { "a.md": "PLUGIN_A_FAILED WORKER_X" };
  assert.deepEqual(ids(checkErrorCodesForward(both, fakeSources(), exempt)), [
    `${RULE.ERROR_EXEMPTION_STALE}:WORKER_X`,
  ]);
  const gone = [{ code: "PLUGIN_GONE", reason: "已删" }];
  assert.deepEqual(ids(checkErrorCodesForward(both, fakeSources(), gone)), [
    `${RULE.ERROR_EXEMPTION_STALE}:PLUGIN_GONE`,
  ]);
});

test("R3 unknown codes and unmatched prefixes are reported", () => {
  const manual = {
    "a.md": lines("PLUGIN_A_FAILED 与 `PLUGIN_WINDOW_*`", "PLUGIN_NOPE", "`PLUGIN_GHOST_*`"),
  };
  const { violations, unregistered } = checkErrorCodesReverse(manual, fakeSources());
  assert.deepEqual(at(violations), [
    `${RULE.ERROR_CODE_UNKNOWN}:PLUGIN_NOPE@a.md:2`,
    `${RULE.ERROR_CODE_UNKNOWN}:PLUGIN_GHOST_*@a.md:3`,
  ]);
  assert.equal(unregistered.size, 0);
});

test("R3 implementation-only codes are a warning, not a violation", () => {
  const manual = { "a.md": "PLUGIN_IMPL_ONLY", "b.md": "又见 PLUGIN_IMPL_ONLY" };
  const { violations, unregistered } = checkErrorCodesReverse(manual, fakeSources());
  assert.deepEqual(violations, []);
  assert.deepEqual([...unregistered], [["PLUGIN_IMPL_ONLY", "a.md:1"]]);
});

test("R4 prefixed SDK paths must exist", () => {
  const manual = {
    "a.md": lines(
      "调 `stabledgePlugin.window?.open({})` 与 stabledgePlugin.storage.blob.put(b)。",
      "错误写法 stabledgePlugin.storage.fetchAll()。",
    ),
  };
  assert.deepEqual(at(checkSdkReverse(manual, fakeSources(), [])), [
    `${RULE.SDK_PATH_UNKNOWN}:stabledgePlugin.storage.fetchAll@a.md:2`,
  ]);
});

test("R4 unprefixed calls, camelCase and nested-object paths must exist", () => {
  const manual = {
    "a.md": lines(
      "`ui.close()`",
      "`storage.getAll`",
      "`ui.capture.snap`",
      '`storage.kv` 与 `ui.setTitle("x")` 与 `net.fetch()`',
    ),
  };
  assert.deepEqual(at(checkSdkReverse(manual, fakeSources(), [])), [
    `${RULE.SDK_PATH_UNKNOWN}:ui.close@a.md:1`,
    `${RULE.SDK_PATH_UNKNOWN}:storage.getAll@a.md:2`,
    `${RULE.SDK_PATH_UNKNOWN}:ui.capture.snap@a.md:3`,
  ]);
});

test("R4 counterexamples need a nearby negation in the same paragraph", () => {
  const list = [{ path: "storage.blob.get", reason: "反例" }];
  const sameLine = { "a.md": "不存在 `storage.blob.get`。" };
  assert.deepEqual(checkSdkReverse(sameLine, fakeSources(), list), []);
  const previousLine = { "a.md": lines("- 读取用 `ref.src`；不存在", "  `storage.blob.get`。") };
  assert.deepEqual(checkSdkReverse(previousLine, fakeSources(), list), []);
  const positive = { "a.md": "用 `storage.blob.get` 读取。" };
  assert.deepEqual(ids(checkSdkReverse(positive, fakeSources(), list)), [
    `${RULE.SDK_PATH_UNKNOWN}:storage.blob.get`,
  ]);
  const otherItem = { "a.md": lines("- 不要这样做。", "- 用 `storage.blob.get` 读取。") };
  assert.equal(checkSdkReverse(otherItem, fakeSources(), list).length, 1);
  const afterBlank = { "a.md": lines("不存在的方法：", "", "`storage.blob.get`") };
  assert.equal(checkSdkReverse(afterBlank, fakeSources(), list).length, 1);
});

test("R4 negation lookback is bounded", () => {
  assert.equal(negated(["不存在", "a", "b", "`x`"], 3), false);
  assert.equal(negated(["不存在", "a", "`x`"], 2), true);
});

test("R4 counterexample entries go stale once the SDK has the member", () => {
  const list = [{ path: "storage.get", reason: "反例" }];
  assert.deepEqual(ids(checkSdkReverse({}, fakeSources(), list)), [
    `${RULE.SDK_COUNTEREXAMPLE_STALE}:storage.get`,
  ]);
});

const OVERVIEW = lines(
  "## 2. API 总览",
  "",
  "| 命名空间 | 方法 |",
  "|---|---|",
  "| `storage` | `get`、`blob.put` |",
  "| `ui` | `setTitle` |",
  "| `pick()` | 选取 |",
  "",
  "## 3. 其他",
);

test("R5 SDK methods are documented by full path or by the overview row", () => {
  const text = lines(OVERVIEW, "`stabledgePlugin.ui.capture.register(fn)` 与 `window.open()`");
  assert.deepEqual(checkSdkForward({ "sdk-reference.md": text }, fakeSources()), []);
});

test("R5 undocumented SDK methods are reported", () => {
  const missingRow = OVERVIEW.replace("`get`、`blob.put`", "`get`");
  const outside = lines(missingRow, "| `ui` | `capture.register` |", "`window.open()`");
  assert.deepEqual(ids(checkSdkForward({ "sdk-reference.md": outside }, fakeSources())), [
    `${RULE.SDK_METHOD_UNDOCUMENTED}:storage.blob.put`,
    `${RULE.SDK_METHOD_UNDOCUMENTED}:ui.capture.register`,
  ]);
});

test("R6 permission names in JSON and permission tables must exist", () => {
  const manual = {
    "a.md": lines(
      '{ "permission": "storage.kv" }',
      '{ "permission": "storage.everything" }',
      "| 权限 | 说明 |",
      "|---|---|",
      "| `network.fetch` | 联网 |",
      "| `network.raw` | 原始套接字 |",
      "",
      "| 能力 | 说明 |",
      "|---|---|",
      "| `network.raw` | 不是权限表 |",
    ),
  };
  assert.deepEqual(at(checkPermissions(manual, fakeSources())), [
    `${RULE.PERMISSION_UNKNOWN}:storage.everything@a.md:2`,
    `${RULE.PERMISSION_UNKNOWN}:network.raw@a.md:6`,
  ]);
});

test("R6 manifest requested_permissions section checks shaped names and globs", () => {
  const manifest = lines(
    "`window.close` 在别的章节不查",
    "### requested_permissions",
    "可用 `window.*`、`storage.kv`；`foo.bar` 不是权限命名空间。",
    "错误示例：`window.close`。",
    "### next",
    "`window.close`",
  );
  assert.deepEqual(at(checkPermissions({ "manifest.md": manifest }, fakeSources())), [
    `${RULE.PERMISSION_UNKNOWN}:window.close@manifest.md:4`,
  ]);
});

test("R6 schema enum and Rust allow-list must agree", () => {
  const sources = fakeSources({ rustPermissions: ["storage.kv", "window.open", "x.y"] });
  assert.deepEqual(ids(checkPermissions({}, sources)), [
    `${RULE.PERMISSION_SOURCES}:network.fetch`,
    `${RULE.PERMISSION_SOURCES}:x.y`,
  ]);
});

test("R7 line counting matches Python splitlines", () => {
  assert.equal(countLines(""), 0);
  assert.equal(countLines("a\nb\n"), 2);
  assert.equal(countLines("a\r\nb"), 2);
  assert.equal(countLines("a\n\n"), 2);
});

test("R7 SKILL.md must stay within the progressive-loading bounds", () => {
  const skill = (count) => ({ "SKILL.md": "x\n".repeat(count) });
  assert.deepEqual(checkSkillLines(skill(SKILL_MIN_LINES)), []);
  assert.deepEqual(checkSkillLines(skill(SKILL_MAX_LINES)), []);
  assert.deepEqual(ids(checkSkillLines(skill(SKILL_MIN_LINES - 1))), [
    `${RULE.SKILL_LINES}:${SKILL_MIN_LINES - 1} 行`,
  ]);
  assert.deepEqual(ids(checkSkillLines(skill(SKILL_MAX_LINES + 1))), [
    `${RULE.SKILL_LINES}:${SKILL_MAX_LINES + 1} 行`,
  ]);
});

test("the repository manual is consistent with its truth sources", () => {
  assert.deepEqual(checkRepo().violations, []);
});
