// 我方实际用了什么字体：对每份样例逐段取首个文字 span，用 CDP CSS.getPlatformFontsForNode 读浏览器真实选用的系统字体。
// node fonts_ours.mjs <清单目录> <输出目录>   （FIDELITY_ONLY 限定样例；端口用 FIDELITY_PORT / FIDELITY_CDP_PORT）
// 输出 <out>/fonts-ours.json：{ 样例: [{ para, cssFamily, platform: [{familyName, glyphCount}] }] }
/* global console, process */
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { killTree, launchEdge, openPage } from "./cdp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const [sampleDir, outRoot] = process.argv.slice(2).map((p) => path.resolve(p));
const port = Number(process.env.FIDELITY_PORT ?? 5198);
const cdpPort = Number(process.env.FIDELITY_CDP_PORT ?? 9338);
const only = new Set((process.env.FIDELITY_ONLY ?? "").split(",").filter(Boolean));
const MAX_PARAS = 80;

const vite = spawn(process.execPath, [path.join(repoRoot, "node_modules/vite/bin/vite.js"), "--config", path.join(here, "harness/vite.config.mjs")], {
  cwd: repoRoot,
  env: { ...process.env, FIDELITY_OUT: outRoot, FIDELITY_PORT: String(port) },
  stdio: ["ignore", "pipe", "inherit"],
});
await new Promise((resolve) => vite.stdout.on("data", (b) => String(b).includes("ready in") && resolve()));
const edge = await launchEdge(cdpPort, path.join(outRoot, "edge-profile-fonts"));
const result = {};
try {
  const newPage = async () => {
    const p = await openPage(cdpPort);
    await p.send("DOM.enable");
    await p.send("CSS.enable");
    return p;
  };
  let page = await newPage();
  const manifest = JSON.parse(readFileSync(path.join(sampleDir, "samples.json"), "utf8"));
  for (const sample of manifest) {
    if (only.size && !only.has(sample.name)) continue;
    try {
      result[sample.name] = await fontsOf(page, sample);
    } catch (error) {
      console.log(sample.name, "FAILED", String(error?.message ?? error));
      page.close();
      page = await newPage();
    }
  }
  page.close();
} finally {
  killTree(edge.pid);
  killTree(vite.pid);
}
writeFileSync(path.join(outRoot, "fonts-ours.json"), JSON.stringify(result, null, 1));

async function fontsOf(page, sample) {
    await page.send("Page.navigate", { url: `http://127.0.0.1:${port}/?sample=${encodeURIComponent(sample.name)}&view=final` });
    if (!(await page.waitFor("window.__docxReady === true || !!window.__docxError"))) return [];
    const { root } = await page.send("DOM.getDocument", { depth: -1 });
    const { nodeIds } = await page.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: "[data-docx-page] [data-docx-block-id] span[style*='font']" });
    const seen = new Map();
    for (const nodeId of nodeIds.slice(0, MAX_PARAS * 4)) {
      const { fonts } = await page.send("CSS.getPlatformFontsForNode", { nodeId });
      const { computedStyle } = await page.send("CSS.getComputedStyleForNode", { nodeId });
      const family = computedStyle.find((p) => p.name === "font-family")?.value ?? "";
      const key = `${family} -> ${fonts.map((f) => f.familyName).join(",")}`;
      seen.set(key, (seen.get(key) ?? 0) + fonts.reduce((n, f) => n + f.glyphCount, 0));
    }
    console.log(sample.name, seen.size);
    return [...seen.entries()].map(([key, glyphs]) => ({ key, glyphs }));
}
