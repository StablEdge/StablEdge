#!/usr/bin/env node
/**
 * StablEdge Me 剥离扫描（D12）：被剥路径（export/me-strip.list）只许在登记点被引用。
 *
 *   node scripts/check-me-strip.mjs           扫描并与基线比，登记点之外的引用变多即失败
 *   node scripts/check-me-strip.mjs --report  另外按剥离项列出现存引用总数
 *   node scripts/check-me-strip.mjs --lower   把基线按现状下调（只降不升，不新增文件）
 *   node scripts/check-me-strip.mjs --init    基线不存在时生成一次（存在则拒绝）
 *
 * 基线 export/me-strip.baseline.json 是 D12a 时点的存量，D12b 起逐块迁到登记点后照实下调。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  STRIP_BASELINE,
  STRIP_LIST,
  compareBaseline,
  meStripFailures,
  parseStripList,
  readBaseline,
  scanStripRefs,
} from "./me-strip-scan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = new Set(process.argv.slice(2));
const info = (message) => console.log(`[check-me-strip] ${message}`);

function writeBaseline(files) {
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => a.localeCompare(b)));
  const body = {
    version: 1,
    note: "只许下调：node scripts/check-me-strip.mjs --lower",
    files: sorted,
  };
  fs.writeFileSync(path.join(ROOT, STRIP_BASELINE), `${JSON.stringify(body, null, 2)}\n`);
}

function main() {
  const list = parseStripList(fs.readFileSync(path.join(ROOT, STRIP_LIST), "utf8"));
  const { files, byTarget } = scanStripRefs(ROOT, list);
  const baseline = readBaseline(ROOT);
  const total = Object.values(files).reduce((a, b) => a + b, 0);

  if (args.has("--init")) {
    if (baseline) {
      console.error(`[check-me-strip] ${STRIP_BASELINE} 已存在，只能 --lower`);
      process.exit(1);
    }
    writeBaseline(files);
    info(`已生成基线：${Object.keys(files).length} 个文件，${total} 处引用`);
    return;
  }
  if (args.has("--report")) {
    for (const [target, count] of Object.entries(byTarget).sort((a, b) => b[1] - a[1]))
      console.log(`${String(count).padStart(5)}  ${target}`);
    info(`合计 ${Object.keys(files).length} 个文件，${total} 处引用`);
  }
  if (args.has("--lower") && baseline) {
    const { increased } = compareBaseline(files, baseline);
    if (increased.length) {
      console.error("[check-me-strip] 有文件的引用变多，先改掉再下调基线");
    } else {
      const lowered = Object.fromEntries(
        Object.entries(baseline)
          .map(([file, allowed]) => [file, Math.min(allowed, files[file] ?? 0)])
          .filter(([, count]) => count > 0),
      );
      writeBaseline(lowered);
      info(`基线已下调到 ${Object.keys(lowered).length} 个文件`);
    }
  }

  const failures = meStripFailures(ROOT);
  if (baseline) {
    const { decreased } = compareBaseline(files, baseline);
    if (decreased.length && !args.has("--lower"))
      info(`${decreased.length} 个文件的引用已减少，可运行 --lower 下调基线`);
  }
  if (failures.length) {
    for (const message of failures) console.error(`[check-me-strip] FAIL: ${message}`);
    process.exit(1);
  }
  info(`OK（登记点之外现存 ${total} 处引用，未超基线）`);
}

main();
