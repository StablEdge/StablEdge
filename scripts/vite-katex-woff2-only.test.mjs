import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

import { isKatexCss, katexWoff2Only, stripLegacyKatexFonts } from "./vite-katex-woff2-only.mjs";

const require = createRequire(import.meta.url);
const SAMPLE =
  '@font-face{font-family:KaTeX_AMS;src:url(fonts/KaTeX_AMS-Regular.woff2) format("woff2"),' +
  'url(fonts/KaTeX_AMS-Regular.woff) format("woff"),url(fonts/KaTeX_AMS-Regular.ttf) format("truetype")}';

test("只认 katex/dist 下的样式文件，带查询参数也认", () => {
  assert.equal(isKatexCss("/repo/node_modules/katex/dist/katex.min.css"), true);
  assert.equal(isKatexCss("C:\\repo\\node_modules\\katex\\dist\\katex.css?direct"), true);
  assert.equal(isKatexCss("/repo/src/index.css"), false);
  assert.equal(isKatexCss("/repo/node_modules/katex/dist/katex.min.js"), false);
});

test("删掉 woff 和 ttf，保留 woff2", () => {
  const out = stripLegacyKatexFonts(SAMPLE);
  assert.equal(out.removed, 2);
  assert.equal(out.leftover, false);
  assert.match(out.code, /KaTeX_AMS-Regular\.woff2\) format\("woff2"\)\}/);
  assert.doesNotMatch(out.code, /\.ttf|\.woff\)/);
});

test("装着的 KaTeX 样式能删干净，每个字体只剩 woff2", () => {
  const css = fs.readFileSync(require.resolve("katex/dist/katex.min.css"), "utf8");
  const faces = css.match(/@font-face/g)?.length ?? 0;
  const out = stripLegacyKatexFonts(css);
  assert.ok(faces > 0);
  assert.equal(out.removed, faces * 2);
  assert.equal(out.leftover, false);
  assert.equal(out.code.match(/\.woff2\)/g)?.length, faces);
});

test("删不干净时插件报错，别的文件不处理", () => {
  const plugin = katexWoff2Only();
  const ctx = {
    error(message) {
      throw new Error(message);
    },
  };
  assert.equal(plugin.transform.call(ctx, SAMPLE, "/repo/src/index.css"), null);
  assert.throws(() =>
    plugin.transform.call(ctx, "@font-face{src:url(a.otf)}", "/x/katex/dist/katex.min.css"),
  );
  const out = plugin.transform.call(ctx, SAMPLE, "/x/katex/dist/katex.min.css");
  assert.doesNotMatch(out.code, /\.ttf/);
});
