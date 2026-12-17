/**
 * 用户主题白名单 codegen 的单测：真实源头能通过校验，常见登记错误会被拦下，
 * 产物首行带 loc 基线认得的生成器头，文档只改标记之间的内容。
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CODEGEN_HEADER_USER_THEME, isCodegenArtifact } from "./loc-codegen-exclude.mjs";
import {
  GENERATED_HEADER,
  loadSpec,
  renderDocTable,
  renderRust,
  renderSkillDoc,
  renderTs,
  spliceDoc,
} from "./user-theme-codegen.mjs";
import { cssDefaults } from "./user-theme-skill-doc.mjs";
import { renderRustStrGroups } from "./user-theme-rust-layout.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf-8");
const SOURCE = read("protocol/theme/user-theme-tokens.json");
const CSS = read("src/index.css");

function specWith(tokens, monotonicGroups = []) {
  return JSON.stringify({ version: 1, tokens, monotonicGroups });
}

test("真实白名单通过校验，名字不重复且都在 index.css 里声明", () => {
  const spec = loadSpec(SOURCE, CSS);
  assert.ok(spec.tokens.length > 100);
  assert.equal(new Set(spec.tokens.map((t) => t.name)).size, spec.tokens.length);
  assert.ok(spec.tokens.every((t) => t.kind !== "length" || t.min !== null));
});

test("锁定项不进白名单", () => {
  const names = new Set(loadSpec(SOURCE, CSS).tokens.map((t) => t.name));
  const lockedNames = [
    "--doc-paper-bg",
    "--preview-paper",
    "--xlsx-ref-1",
    "--mask-opaque",
    "--privacy-mask",
  ];
  for (const locked of lockedNames) {
    assert.equal(names.has(locked), false, locked);
  }
});

test("未声明的变量、错类型、越界登录页分组都会报错", () => {
  const css = ":root { --a: 1px; --b: red; }";
  assert.throws(() => loadSpec(specWith([{ name: "--zz", group: "text", kind: "color" }]), css));
  assert.throws(() => loadSpec(specWith([{ name: "--b", group: "text", kind: "colour" }]), css));
  assert.throws(() =>
    loadSpec(specWith([{ name: "--b", group: "chat", kind: "color", login: true }]), css),
  );
  assert.throws(() => loadSpec(specWith([{ name: "--a", group: "radius", kind: "length" }]), css));
  assert.throws(() =>
    loadSpec(specWith([{ name: "--b", group: "text", kind: "color", min: 0, max: 1 }]), css),
  );
});

test("单调组只能放同类、可比大小的白名单变量", () => {
  const css = ":root { --a: 1px; --c: 2px; --b: red; }";
  const lengths = [
    { name: "--a", group: "radius", kind: "length", min: 0, max: 4 },
    { name: "--c", group: "radius", kind: "length", min: 0, max: 4 },
  ];
  assert.doesNotThrow(() => loadSpec(specWith(lengths, [["--a", "--c"]]), css));
  assert.throws(() => loadSpec(specWith(lengths, [["--a", "--missing"]]), css));
  const mixed = [...lengths, { name: "--b", group: "text", kind: "color" }];
  assert.throws(() => loadSpec(specWith(mixed, [["--a", "--b"]]), css));
});

test("ts / rs 产物首行是 loc 基线认得的生成器头", () => {
  assert.equal(GENERATED_HEADER, CODEGEN_HEADER_USER_THEME);
  const spec = loadSpec(SOURCE, CSS);
  for (const output of [renderTs(spec), renderRust(spec)]) {
    assert.equal(isCodegenArtifact(output), true);
  }
  const rust = renderRust(spec);
  assert.match(rust, /^use super::token_spec::\{TokenKind, UserThemeTokenSpec\};$/m);
  assert.match(rust, /min: Some\(0\.75\),/);
  assert.match(rust, /max: Some\(32\.0\),/);
});

test("单调组的 Rust 写法和 rustfmt 默认输出一致，模板没覆盖的形状直接报错", () => {
  const head = "pub static G: &[&[&str]] =";
  assert.equal(renderRustStrGroups("G", []), `${head} &[];`);
  assert.equal(
    renderRustStrGroups("G", [["--radius-xs", "--radius-sm"], ["--space-1"]]),
    `${head} &[&["--radius-xs", "--radius-sm"], &["--space-1"]];`,
  );
  const long = ["--radius-xs", "--radius-sm", "--radius-default", "--radius-md", "--radius-lg"];
  assert.equal(
    renderRustStrGroups("G", [long]),
    [`${head} &[&[`, ...long.map((n) => `    "${n}",`), "]];"].join("\n"),
  );
  assert.equal(
    renderRustStrGroups("G", [long, ["--space-1", "--space-2"]]),
    [
      `${head} &[`,
      "    &[",
      ...long.map((n) => `        "${n}",`),
      "    ],",
      '    &["--space-1", "--space-2"],',
      "];",
    ].join("\n"),
  );
  const short = ["--a1", "--a2", "--a3", "--a4", "--a5", "--a6", "--a7", "--a8", "--a9"];
  assert.throws(() => renderRustStrGroups("G", [short]));
  assert.throws(() => renderRustStrGroups("G".repeat(60), [["--a"]]));
});

test("Skill 的 tokens.md 带生成器头、列出全部变量，默认值原样取自 index.css", () => {
  const spec = loadSpec(SOURCE, CSS);
  const doc = renderSkillDoc(spec, CSS);
  assert.ok(doc.startsWith(`<!-- ${GENERATED_HEADER}`));
  for (const token of spec.tokens) assert.ok(doc.includes(`| \`${token.name}\` |`), token.name);
  const defaults = cssDefaults(":root { --a: #fff; --b: 1px; }\n.dark { --a: #000; }");
  assert.equal(defaults.light.get("--a"), "#fff");
  assert.equal(defaults.dark.get("--a"), "#000");
  assert.equal(defaults.dark.has("--b"), false);
  assert.equal(renderSkillDoc(spec, CSS), doc);
});

test("文档只替换两个标记之间的内容，缺标记直接报错", () => {
  const spec = loadSpec(SOURCE, CSS);
  const table = renderDocTable(spec);
  const begin = "<!-- user-theme-tokens:begin -->";
  const end = "<!-- user-theme-tokens:end -->";
  const doc = `前言\n${begin}\n旧表\n${end}\n后记\n`;
  const once = spliceDoc(doc, table);
  assert.ok(once.startsWith("前言\n<!-- user-theme-tokens:begin -->\n"));
  assert.ok(once.endsWith("<!-- user-theme-tokens:end -->\n后记\n"));
  assert.equal(once.includes("旧表"), false);
  assert.equal(spliceDoc(once, table), once);
  assert.throws(() => spliceDoc("没有标记", table));
});
