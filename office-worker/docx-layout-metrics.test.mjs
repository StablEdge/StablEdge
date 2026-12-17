import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { layoutMetricsTable, parseMeasureFonts, WPS_MEASURE_FONTS_PATH } from "./docx-layout-metrics.mjs";

const RECORD_BYTES = 60;

function lengthPrefixed(text) {
  const body = Buffer.from(text, "utf8");
  const head = Buffer.alloc(2);
  head.writeUInt16LE(body.length);
  return Buffer.concat([head, body]);
}

/** 按 WPS measureFonts.bin 的结构造一份小表：名对段 + 度量名段 + 记录段。 */
function buildTable(pairs, records) {
  const pairBuf = Buffer.concat(pairs.flat().map(lengthPrefixed));
  const nameBuf = Buffer.concat(records.map((r) => lengthPrefixed(`${r.name}_Regular`)));
  const recordBuf = Buffer.alloc(records.length * RECORD_BYTES);
  records.forEach((r, i) => {
    const fields = [128, 400, 11, 64, r.typoA, r.typoD, r.gap, r.winA, r.winD, 128, 16, 128, 128, r.em];
    fields.forEach((v, k) => recordBuf.writeInt16LE(v, i * RECORD_BYTES + k * 2));
  });
  const headerBytes = 28;
  const pairOffset = headerBytes;
  const nameOffset = pairOffset + pairBuf.length;
  const recordOffset = nameOffset + nameBuf.length;
  const header = Buffer.alloc(headerBytes);
  [headerBytes, 0, pairOffset, pairs.length, nameOffset, recordOffset, records.length].forEach((v, i) =>
    header.writeUInt32LE(v, i * 4),
  );
  return Buffer.concat([header, pairBuf, nameBuf, recordBuf]);
}

const SAMPLE = buildTable(
  [["Fang Z", "某仿宋_GBK"]],
  [
    { name: "某仿宋_GBK", typoA: 221, typoD: -64, gap: 24, winA: 221, winD: 64, em: 256 },
    { name: "Latin Z", typoA: 1536, typoD: -512, gap: 452, winA: 1950, winD: 550, em: 2048 },
  ],
);

describe("WPS 缺字体排版度量表", () => {
  it("按度量名段的字体名建索引（去掉 _Regular，大小写不敏感），字段映射到系统字体度量形状", () => {
    const table = parseMeasureFonts(SAMPLE);
    expect(table.get("某仿宋_gbk")).toEqual({
      unitsPerEm: 256,
      hheaAscent: 221,
      hheaDescent: -64,
      lineGap: 24,
      winAscent: 221,
      winDescent: 64,
      hasCjkName: true,
    });
    expect(table.get("latin z")).toMatchObject({ unitsPerEm: 2048, winAscent: 1950, hasCjkName: false });
  });

  it("名对段里的英文别名不进索引（WPS 实测按别名请求时不用表内度量）", () => {
    expect(parseMeasureFonts(SAMPLE).has("fang z")).toBe(false);
  });

  it("结构不符或截断时返回空表", () => {
    expect(parseMeasureFonts(Buffer.alloc(8)).size).toBe(0);
    expect(parseMeasureFonts(SAMPLE.subarray(0, SAMPLE.length - 10)).size).toBe(0);
    expect(parseMeasureFonts(null).size).toBe(0);
  });

  it("开关关闭时不读度量表（与没装 WPS 相同），打开时按安装根目录读", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "wps-root-"));
    try {
      const file = path.join(root, ...WPS_MEASURE_FONTS_PATH);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, SAMPLE);
      expect(layoutMetricsTable(root, false).size).toBe(0);
      expect(layoutMetricsTable(root, true).size).toBe(2);
      // 缓存不跨开关：已读过也不会在关闭时交出表内度量。
      expect(layoutMetricsTable(root, false).size).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("没有 WPS 安装目录或文件读不到时为空表", () => {
    expect(layoutMetricsTable(null).size).toBe(0);
    expect(layoutMetricsTable("Z:\\不存在的目录\\WPS").size).toBe(0);
  });
});
