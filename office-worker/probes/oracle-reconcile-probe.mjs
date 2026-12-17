import fs from "node:fs";
import { inspectDocx } from "../docx.mjs";

// 逐段对账：用 worker 解析结果 + 前端行高公式（复刻）预测相邻段落的 y 间距，
// 与 WPS COM 导出的真实坐标对比。行数取自 oracle（换行由 DOM 排版决定，不在此验证）。
const EA_FACTOR = 1.3;
const EA_RE = /[\u2460-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;

const docPath = process.argv[2];
if (!docPath) {
  console.error("用法：node oracle-reconcile-probe.mjs <docx> [oracle-detail.json]");
  process.exit(2);
}
const detailPath = process.argv[3] ?? "../.oracle-report-detail.json";

const model = await inspectDocx({ docx_base64: fs.readFileSync(docPath).toString("base64") });
const detail = JSON.parse(fs.readFileSync(detailPath, "utf8").replace(/^\uFEFF/, ""));

function ratioOf(fontFamily, eastAsian) {
  const m = model.fontMetrics[fontFamily];
  if (!m) return 1.2;
  if (eastAsian) return ((m.winAscent + m.winDescent) / m.unitsPerEm) * EA_FACTOR;
  return (m.hheaAscent - m.hheaDescent + m.lineGap) / m.unitsPerEm;
}

function lineHeightPt(block) {
  const style = block.style;
  let best = null;
  for (const run of block.runs) {
    const size = run.style.sizeHalfPt ?? 0;
    if (!best || size > (best.sizeHalfPt ?? 0)) best = run.style;
  }
  const fontFamily = best?.fontFamily ?? model.page.defaultFontFamily;
  const sizeHalfPt = best?.sizeHalfPt ?? model.page.defaultSizeHalfPt;
  const lineTwips = style.lineTwips ?? model.page.defaultLineTwips;
  const lineRule = style.lineRule ?? model.page.defaultLineRule;
  if (lineTwips && lineRule === "exact") return lineTwips / 20;
  const metric = model.fontMetrics[fontFamily];
  const ea = block.text.trim()
    ? EA_RE.test(block.text)
    : (metric?.hasCjkName ?? EA_RE.test(fontFamily ?? ""));
  const natural = (sizeHalfPt / 2) * ratioOf(fontFamily, ea);
  if (lineTwips && lineRule === "atLeast") return Math.max(lineTwips / 20, natural);
  const multiple = lineTwips ? lineTwips / 240 : 1;
  return natural * multiple;
}

const paragraphs = model.blocks.filter((b) => b.kind === "paragraph");
console.log("blocks(paragraph):", paragraphs.length, "oracle paras:", detail.length);
let checked = 0;
let bad = 0;
for (let i = 0; i + 1 < detail.length; i += 1) {
  const a = detail[i];
  const b = detail[i + 1];
  if (a.page !== b.page) continue;
  const blockA = paragraphs[a.i];
  const blockB = paragraphs[b.i];
  if (!blockA || !blockB) continue;
  let lines = a.lineEnd - a.lineStart;
  if (lines <= 0) continue; // 跨页段，行数无法直接取
  const lh = lineHeightPt(blockA);
  const afterA = (blockA.style.marginBottomTwips ?? 0) / 20;
  const beforeB = (blockB.style.marginTopTwips ?? 0) / 20;
  const predicted = lines * lh + Math.max(afterA, beforeB);
  const actual = b.y - a.y;
  const err = predicted - actual;
  checked += 1;
  if (Math.abs(err) > 0.6) {
    bad += 1;
    console.log(
      `#${a.i} pg${a.page} lines=${lines} lh=${lh.toFixed(2)} after=${afterA} before=${beforeB}`,
      `pred=${predicted.toFixed(2)} actual=${actual.toFixed(2)} err=${err.toFixed(2)}`,
      JSON.stringify((a.text ?? "").slice(0, 10)),
    );
  }
}
console.log(`checked=${checked} mismatched(>0.6pt)=${bad}`);
