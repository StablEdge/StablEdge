// 用真实 office-worker inspect 链路把样例解析成前端模型（含字体度量）：
// node export_inspect.mjs <清单目录> <输出目录>   →   <输出目录>/model/<name>.json
// 解析失败的记入 <输出目录>/model/_failures.json，不中断其余样例。FIDELITY_SKIP_DONE=1 跳过已导出的。
/* global console, process */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { inspectDocx } from "../../docx.mjs";

const [sampleDir, outDir] = process.argv.slice(2);
const manifest = JSON.parse(readFileSync(path.join(sampleDir, "samples.json"), "utf8"));
const only = new Set((process.env.FIDELITY_ONLY ?? "").split(",").filter(Boolean));
const skipDone = process.env.FIDELITY_SKIP_DONE === "1";
const modelDir = path.join(outDir, "model");
mkdirSync(modelDir, { recursive: true });
const failures = {};
for (const sample of manifest) {
  if (only.size && !only.has(sample.name)) continue;
  const target = path.join(modelDir, `${sample.name}.json`);
  if (skipDone && existsSync(target)) continue;
  const file = path.isAbsolute(sample.file) ? sample.file : path.join(sampleDir, sample.file);
  try {
    const result = await inspectDocx({ docx_base64: readFileSync(file).toString("base64") });
    writeFileSync(target, JSON.stringify(result));
    const paragraphs = result.blocks.filter((b) => b.kind === "paragraph").length;
    console.log(`${sample.name}: blocks=${result.blocks.length} paragraphs=${paragraphs} sections=${result.sections?.length ?? 0}`);
  } catch (error) {
    failures[sample.name] = String(error?.message ?? error);
    console.log(`${sample.name}: FAILED ${failures[sample.name]}`);
  }
}
writeFileSync(path.join(modelDir, "_failures.json"), JSON.stringify(failures, null, 1));
