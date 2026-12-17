import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { renderPluginTheme, THEME_OUTPUT } from "./plugin-theme-codegen.mjs";
import { computeElement, parseTopLevelRules, resolveValue } from "./plugin-theme-css.mjs";

const ROOT = process.cwd();
const TOKENS = JSON.parse(await readFile("plugin/protocol/v2/theme/theme-tokens.json", "utf8"));
const EXPECTED_VARIABLE_COUNT = 27;
const EXPECTED = {
  "--se-bg": { light: "#f8f7f6", dark: "#1d1d1d" },
  "--se-surface": { light: "#eeedec", dark: "#262626" },
  "--se-surface-hover": { light: "#dddcdb", dark: "#363636" },
  "--se-accent": { light: "#1677ff" },
  "--se-radius-sm": { light: "4px", dark: "4px" },
  "--se-radius-lg": { light: "8px", dark: "8px" },
};

test("resolveValue expands var() with fallback and srgb color-mix", () => {
  const lookup = (name) => ({ "--a": "#000000", "--b": "#ffffff" })[name];
  assert.equal(resolveValue("var(--missing, var(--a))", lookup), "#000000");
  assert.equal(resolveValue("color-mix(in srgb, var(--a) 50%, var(--b))", lookup), "#808080");
  assert.equal(
    resolveValue("color-mix(in srgb, var(--a) 40%, transparent)", lookup),
    "rgba(0, 0, 0, 0.4)",
  );
  assert.throws(() => resolveValue("var(--missing)", lookup), /undefined custom property/);
});

test("computeElement inherits from parent context before applying own rules", () => {
  const rules = parseTopLevelRules(
    ":root { --x: #111111; --y: var(--x); } .pane { --x: #222222; }",
  );
  const root = computeElement(rules, [":root"]);
  const pane = computeElement(rules, [".pane"], root);
  assert.equal(root.get("--y"), "#111111");
  assert.equal(pane.get("--x"), "#222222");
  assert.throws(() => computeElement(rules, [".absent"]), /selector not found/);
});

test("theme mapping declares every variable once with a context note", () => {
  assert.equal(TOKENS.variables.length, EXPECTED_VARIABLE_COUNT);
  const names = new Set(TOKENS.variables.map((variable) => variable.name));
  assert.equal(names.size, EXPECTED_VARIABLE_COUNT);
  for (const variable of TOKENS.variables) {
    assert.ok(variable.note, `${variable.name} needs a note`);
    assert.ok(TOKENS.contexts[variable.context], `${variable.name} context`);
  }
});

test("generated stylesheet carries computed host values for both modes", async () => {
  const outputs = await renderPluginTheme(ROOT);
  const css = outputs.get(THEME_OUTPUT.css);
  assert.match(css, /禁止手改/);
  assert.match(css, /@layer stabledge-theme \{/);
  for (const variable of TOKENS.variables) {
    assert.ok(css.includes(`${variable.name}:`), `${variable.name} missing`);
  }
  const ts = outputs.get(THEME_OUTPUT.ts);
  for (const [name, modes] of Object.entries(EXPECTED)) {
    for (const [mode, value] of Object.entries(modes)) {
      const block = ts.slice(ts.indexOf(`  ${mode}: {`));
      assert.ok(block.includes(`"${name}": "${value}"`), `${name} ${mode} = ${value}`);
    }
  }
});

test("renderPluginTheme is idempotent and matches committed outputs", async () => {
  const first = await renderPluginTheme(ROOT);
  const second = await renderPluginTheme(ROOT);
  for (const [path, content] of first) {
    assert.equal(second.get(path), content);
    assert.equal(
      await readFile(path, "utf8"),
      content,
      `${path} drifted; run npm run codegen:plugin`,
    );
  }
});
