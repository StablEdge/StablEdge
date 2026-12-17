import fs from "node:fs";
import path from "node:path";
import os from "node:os";

/**
 * 系统字体度量解析（sfnt：ttf/ttc/otf）。
 * Word/WPS 的行高不是浏览器的 line-height:normal，而是按 GDI 字体度量计算：
 * - 西文行：((usWinAscent+usWinDescent) + 外部行距) / unitsPerEm × 字号；
 * - 中文行：(usWinAscent+usWinDescent) / unitsPerEm × 字号 × 东亚系数（由前端应用）。
 * 这里只负责从真实字体文件读出原始度量并按字体名（含本地化中文名）建索引，
 * 不做任何面向特定文档的取值。
 */

function u16(buf, off) {
  return buf.readUInt16BE(off);
}
function i16(buf, off) {
  return buf.readInt16BE(off);
}
function u32(buf, off) {
  return buf.readUInt32BE(off);
}

function utf16beToString(buf, start, len) {
  const out = [];
  for (let i = 0; i + 1 < len; i += 2) out.push(String.fromCharCode(buf.readUInt16BE(start + i)));
  return out.join("");
}

const CJK_CHAR_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u3000-\u303F]/;

/** 解析单个 sfnt 字面（ttc 的一个子字体或独立 ttf/otf）。 */
function parseFontFace(buf, base) {
  if (base + 12 > buf.length) return null;
  const numTables = u16(buf, base + 4);
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const rec = base + 12 + i * 16;
    if (rec + 16 > buf.length) return null;
    tables.set(buf.toString("ascii", rec, rec + 4), { off: u32(buf, rec + 8), len: u32(buf, rec + 12) });
  }
  const head = tables.get("head");
  const hhea = tables.get("hhea");
  const os2 = tables.get("OS/2");
  const name = tables.get("name");
  if (!head || !hhea || !os2 || !name) return null;
  const unitsPerEm = u16(buf, head.off + 18);
  if (!unitsPerEm) return null;
  const metrics = {
    unitsPerEm,
    hheaAscent: i16(buf, hhea.off + 4),
    hheaDescent: i16(buf, hhea.off + 6),
    lineGap: i16(buf, hhea.off + 8),
    winAscent: u16(buf, os2.off + 74),
    winDescent: u16(buf, os2.off + 76),
    hasCjkName: false,
  };
  // name 表：family（ID1）与本地化 family（ID16），Windows(3)/Unicode(0) 平台为 UTF-16BE。
  const families = new Set();
  const count = u16(buf, name.off + 2);
  const strOff = name.off + u16(buf, name.off + 4);
  for (let i = 0; i < count; i += 1) {
    const rec = name.off + 6 + i * 12;
    const platform = u16(buf, rec);
    const nameId = u16(buf, rec + 6);
    if (nameId !== 1 && nameId !== 16) continue;
    if (platform !== 3 && platform !== 0) continue;
    const len = u16(buf, rec + 8);
    const off = u16(buf, rec + 10);
    if (strOff + off + len > buf.length) continue;
    const family = utf16beToString(buf, strOff + off, len).trim();
    if (family) families.add(family);
  }
  if (families.size === 0) return null;
  metrics.hasCjkName = [...families].some((family) => CJK_CHAR_RE.test(family));
  return { families: [...families], metrics, cjk: cjkCodePages(buf, os2), bold: isBoldFace(buf, head, os2) };
}

// OS/2 fsSelection（偏移 62）bit5 = BOLD；head.macStyle（偏移 44）bit0 = bold。两者任一置位即视为粗体字面。
const OS2_FS_SELECTION_OFFSET = 62;
const OS2_FS_SELECTION_BOLD = 1 << 5;
const HEAD_MAC_STYLE_OFFSET = 44;
const HEAD_MAC_STYLE_BOLD = 1;

function isBoldFace(buf, head, os2) {
  const fsSelection = os2.len >= OS2_FS_SELECTION_OFFSET + 2 ? u16(buf, os2.off + OS2_FS_SELECTION_OFFSET) : 0;
  const macStyle = head.len >= HEAD_MAC_STYLE_OFFSET + 2 ? u16(buf, head.off + HEAD_MAC_STYLE_OFFSET) : 0;
  return (fsSelection & OS2_FS_SELECTION_BOLD) !== 0 || (macStyle & HEAD_MAC_STYLE_BOLD) !== 0;
}

// OS/2 ulCodePageRange1（version ≥ 1）：bit17 日文 932、bit18 简中 936、bit19 韩文 949、bit20 繁中 950、bit21 韩文 Johab。
const CJK_CODEPAGE_MASK = 0b11111 << 17;

/** 字体自身声明的 CJK 代码页覆盖（不看字体名）；老版 OS/2 没有该字段时返回 false。 */
function cjkCodePages(buf, os2) {
  if (os2.len < 82 || u16(buf, os2.off) < 1) return false;
  return (u32(buf, os2.off + 78) & CJK_CODEPAGE_MASK) !== 0;
}

function parseFontFile(file) {
  let buf;
  try {
    buf = fs.readFileSync(file);
  } catch {
    return [];
  }
  if (buf.length < 12) return [];
  const bases = [];
  if (buf.toString("ascii", 0, 4) === "ttcf") {
    const num = u32(buf, 8);
    for (let i = 0; i < num && 12 + i * 4 + 4 <= buf.length; i += 1) bases.push(u32(buf, 12 + i * 4));
  } else {
    bases.push(0);
  }
  const faces = [];
  for (const base of bases) {
    try {
      const face = parseFontFace(buf, base);
      if (face) faces.push(face);
    } catch {
      // 单个子字体损坏不影响其余字体。
    }
  }
  return faces;
}

function fontDirectories() {
  if (process.platform === "win32") {
    const dirs = [path.join(process.env.SystemRoot ?? "C:\\Windows", "Fonts")];
    const localAppData = process.env.LOCALAPPDATA;
    if (localAppData) dirs.push(path.join(localAppData, "Microsoft", "Windows", "Fonts"));
    return dirs;
  }
  if (process.platform === "darwin") {
    return ["/System/Library/Fonts", "/Library/Fonts", path.join(os.homedir(), "Library", "Fonts")];
  }
  return ["/usr/share/fonts", path.join(os.homedir(), ".fonts")];
}

let cachedIndex = null;

/** 全量扫描一次系统字体，建立 小写字体名 → 度量 的索引（进程内缓存）。 */
function fontIndex() {
  if (cachedIndex) return cachedIndex;
  const index = new Map();
  // 同族是否装有粗体字面：粗体字面的 name ID1/16 与常规体同名，索引里只留先扫到的字面，故单独记。
  const boldFamilies = new Set();
  for (const dir of fontDirectories()) {
    let entries = [];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!/\.(ttf|ttc|otf)$/i.test(entry)) continue;
      for (const face of parseFontFile(path.join(dir, entry))) {
        for (const family of face.families) {
          const key = family.toLowerCase();
          if (!index.has(key)) index.set(key, face);
          if (face.bold) boldFamilies.add(key);
        }
      }
    }
  }
  // 没有粗体字面的字体（宋体 / 黑体 / 仿宋等）加粗时 Word/WPS 用合成粗体，步进与常规体不同（前端断行用）。
  for (const [key, face] of index) {
    face.metrics.hasBoldFace = face.metrics.hasBoldFace === true || boldFamilies.has(key);
  }
  cachedIndex = index;
  return index;
}

/**
 * 按字体名列表取度量（大小写不敏感，命中任一本地化名即可）。
 * 返回 { 请求名原样: 度量 }，未安装的字体不出现在结果中（前端回退 DOM 实测）。
 */
export function fontMetricsFor(names) {
  const index = fontIndex();
  const out = {};
  for (const name of names) {
    if (!name || typeof name !== "string") continue;
    if (out[name]) continue;
    const face = index.get(name.toLowerCase());
    if (face) out[name] = face.metrics;
  }
  return out;
}

/**
 * 已安装字体的信息（大小写不敏感，命中任一本地化名即可）：
 * { family: 主名（name 表第一个家族名）, families: 全部家族名, cjk: 是否声明 CJK 代码页, metrics }；未安装返回 null。
 */
export function installedFontFace(name) {
  if (!name || typeof name !== "string") return null;
  const face = fontIndex().get(name.toLowerCase());
  return face ? { family: face.families[0], families: face.families, cjk: face.cjk, metrics: face.metrics } : null;
}
