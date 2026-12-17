// 我方采集：起 harness（vite，独立端口）+ 无头 Edge，逐样例渲染、测量、截每页 PNG。
// node measure_ours.mjs <样例目录> <输出目录>   （FIDELITY_ONLY=a1,b1 只跑部分；FIDELITY_PORT 改端口）
// 输出 <out>/ours/<name>.json（final 视图测量）、<name>-markup.json，PNG 在 <out>/ours/png/。
/* global Buffer, console, process */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { killTree, launchEdge, openPage } from "./cdp.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const [sampleDir, outRoot] = process.argv.slice(2).map((p) => path.resolve(p));
const port = Number(process.env.FIDELITY_PORT ?? 5199);
const cdpPort = Number(process.env.FIDELITY_CDP_PORT ?? 9339);
const only = new Set((process.env.FIDELITY_ONLY ?? "").split(",").filter(Boolean));
const skipDone = process.env.FIDELITY_SKIP_DONE === "1";
const HEAVY_PAGES = 5;
const READY_TRIES = { normal: 300, heavy: 1500 };
const VIEWPORT = { width: 1700, height: 1200 };
const REVIEW_SHOTS = [
  { suffix: "markup", view: "markup", zoom: 1, theme: "light" },
  { suffix: "markup-dark", view: "markup", zoom: 1, theme: "dark" },
  { suffix: "markup-zoom150", view: "markup", zoom: 1.5, theme: "light" },
  { suffix: "original", view: "original", zoom: 1, theme: "light" },
];

const portFree = (p) =>
  new Promise((resolve) => {
    const srv = net.createServer().once("error", () => resolve(false));
    srv.listen(p, "127.0.0.1", () => srv.close(() => resolve(true)));
  });

async function startVite() {
  if (!(await portFree(port))) throw new Error(`port ${port} busy`);
  const child = spawn(process.execPath, [path.join(repoRoot, "node_modules/vite/bin/vite.js"), "--config", path.join(here, "harness/vite.config.mjs")], {
    cwd: repoRoot,
    env: { ...process.env, FIDELITY_OUT: outRoot, FIDELITY_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    const onData = (buf) => String(buf).includes("ready in") && resolve();
    child.stdout.on("data", onData);
    child.stderr.on("data", (buf) => process.stderr.write(buf));
    child.once("exit", (code) => reject(new Error(`vite exited ${code}`)));
  });
  return child;
}

async function render(page, sample, shot, heavy = false) {
  const url = `http://127.0.0.1:${port}/?sample=${encodeURIComponent(sample)}&view=${shot.view}&zoom=${shot.zoom}&theme=${shot.theme}`;
  await page.send("Page.navigate", { url });
  await page.waitFor("document.readyState === 'complete'");
  const tries = heavy ? READY_TRIES.heavy : READY_TRIES.normal;
  const ok = await page.waitFor("window.__docxReady === true || !!window.__docxError", tries);
  const error = await page.evaluate("window.__docxError ?? null");
  if (!ok || error) throw new Error(`${sample}/${shot.suffix}: ${error ?? "timeout"}`);
}

async function screenshots(page, name, outDir, maxPages = Infinity) {
  const count = Math.min(await page.evaluate("document.querySelectorAll('[data-docx-page]').length"), maxPages);
  const files = [];
  for (let i = 0; i < count; i += 1) {
    // 页面在内层滚动容器里：不滚到视口内的页截出来是空白（captureBeyondViewport 只管窗口，不管内层容器）。
    const r = await page.evaluate(`(() => { const el = document.querySelectorAll('[data-docx-page]')[${i}];
      el.scrollIntoView({ block: 'start' });
      const r = el.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
    })()`);
    const shot = await page.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 },
    });
    const file = path.join(outDir, `${name}-p${i + 1}.png`);
    writeFileSync(file, Buffer.from(shot.data, "base64"));
    files.push(file);
  }
  // 滚回开头：后面的量测与截图前的状态一致。
  await page.evaluate(`(() => {
    for (let el = document.querySelector('[data-docx-page]'); el; el = el.parentElement) el.scrollTop = 0;
    scrollTo(0, 0);
  })()`);
  return files;
}

async function main() {
  const manifest = JSON.parse(readFileSync(path.join(sampleDir, "samples.json"), "utf8"));
  const outDir = path.join(outRoot, "ours");
  mkdirSync(path.join(outDir, "png"), { recursive: true });
  const vite = await startVite();
  let edge = null;
  try {
    edge = await launchEdge(cdpPort, path.join(outRoot, "edge-profile"));
    console.log(`vite pid ${vite.pid}, edge pid ${edge.pid}`);
    const newPage = async () => {
      const p = await openPage(cdpPort);
      await p.send("Emulation.setDeviceMetricsOverride", { ...VIEWPORT, deviceScaleFactor: 1, mobile: false });
      return p;
    };
    let page = await newPage();
    // 增量运行保留旧失败记录；本次重跑成功的样例从记录里去掉。
    const failuresPath = path.join(outDir, "_failures.json");
    const failures = existsSync(failuresPath) ? JSON.parse(readFileSync(failuresPath, "utf8")) : {};
    for (const sample of manifest) {
      if (only.size && !only.has(sample.name)) continue;
      if (skipDone && existsSync(path.join(outDir, `${sample.name}.json`))) continue;
      try {
        await measureSample(page, sample, outDir);
        delete failures[sample.name];
      } catch (error) {
        failures[sample.name] = String(error?.message ?? error);
        console.log(`${sample.name}: FAILED ${failures[sample.name]}`);
        page.close();
        page = await newPage(); // 渲染卡死的页不再复用
      }
    }
    writeFileSync(failuresPath, JSON.stringify(failures, null, 1));
    page.close();
  } finally {
    if (edge) killTree(edge.pid);
    killTree(vite.pid);
  }
}

// 每个文字节点的基线（pt，页面坐标）：在文字前插一个空 inline-block（底边 = 基线）量完即删。
// 与 WPS PDF 的 span origin 对比（baselines.py）；页眉页脚、文本框里的字不在段落测量里。
const TEXT_BASELINES_SCRIPT = `(() => {
  const PT_PER_PX = 0.75;
  const out = [];
  document.querySelectorAll('[data-docx-page]').forEach((pg, index) => {
    const pr = pg.getBoundingClientRect();
    const walker = document.createTreeWalker(pg, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.textContent.trim()) nodes.push(n);
    for (const node of nodes) {
      const mark = document.createElement('span');
      mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      node.parentNode.insertBefore(mark, node);
      const m = mark.getBoundingClientRect();
      mark.remove();
      out.push({
        page: index + 1,
        baseline: +((m.bottom - pr.top) * PT_PER_PX).toFixed(2),
        x: +((m.left - pr.left) * PT_PER_PX).toFixed(2),
        anchor: !!node.parentElement.closest('[data-docx-anchor]'),
        text: node.textContent.trim().slice(0, 30),
      });
    }
  });
  return out;
})()`;

async function measureSample(page, sample, outDir) {
  const heavy = !!sample.heavy;
  const pngDir = path.join(outDir, "png");
  await render(page, sample.name, { view: "final", zoom: 1, theme: "light" }, heavy);
  const measured = await page.evaluate(`window.__measureDocx(1, ${heavy ? HEAVY_PAGES : 0})`);
  const pngs = await screenshots(page, sample.name, pngDir, heavy ? HEAVY_PAGES : Infinity);
  if (process.env.FIDELITY_TEXT_BASELINES === "1" && !sample.private) {
    const baselines = await page.evaluate(TEXT_BASELINES_SCRIPT);
    writeFileSync(path.join(outDir, `${sample.name}-baselines.json`), JSON.stringify(baselines, null, 1));
  }
  if (sample.private) measured.paragraphs.forEach((p) => delete p.text);
  const final = { name: sample.name, view: "final", maxPages: heavy ? HEAVY_PAGES : null, ...measured, pngs };
  writeFileSync(path.join(outDir, `${sample.name}.json`), JSON.stringify(final, null, 1));
  const shots = sample.review && !heavy ? REVIEW_SHOTS : [];
  for (const shot of shots) {
    await render(page, sample.name, shot);
    const files = await screenshots(page, `${sample.name}-${shot.suffix}`, pngDir);
    if (shot.suffix !== "markup") continue;
    const markup = await page.evaluate("window.__measureDocx(1)");
    if (sample.private) markup.paragraphs.forEach((p) => delete p.text);
    const out = { name: sample.name, view: "markup", ...markup, pngs: files };
    writeFileSync(path.join(outDir, `${sample.name}-markup.json`), JSON.stringify(out, null, 1));
  }
  console.log(`${sample.name}: pages=${measured.pageCount} paragraphs=${measured.paragraphs.length}`);
}

await main();
