import assert from "node:assert/strict";
import test from "node:test";

import {
  MODEL_VENDORS,
  findModelVendorLiterals,
  modelVendorHome,
  parseAllowlist,
  seedAllowlist,
  shrinkAllowlist,
} from "./check-model-vendor-literals.mjs";
import { isTestPath } from "./check-vendor-literals.mjs";
import { LANG } from "./check-vendor-literals-lexer.mjs";

const hits = (source, lang = LANG.TS) =>
  findModelVendorLiterals(source, lang).map((hit) => `${hit.line}:${hit.vendor}/${hit.kind}`);

test("model and vendor names in branch logic are reported in all three languages", () => {
  assert.deepEqual(hits('if (key.includes("claude")) {}'), ["1:claude/string"]);
  assert.deepEqual(hits("const isDeepSeekModel = true;"), ["1:deepseek/identifier"]);
  assert.deepEqual(hits('if name.startswith("gpt-"):\n    pass', LANG.PYTHON), ["1:gpt/string"]);
  assert.deepEqual(hits('let vendor = "MiniMax";', LANG.RUST), ["1:minimax/string"]);
  assert.deepEqual(hits('const P = "OpenAI";'), ["1:openai/string"]);
});

test("comments and longer words that merely contain a name are not reported", () => {
  assert.deepEqual(hits("// claude used to need a special case\nconst a = 1;"), []);
  assert.deepEqual(hits('"""qwen docstring"""\nx = 1', LANG.PYTHON), []);
  assert.deepEqual(hits('const plant = "mimosa";'), []);
});

test("data homes, i18n and tests are exempt", () => {
  assert.equal(
    modelVendorHome("src/features/model-branding/brandIcons.ts"),
    "目录品牌 id → 图标素材表",
  );
  assert.ok(modelVendorHome("src/generated/commands.ts"));
  assert.ok(modelVendorHome("src/i18n/locales/zh-CN/chat.json"));
  assert.equal(modelVendorHome("src/components/Chat/modelSelectorBranding.tsx"), null);
  assert.ok(isTestPath("src/stores/promptCacheTtlSupport.test.ts"));
  assert.ok(isTestPath("python/app/llm/proxy/test_cache_ttl.py"));
});

test("allowlist entries must name a known pattern, a positive count and a reason", () => {
  const { entries, problems } = parseAllowlist({
    entries: [
      { file: "a.ts", pattern: "claude", count: 1, reason: "protocol" },
      { file: "b.ts", pattern: "llama", count: 1, reason: "x" },
      { file: "c.ts", pattern: "gpt", count: 0, reason: "x" },
      { file: "a.ts", pattern: "claude", count: 1, reason: "dup" },
    ],
  });
  assert.equal(entries.length, 1);
  assert.equal(problems.length, 3);
  assert.equal(parseAllowlist([]).problems.length, 1);
});

test("the allowlist only shrinks", () => {
  const found = [
    { file: "a.ts", vendor: "claude" },
    { file: "b.ts", vendor: "gpt" },
    { file: "b.ts", vendor: "gpt" },
  ];
  const shrunk = shrinkAllowlist(
    [
      { file: "a.ts", pattern: "claude", count: 3, reason: "r" },
      { file: "b.ts", pattern: "gpt", count: 1, reason: "r" },
      { file: "c.ts", pattern: "qwen", count: 2, reason: "r" },
    ],
    found,
  );
  assert.deepEqual(
    shrunk.map((entry) => `${entry.file}:${entry.pattern}:${entry.count}`),
    ["a.ts:claude:1", "b.ts:gpt:1"],
  );
  assert.deepEqual(
    seedAllowlist(found, "seed").map((entry) => `${entry.file}:${entry.count}`),
    ["a.ts:1", "b.ts:2"],
  );
  assert.ok(MODEL_VENDORS.includes("claude"));
});
