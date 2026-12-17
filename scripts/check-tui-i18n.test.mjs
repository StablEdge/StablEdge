// check-tui-i18n 与 tui-i18n-scan 的单测：`node --test scripts/check-tui-i18n.test.mjs`。
import assert from "node:assert/strict";
import test from "node:test";

import { checkSource, embeddedNamespaces, hasKey, isExemptPath } from "./check-tui-i18n.mjs";
import { scanRust, tokenize } from "./tui-i18n-scan.mjs";

const BUNDLES = {
  "zh-CN": { tui: { "a.b": "甲", "n.count_other": "{{count}} 个" }, auth: { "error.x": "错" } },
  "en-US": {
    tui: { "a.b": "A", "n.count_one": "one", "n.count_other": "many" },
    auth: { "error.x": "X" },
  },
};

const rules = (source, embedded = null) =>
  checkSource(source, "x.rs", BUNDLES, embedded).map((p) => `${p.line}:${p.rule}`);

test("hard-coded CJK in string literals is reported with its line", () => {
  assert.deepEqual(rules('fn f() {}\nlet s = "你好";'), ["2:cjk"]);
  assert.deepEqual(rules('let s = "full width\u3002";'), ["1:cjk"]);
  assert.deepEqual(rules('let s = r#"多行\n原始"#;\nlet t = b"x";'), ["1:cjk"]);
});

test("comments, cfg(test) items and log macros are exempt", () => {
  const source = [
    "// 注释里的中文",
    "/* 块注释 /* 嵌套 */ 中文 */",
    "/// 文档注释",
    'tracing::warn!(target: T, "日志 {}", x);',
    'debug!("调试");',
    "#[cfg(test)]",
    "mod tests {",
    '    fn f() { let s = "测试"; }',
    "}",
    "#[cfg(test)]",
    "#[allow(dead_code)]",
    'const C: &str = "测试常量";',
    'let ok = "fine";',
  ].join("\n");
  assert.deepEqual(rules(source), []);
  assert.deepEqual(rules('#![cfg(test)]\nconst C: &str = "整文件";'), []);
  // cfg(not(test)) 不是测试代码，照查。
  assert.deepEqual(rules('#[cfg(not(test))]\nconst C: &str = "正式";'), ["2:cjk"]);
  // 不是宏调用的同名函数照查。
  assert.deepEqual(rules('self.warn("提示");'), ["1:cjk"]);
});

test("char literals and lifetimes do not confuse the tokenizer", () => {
  const source =
    "fn f<'a>(s: &'a str) -> char { if s.is_empty() { '…' } else { '\"' } }\nlet x = \"中\";";
  assert.deepEqual(rules(source), ["2:cjk"]);
  const strings = tokenize("let c = '\\''; let s = \"ok\";").filter((t) => t.type === "str");
  assert.deepEqual(
    strings.map((t) => t.value),
    ["ok"],
  );
});

test("key calls must name existing keys in zh-CN and en-US", () => {
  assert.deepEqual(rules('t("tui:a.b"); tf("auth:error.x", &[]);'), []);
  assert.deepEqual(rules('t("tui:a.missing");'), ["1:missing-key"]);
  assert.deepEqual(rules('t!("tui:a.b", n = 1); render("nope", &[]);'), ["1:bad-key"]);
  assert.deepEqual(rules('desc_text("unknownns:a.b");'), ["1:bad-key"]);
});

test("key-shaped constants are checked, other colon strings are not", () => {
  assert.deepEqual(rules('const K: &str = "tui:a.gone";'), ["1:missing-key"]);
  assert.deepEqual(rules('const S: &str = "agent:lite"; const U: &str = "http:x.y";'), []);
});

test("plural keys accept _one / _other variants", () => {
  assert.equal(hasKey(BUNDLES["en-US"], "tui", "n.count"), true);
  assert.equal(hasKey(BUNDLES["zh-CN"], "tui", "n.count"), true);
  assert.deepEqual(rules('t!("tui:n.count", count = 2);'), []);
});

test("keys from namespaces the client does not embed are reported", () => {
  assert.deepEqual(rules('t("auth:error.x");', ["tui"]), ["1:not-embedded"]);
  assert.deepEqual(rules('t("auth:error.x");', ["tui", "auth"]), []);
  assert.deepEqual(embeddedNamespaces('const NAMESPACES: [&str; 2] = ["tui", "chat"];'), [
    "tui",
    "chat",
  ]);
  assert.equal(embeddedNamespaces("fn main() {}"), null);
});

test("test files and tests/ directories are exempt", () => {
  assert.equal(isExemptPath("tui/src/transcript/tests.rs"), true);
  assert.equal(isExemptPath("src-tauri/src/tui_bridge/mode_tests.rs"), true);
  assert.equal(isExemptPath("tui/tests/flow.rs"), true);
  assert.equal(isExemptPath("tui/src/contests.rs"), false);
  assert.equal(isExemptPath("tui/src/app/mod.rs"), false);
});

test("scanRust reports the first literal argument of key calls", () => {
  const { keyCalls } = scanRust('let a = t!("tui:a.b"); let b = crate::i18n::tf("tui:x.y", &p);');
  assert.deepEqual(
    keyCalls.map((c) => [c.fn, c.value]),
    [
      ["t", "tui:a.b"],
      ["tf", "tui:x.y"],
    ],
  );
});
