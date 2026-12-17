// Office worker · PPTX 结构化编辑探针（Node-only）。
//
// 目的：在真 Node 进程里验证 pptx-automizer 能否「打开既有 pptx → 结构化
// 修改指定形状文本 → 写出可被回读校验的 pptx」，覆盖两条路径：
//   A. 经典文件路径（templateDir/outputDir）
//   B. buffer 进 / buffer 出（PR #109）—— 这正是常驻 worker 的真实契约：
//      host 经 FileSecurityGuard 读出字节交给 worker，worker 返回字节，
//      磁盘 I/O 与安全边界都留在 Rust 侧。
//
// 运行：node probes/automizer-probe.mjs （依赖 office-worker 本地 node_modules）

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Automizer, ModifyTextHelper } from "pptx-automizer";
import PptxGenJS from "pptxgenjs";
import JSZip from "jszip";

const HERE = dirname(fileURLToPath(import.meta.url));
const TMP = join(HERE, ".tmp-probe");
const SAMPLE_NAME = "sample.pptx";
const SHAPE_NAME = "pocTitle";
const ORIGINAL_TEXT = "ORIGINAL-TITLE";
const SLIDE_XML_RE = /^ppt\/slides\/slide\d+\.xml$/;
const TEXT_RUN_RE = /<a:t>([^<]*)<\/a:t>/g;

function extractTexts(xml) {
  const out = [];
  for (const m of xml.matchAll(TEXT_RUN_RE)) out.push(m[1]);
  return out;
}

async function allSlideTextsFromBuffer(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const names = Object.keys(zip.files).filter((n) => SLIDE_XML_RE.test(n)).sort();
  const texts = [];
  for (const name of names) {
    const xml = await zip.file(name)?.async("string");
    if (xml) texts.push(...extractTexts(xml));
  }
  return { slideCount: names.length, texts };
}

async function buildSample() {
  const pptx = new PptxGenJS();
  const slide = pptx.addSlide();
  slide.addText(ORIGINAL_TEXT, {
    x: 1,
    y: 1,
    w: 8,
    h: 1,
    fontSize: 32,
    objectName: SHAPE_NAME,
  });
  const data = await pptx.write({ outputType: "nodebuffer" });
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  await writeFile(join(TMP, SAMPLE_NAME), buffer);
  return buffer;
}

function newAutomizer() {
  return new Automizer({
    templateDir: TMP,
    outputDir: TMP,
    removeExistingSlides: true,
    autoImportSlideMasters: true,
  });
}

function applyEdit(pres, label, newText) {
  pres.addSlide(label, 1, (slide) => {
    slide.modifyElement(SHAPE_NAME, [ModifyTextHelper.setText(newText)]);
  });
}

async function testFilePath() {
  const newText = `EDITED-FILEPATH-${Date.now()}`;
  const pres = newAutomizer().loadRoot(SAMPLE_NAME).load(SAMPLE_NAME, "src");
  applyEdit(pres, "src", newText);
  const outName = "out-filepath.pptx";
  await pres.write(outName);
  const result = await allSlideTextsFromBuffer(await readFile(join(TMP, outName)));
  return assertReplaced("A 文件路径", result, newText);
}

async function testBufferRoundTrip(sampleBuffer) {
  const newText = `EDITED-BUFFER-${Date.now()}`;
  const pres = newAutomizer().loadRoot(sampleBuffer).load(sampleBuffer, "src");
  applyEdit(pres, "src", newText);
  const jszip = await pres.getJSZip();
  const outBuffer = await jszip.generateAsync({ type: "nodebuffer" });
  const result = await allSlideTextsFromBuffer(outBuffer);
  return assertReplaced("B buffer 进/出", result, newText);
}

function assertReplaced(label, result, newText) {
  const { slideCount, texts } = result;
  const ok = texts.includes(newText);
  console.log(
    `[${ok ? "PASS" : "FAIL"}] ${label} · slides=${slideCount} 文本=${JSON.stringify(texts)}`,
  );
  if (!ok) console.log(`         期望某张幻灯片含 "${newText}"`);
  return ok;
}

async function main() {
  await rm(TMP, { recursive: true, force: true });
  await mkdir(TMP, { recursive: true });

  console.log("pptx-automizer 探针启动…");
  const sampleBuffer = await buildSample();
  console.log(`样例已生成：${SAMPLE_NAME}（${sampleBuffer.byteLength} bytes）`);

  const results = [];
  for (const fn of [() => testFilePath(), () => testBufferRoundTrip(sampleBuffer)]) {
    try {
      results.push(await fn());
    } catch (err) {
      console.log(`[FAIL] 抛出异常：${err?.stack || String(err)}`);
      results.push(false);
    }
  }

  const allOk = results.length > 0 && results.every(Boolean);
  console.log(`\n探针结论：${allOk ? "全部通过 ✅" : "存在失败 ❌"}`);
  if (!allOk) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`探针致命错误：${err?.stack || String(err)}`);
  process.exitCode = 1;
});
