import assert from "node:assert/strict";
import test from "node:test";

import {
  UI_COLOR_LINT_CODE,
  findBareColors,
  lintPluginUiColors,
  uiColorLintKind,
} from "./plugin-ui-color-lint.mjs";

const rules = (hits) => hits.map((hit) => `${hit.line}:${hit.rule}`);

test("bare hex, rgb(), hsl() and system colors are reported with line numbers", () => {
  const css = [
    "body {",
    "  color: #1f2328;",
    "  background: rgba(16, 163, 127, 0.8);",
    "  border-color: hsl(210 10% 50%);",
    "  outline-color: CanvasText;",
    "  caret-color: Canvas;",
    "  box-shadow: 0 0 0 1px #fff;",
    "}",
  ].join("\n");
  assert.deepEqual(rules(findBareColors(css, "css")), [
    "2:hex",
    "3:rgb",
    "4:hsl",
    "5:system-color",
    "6:system-color",
    "7:hex",
  ]);
});

test("variables, color-mix of variables and selectors are not reported", () => {
  const css = [
    "#add, .btn#save { color: var(--se-fg); }",
    ".x { background: color-mix(in srgb, var(--se-danger) 12%, transparent); }",
    ".canvas-wrap { border: 1px solid var(--se-border); }",
    ".y { font-family: var(--se-font-sans); }",
  ].join("\n");
  assert.deepEqual(findBareColors(css, "css"), []);
});

test("the single --se-accent override inside :root is allowed", () => {
  const css = ":root {\n  --se-accent: #6d5dfc;\n}\n";
  assert.deepEqual(findBareColors(css, "css"), []);
});

test("--se-accent outside :root and other overrides inside :root are reported", () => {
  const css = [
    ".card { --se-accent: #6d5dfc; }",
    ":root {",
    "  --se-accent: #6d5dfc;",
    "  --se-bg: #ffffff;",
    "}",
  ].join("\n");
  assert.deepEqual(rules(findBareColors(css, "css")), ["1:hex", "4:hex"]);
});

test("comments, url() contents and strings are excluded", () => {
  const css = [
    "/* legacy: #ffffff rgb(0,0,0) Canvas */",
    ".a { background: url(./img/#fff.png); }",
    '.b { background-image: url("data:image/svg+xml,fill=%23fff%20rgb(1,2,3)"); }',
    '.c::before { content: "#123"; }',
  ].join("\n");
  assert.deepEqual(findBareColors(css, "css"), []);
});

test("HTML <style> blocks and inline style attributes are scanned; comments are skipped", () => {
  const html = [
    "<!doctype html>",
    "<html>",
    "  <head>",
    "    <style>",
    "      body { color: #111; }",
    "    </style>",
    "  </head>",
    '  <body style="background: Canvas">',
    '    <!-- <p style="color:#f00"></p> -->',
    "    <p style='color: var(--se-fg)'>ok</p>",
    '    <a href="#top" style="border-color: rgb(1, 2, 3)">top</a>',
    "  </body>",
    "</html>",
  ].join("\n");
  assert.deepEqual(rules(findBareColors(html, "html")), ["5:hex", "8:system-color", "11:rgb"]);
});

test("only payload/ui css and html files are linted", () => {
  assert.equal(uiColorLintKind("payload/ui/styles.css"), "css");
  assert.equal(uiColorLintKind("payload/ui/nested/topbar.CSS"), "css");
  assert.equal(uiColorLintKind("payload/ui/index.html"), "html");
  assert.equal(uiColorLintKind("payload/ui/app.js"), null);
  assert.equal(uiColorLintKind("payload/resources/theme.css"), null);
});

test("lintPluginUiColors returns warnings with file and line, skipping unreadable files", async () => {
  const sources = {
    "payload/ui/styles.css": "body {\n  color: #000;\n}\n",
    "payload/ui/index.html": "<p>clean</p>",
    "payload/worker/main.mjs": "const c = '#fff';",
  };
  const warnings = await lintPluginUiColors(
    [...Object.keys(sources), "payload/ui/missing.css"],
    async (path) => {
      if (!(path in sources)) throw new Error("ENOENT");
      return sources[path];
    },
  );
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].code, UI_COLOR_LINT_CODE);
  assert.equal(warnings[0].path, "payload/ui/styles.css");
  assert.equal(warnings[0].line, 2);
  assert.match(warnings[0].message, /payload\/ui\/styles\.css:2:/);
});
