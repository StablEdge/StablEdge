import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  APP_WEBVIEW_ALLOWLIST,
  PLUGIN_WINDOW_WEBVIEW_ALLOWLIST,
  RULE_PLUGIN_WINDOW_CORE,
  RULE_WEBVIEWS_FILE_MISMATCH,
  RULE_WEBVIEWS_MISSING,
  RULE_WEBVIEWS_UNTRUSTED,
  RULE_WINDOWS_WILDCARD,
  evaluateCapabilityFile,
  evaluateCapabilityScope,
  globToRegExp,
  sameWebviews,
} from "./capability-scope.mjs";

const DESKTOP_ROOT = path.resolve(import.meta.dirname, "..");
const readJson = (...segs) =>
  JSON.parse(fs.readFileSync(path.join(DESKTOP_ROOT, ...segs), "utf-8"));
const rules = (cap) => evaluateCapabilityScope(cap).map((p) => p.rule);

test("只有 webviews 白名单时通过", () => {
  assert.deepEqual(rules({ webviews: [...APP_WEBVIEW_ALLOWLIST] }), []);
});

test('windows: ["*"] 被拒（即使同时带 webviews）', () => {
  assert.deepEqual(rules({ windows: ["*"] }), [RULE_WEBVIEWS_MISSING, RULE_WINDOWS_WILDCARD]);
  assert.deepEqual(rules({ webviews: ["main"], windows: ["*"] }), [RULE_WINDOWS_WILDCARD]);
});

test('windows: ["main"] / ["workspace-*"] / 其他 glob 被拒', () => {
  for (const w of ["main", "workspace-*", "plugin-window-*", "work?pace-1"]) {
    assert.deepEqual(rules({ webviews: ["main"], windows: [w] }), [RULE_WINDOWS_WILDCARD], w);
  }
});

test("windows 写成非数组或非字符串条目同样被拒", () => {
  assert.deepEqual(rules({ webviews: ["main"], windows: "*" }), [RULE_WINDOWS_WILDCARD]);
  assert.deepEqual(rules({ webviews: ["main"], windows: [1] }), [RULE_WINDOWS_WILDCARD]);
});

test("webviews 与 windows 都没有时被拒", () => {
  assert.deepEqual(rules({}), [RULE_WEBVIEWS_MISSING]);
  assert.deepEqual(rules(null), [RULE_WEBVIEWS_MISSING]);
});

test("webviews 为空数组或含非字符串时被拒", () => {
  assert.deepEqual(rules({ webviews: [] }), [RULE_WEBVIEWS_MISSING]);
  assert.deepEqual(rules({ webviews: ["main", 3] }), [RULE_WEBVIEWS_MISSING]);
  assert.deepEqual(rules({ webviews: [""] }), [RULE_WEBVIEWS_MISSING]);
});

test("webviews 覆盖浏览器标签 / 隐藏 WebView / 插件网页子 WebView 时被拒", () => {
  for (const w of ["*", "browser-*", "browser-tab-*", "plugin-*", "plugin-web-*", "b*"]) {
    assert.deepEqual(rules({ webviews: [w] }), [RULE_WEBVIEWS_UNTRUSTED], w);
  }
});

test("glob 转换：* / ? / 字符类与字面量转义", () => {
  assert.ok(globToRegExp("workspace-*").test("workspace-1-2"));
  assert.ok(!globToRegExp("workspace-*").test("main"));
  assert.ok(globToRegExp("m?in").test("main"));
  assert.ok(globToRegExp("[ab]x").test("bx"));
  assert.ok(!globToRegExp("a.b").test("axb"));
});

test("sameWebviews 顺序无关、缺字段视为空", () => {
  assert.ok(sameWebviews(["a", "b"], ["b", "a"]));
  assert.ok(!sameWebviews(["a"], undefined));
  assert.ok(sameWebviews(undefined, []));
});

test("仓库 default.json 与两份模板都只用同一份 webviews 白名单", () => {
  const defaults = readJson("src-tauri", "capabilities", "default.json");
  const dev = readJson("scripts", "dev-capability.json.example");
  const e2e = readJson("scripts", "tauri.e2e.conf.json.example").app.security.capabilities.find(
    (c) => typeof c === "object",
  );
  for (const [name, cap] of [
    ["default.json", defaults],
    ["dev-capability.json.example", dev],
    ["tauri.e2e.conf.json.example", e2e],
  ]) {
    assert.deepEqual(cap.webviews, [...APP_WEBVIEW_ALLOWLIST], name);
    assert.equal(Object.hasOwn(cap, "windows"), false, name);
    assert.deepEqual(evaluateCapabilityScope(cap), [], name);
  }
});

const fileRules = (name, cap) => evaluateCapabilityFile(name, cap).map((p) => p.rule);
const PLUGIN_CAP = (permissions) => ({
  webviews: [...PLUGIN_WINDOW_WEBVIEW_ALLOWLIST],
  permissions,
});

test("按文件判定保留全部作用域规则（只加严）", () => {
  for (const name of ["default.json", "plugin-window.json", "dev.json"]) {
    assert.ok(fileRules(name, { windows: ["*"] }).includes(RULE_WEBVIEWS_MISSING), name);
    assert.ok(fileRules(name, { windows: ["*"] }).includes(RULE_WINDOWS_WILDCARD), name);
    assert.ok(fileRules(name, { webviews: ["browser-*"] }).includes(RULE_WEBVIEWS_UNTRUSTED), name);
  }
});

test("default.json 的 webviews 按文件锁定，重新覆盖 plugin-window-* 即拒", () => {
  assert.deepEqual(fileRules("default.json", { webviews: ["workspace-*", "main"] }), []);
  assert.deepEqual(
    fileRules("default.json", { webviews: ["main", "workspace-*", "plugin-window-*"] }),
    [RULE_WEBVIEWS_FILE_MISMATCH],
  );
  assert.deepEqual(fileRules("default.json", { webviews: ["main"] }), [
    RULE_WEBVIEWS_FILE_MISMATCH,
  ]);
});

test("plugin-window.json 的 webviews 只能是 plugin-window-*", () => {
  assert.deepEqual(fileRules("plugin-window.json", PLUGIN_CAP(["dialog:allow-open"])), []);
  assert.deepEqual(
    fileRules("plugin-window.json", {
      webviews: ["main", "plugin-window-*"],
      permissions: ["dialog:allow-open"],
    }),
    [RULE_WEBVIEWS_FILE_MISMATCH],
  );
});

test("plugin-window.json 不得含 core:default / core:event / core:window / core:webview", () => {
  for (const id of [
    "core:default",
    "core:event:default",
    "core:event:allow-listen",
    "core:window:allow-close",
    "core:window:default",
    "core:webview:allow-create-webview",
  ]) {
    assert.deepEqual(
      fileRules("plugin-window.json", PLUGIN_CAP([id])),
      [RULE_PLUGIN_WINDOW_CORE],
      id,
    );
    assert.deepEqual(
      fileRules("plugin-window.json", PLUGIN_CAP([{ identifier: id }])),
      [RULE_PLUGIN_WINDOW_CORE],
      `${id}（对象形态）`,
    );
  }
  assert.deepEqual(
    fileRules("plugin-window.json", PLUGIN_CAP(["core:app:default", "core:path:default"])),
    [],
    "只限制 default / event / window / webview，其他 core 域不在本规则内",
  );
});

test("其他文件只要 webviews 覆盖插件窗口壳页，同样不得含这几类 core 权限", () => {
  assert.deepEqual(
    fileRules("dev.json", {
      webviews: ["plugin-window-*"],
      permissions: ["core:event:allow-emit"],
    }),
    [RULE_PLUGIN_WINDOW_CORE],
  );
  assert.deepEqual(
    fileRules("dev.json", { webviews: ["plugin-window-1-1"], permissions: ["core:default"] }),
    [RULE_PLUGIN_WINDOW_CORE],
  );
  assert.deepEqual(
    fileRules("dev.json", { webviews: [...APP_WEBVIEW_ALLOWLIST], permissions: ["core:default"] }),
    [],
    "工作区窗口继续允许 core:default",
  );
});

test("仓库里每份 capability 按文件判定都通过，plugin-window.json 只点名壳页", () => {
  const dir = path.join(DESKTOP_ROOT, "src-tauri", "capabilities");
  for (const name of fs.readdirSync(dir).filter((n) => n.endsWith(".json"))) {
    if (name === "dev.json") continue;
    assert.deepEqual(
      evaluateCapabilityFile(name, readJson("src-tauri", "capabilities", name)),
      [],
      name,
    );
  }
  const plugin = readJson("src-tauri", "capabilities", "plugin-window.json");
  assert.deepEqual(plugin.webviews, [...PLUGIN_WINDOW_WEBVIEW_ALLOWLIST]);
  const dev = readJson("scripts", "dev-capability.json.example");
  assert.deepEqual(evaluateCapabilityFile("dev-capability.json.example", dev), []);
});
