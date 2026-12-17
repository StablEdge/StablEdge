import assert from "node:assert/strict";
import test from "node:test";

import {
  RULE,
  checkRepo,
  findTransparencyViolations,
} from "./check-plugin-window-transparency.mjs";

const rules = (source) =>
  findTransparencyViolations(source).map((hit) => `${hit.line}:${hit.rule}`);

test("unannotated solid background classes are reported", () => {
  assert.deepEqual(rules('const A = "flex bg-surface";'), [`1:${RULE.SOLID_CLASS}`]);
  assert.deepEqual(rules('<div className="h-full bg-black" />'), [`1:${RULE.SOLID_CLASS}`]);
  assert.deepEqual(rules('<span className="rounded bg-surface/80" />'), [`1:${RULE.SOLID_CLASS}`]);
});

test("transparent, state variants, css variables and comments are not solid backgrounds", () => {
  assert.deepEqual(rules('const A = "border-0 bg-transparent";'), []);
  assert.deepEqual(rules('const A = "hover:bg-surface-hover focus:bg-accent";'), []);
  assert.deepEqual(rules('const A = "var(--se-bg-base)";'), []);
  assert.deepEqual(rules("// 降级底不能用 bg-surface"), []);
});

test("inline background assignments must be transparent unless annotated", () => {
  assert.deepEqual(rules('const s = { background: "#141414" };'), [`1:${RULE.INLINE_BACKGROUND}`]);
  assert.deepEqual(rules("el.style.backgroundColor = color;"), [`1:${RULE.INLINE_BACKGROUND}`]);
  assert.deepEqual(rules('const s = { background: "transparent" };'), []);
  assert.deepEqual(rules("el.style.background = TRANSPARENT;"), []);
  assert.deepEqual(rules("if (el.style.background === prev) return;"), []);
});

test("WINDOW_SET_BACKDROP needs the unified gate or an annotation", () => {
  assert.deepEqual(rules("void invokeCmd(CMD.WINDOW_SET_BACKDROP, args);"), [`1:${RULE.BACKDROP}`]);
  const gated = [
    "if (isPluginWindowShell()) return;",
    "",
    "void invokeCmd(CMD.WINDOW_SET_BACKDROP);",
  ];
  assert.deepEqual(rules(gated.join("\n")), []);
});

test("allow / gated comments cover the next few lines only", () => {
  const allowed = ["// plugin-window-bg: allow — 卡片", "const CARD =", '  "rounded bg-surface";'];
  assert.deepEqual(rules(allowed.join("\n")), []);
  const gated = ["// plugin-window-bg: gated — 降级时才用", 'const D = "bg-surface-elevated";'];
  assert.deepEqual(rules(gated.join("\n")), []);
  const far = ["// plugin-window-bg: allow", "", "", "", "", 'const X = "bg-surface";'];
  assert.deepEqual(rules(far.join("\n")), [`6:${RULE.SOLID_CLASS}`]);
});

test("the repository passes", () => {
  assert.deepEqual(checkRepo(), []);
});
