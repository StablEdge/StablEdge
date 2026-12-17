import fs from "node:fs";
import path from "node:path";

/**
 * 缺字体的“排版度量”：WPS 安装目录自带一份常用中文字体的度量表（measureFonts.bin），
 * 文档请求的字体本机没装时，WPS 用表里的度量算行高（字形另由替换字体画）。
 * 实测（q2_font_fallback，无网格单倍）：方正小标宋简体 / 方正仿宋_GBK / 华文中宋 × 16/12pt 的 WPS 行距
 * 24.39/18.30、23.19/17.36、23.68/17.76，与表内 (winAscent+winDescent)/em×1.3×字号 的预测相差 ≤0.04pt；
 * 英文别名 FZXiaoBiaoSong-B05S（表里与 方正小标宋简体 成对）却按回退字体排（20.74 = 16×1.0×1.3），
 * 所以只按度量名段里的名字查，不展开名对别名。
 * 表来自本机已安装的 WPS（系统数据），不在代码里写字体名；读不到时返回空表，调用方照旧用回退字体的度量。
 *
 * 文件结构（小端）：头 7×u32 = [头长, 保留, 名对段偏移, 名对数, 度量名段偏移, 记录段偏移, 记录数]；
 * 名对段：英文名 / 本地化名交替（u16 长度前缀 UTF-8）；度量名段：“字体名_Regular”；
 * 记录段：每字体 60 字节，前 14 个 i16 依次为 xAvgCharWidth、weight、…、
 * [4] typoAscender、[5] typoDescender、[6] typoLineGap、[7] winAscent、[8] winDescent、…、[13] unitsPerEm
 * （与已安装的 等线 / Calibri Light / Microsoft YaHei UI 的 OS/2 表逐项核对一致）。
 */

const HEADER_U32 = 7;
const RECORD_BYTES = 60;
const FIELD = { typoAscender: 4, typoDescender: 5, typoLineGap: 6, winAscent: 7, winDescent: 8, unitsPerEm: 13 };
const STYLE_SUFFIX_RE = /_Regular$/;
const CJK_NAME_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF]/;
/**
 * 是否读取本机 WPS 安装目录里的度量表（运行时读第三方软件的私有文件；用户 11-12 定：对外发版也默认开）。
 * 关闭时不碰该文件，缺字体只查自有实测表（docx-layout-metrics-data.mjs，另有开关），再没有就按回退字体的度量算行高。
 */
export const WPS_LAYOUT_METRICS_ENABLED = true;
/** WPS 安装根目录下度量表的相对位置。 */
export const WPS_MEASURE_FONTS_PATH = ["office6", "mui", "default", "resource", "measureFonts", "measureFonts.bin"];

function readString(buf, offset) {
  if (offset + 2 > buf.length) return null;
  const len = buf.readUInt16LE(offset);
  const end = offset + 2 + len;
  if (end > buf.length) return null;
  return { text: buf.toString("utf8", offset + 2, end), next: end };
}

function readStrings(buf, offset, count) {
  const out = [];
  let cursor = offset;
  for (let i = 0; i < count; i += 1) {
    const item = readString(buf, cursor);
    if (!item) return null;
    out.push(item.text);
    cursor = item.next;
  }
  return out;
}

/** 解析度量表 → 小写字体名 → 与系统字体同形的度量；结构不符时返回空表。 */
export function parseMeasureFonts(buf) {
  const table = new Map();
  if (!buf || buf.length < HEADER_U32 * 4) return table;
  const [, , , , nameOffset, recordOffset, recordCount] = Array.from({ length: HEADER_U32 }, (_, i) =>
    buf.readUInt32LE(i * 4),
  );
  if (recordOffset + recordCount * RECORD_BYTES > buf.length) return table;
  const names = readStrings(buf, nameOffset, recordCount);
  if (!names) return table;
  names.forEach((raw, index) => {
    const name = raw.replace(STYLE_SUFFIX_RE, "");
    const base = recordOffset + index * RECORD_BYTES;
    const field = (key) => buf.readInt16LE(base + FIELD[key] * 2);
    const unitsPerEm = field("unitsPerEm");
    if (unitsPerEm <= 0) return;
    const metrics = {
      unitsPerEm,
      // 表里没有 hhea，西文行高用 OS/2 typo 值代替（缺字体时的近似）。
      hheaAscent: field("typoAscender"),
      hheaDescent: field("typoDescender"),
      lineGap: field("typoLineGap"),
      winAscent: field("winAscent"),
      winDescent: field("winDescent"),
      hasCjkName: CJK_NAME_RE.test(name),
    };
    if (!table.has(name.toLowerCase())) table.set(name.toLowerCase(), metrics);
  });
  return table;
}

const cache = new Map();

/**
 * 按 WPS 安装根目录读取度量表（进程内缓存）；开关关闭、根目录为空或文件读不到时为空表。
 * enabled 只供测试覆盖，运行时一律用 WPS_LAYOUT_METRICS_ENABLED。
 */
export function layoutMetricsTable(appRoot, enabled = WPS_LAYOUT_METRICS_ENABLED) {
  if (!enabled) return new Map();
  const key = appRoot ?? "";
  if (cache.has(key)) return cache.get(key);
  let table = new Map();
  if (appRoot) {
    try {
      table = parseMeasureFonts(fs.readFileSync(path.join(appRoot, ...WPS_MEASURE_FONTS_PATH)));
    } catch {
      table = new Map();
    }
  }
  cache.set(key, table);
  return table;
}
