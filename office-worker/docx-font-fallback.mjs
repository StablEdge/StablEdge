import { execFile } from "node:child_process";

import { withHiddenWindow } from "./child-process-options.mjs";
import { installedFontFace } from "./docx-fonts.mjs";
import { attr } from "./docx-xml.mjs";

/**
 * 缺字体回退栈：请求字体 → 文档 fontTable 的 altName → 系统字体替换表（FontSubstitutes / FontMapperFamilyFallback）
 * → 按字体类别取系统按字符集登记的缺省字体（FontMapper）→ 宋体。
 * 类别全部来自数据：文档 fontTable 里该字体的 charset / pitch / family，与系统 FontMapper 的登记位；
 * 不按字体名写表。另：东亚槽位上装了但不含 CJK 代码页的字体（如 Times New Roman），
 * 在其后追加系统缺省字符集的字体，CJK 字形由它画（WPS 实测这类字落到 SimSun）。
 */

const REG_ROOT = "HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion";
const REG_KEYS = { substitutes: "FontSubstitutes", mapper: "FontMapper", familyFallback: "FontMapperFamilyFallback" };
// WPS 安装根目录（取其自带的缺字体排版度量表，见 docx-layout-metrics.mjs）。
const REG_WPS_COMMON = "HKCU:\\Software\\Kingsoft\\Office\\6.0\\Common";
const REG_WPS_ROOT_VALUE = "InstallRoot";
const REG_TIMEOUT_MS = 8000;
// FontMapper 登记值：低 8 位字符集，0x8000 等宽，0x4000 衬线（TIMES NEW ROMAN / MS SERIF 带此位，ARIAL 不带）。
const MAPPER_FIXED = 0x8000;
const MAPPER_SERIF = 0x4000;
const FINAL_FALLBACK = "宋体";
/** 西文槽位（ascii / hAnsi）的 slot 名，与 docx-font-usage.mjs 一致。 */
export const LATIN_SLOT = "latin";
const CJK_NAME_RE = /[\u2E80-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\uAC00-\uD7AF]/;

const EMPTY_SYSTEM = { substitutes: [], mapper: [], defaultCharset: null, familyFallback: [], layoutAppRoot: null };
let systemPromise = null;

function readRegistry() {
  const keys = Object.entries(REG_KEYS)
    .map(([id, key]) => `'${id}'='${REG_ROOT}\\${key}'`)
    .join(";");
  const script = [
    "[Console]::OutputEncoding=[Text.Encoding]::UTF8",
    `$keys=[ordered]@{${keys}}`,
    "$out=@{}",
    "foreach($id in $keys.Keys){$item=Get-Item -LiteralPath $keys[$id] -ErrorAction SilentlyContinue;" +
      "$out[$id]=@(if($item){foreach($n in $item.Property){,@($n,[string]$item.GetValue($n))}})}",
    `$wps=Get-Item -LiteralPath '${REG_WPS_COMMON}' -ErrorAction SilentlyContinue`,
    `$out['layoutAppRoot']=if($wps){[string]$wps.GetValue('${REG_WPS_ROOT_VALUE}')}else{''}`,
    "$out|ConvertTo-Json -Depth 4 -Compress",
  ].join(";");
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      withHiddenWindow({ timeout: REG_TIMEOUT_MS, encoding: "utf8" }),
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          resolve(JSON.parse(stdout));
        } catch {
          resolve(null);
        }
      },
    );
  });
}

function pairsOf(raw) {
  if (!Array.isArray(raw)) return [];
  return raw.filter((p) => Array.isArray(p) && p.length === 2).map(([k, v]) => [String(k), String(v)]);
}

/** 把注册表原始值整理成回退用的结构（导出供单测直接构造）。 */
export function systemFontMapFrom(raw) {
  if (!raw) return EMPTY_SYSTEM;
  // 替换表的键 / 值可能带 ",字符集" 后缀（如 "Arial CYR,204"）：只取字体名。
  const stripCharset = (name) => name.replace(/,\d+$/, "").trim();
  const substitutes = pairsOf(raw.substitutes).map(([k, v]) => [stripCharset(k), stripCharset(v)]);
  const familyFallback = pairsOf(raw.familyFallback);
  let defaultCharset = null;
  const mapper = [];
  for (const [name, value] of pairsOf(raw.mapper)) {
    const bits = Number(value);
    if (!Number.isFinite(bits)) continue;
    if (name.toUpperCase() === "DEFAULT") defaultCharset = bits & 0xff;
    else if (!name.startsWith("@")) {
      mapper.push({ name, charset: bits & 0xff, fixed: (bits & MAPPER_FIXED) !== 0, serif: (bits & MAPPER_SERIF) !== 0 });
    }
  }
  const layoutAppRoot = typeof raw.layoutAppRoot === "string" && raw.layoutAppRoot.trim() ? raw.layoutAppRoot.trim() : null;
  return { substitutes, mapper, defaultCharset, familyFallback, layoutAppRoot };
}

/** 系统字体映射（仅 Windows；进程内缓存，读不到时为空表，回退只剩最后的宋体）。 */
export function systemFontMap() {
  if (!systemPromise) {
    systemPromise = process.platform === "win32" ? readRegistry().then(systemFontMapFrom) : Promise.resolve(EMPTY_SYSTEM);
  }
  return systemPromise;
}

/**
 * fontTable.xml → 小写字体名 → { charset, pitch, family, altName }（字符集为十六进制 w:charset）。
 * altName 是文档自带的备用字体名（ECMA-376 17.8.3.1：主名找不到时用它定位字体）。
 */
export function parseFontTable(xml) {
  const table = new Map();
  for (const m of String(xml).matchAll(/<w:font\b([^>]*)>([\s\S]*?)<\/w:font>/g)) {
    const name = attr(m[1], "name");
    if (!name) continue;
    const val = (tag) => attr(m[2].match(new RegExp(`<w:${tag}\\b[^>]*/>`))?.[0] ?? "", "val");
    const charset = parseInt(val("charset"), 16);
    table.set(name.toLowerCase(), {
      charset: Number.isFinite(charset) ? charset : null,
      pitch: val("pitch") || null,
      family: val("family") || null,
      altName: val("altName") || null,
    });
  }
  return table;
}

/**
 * 替换表别名：键 = 目标字体某个家族名 + 后缀（FangSong_GB2312 → FangSong）时，
 * 用目标字体 name 表里的其它本地化家族名拼同样的后缀也登记一份（仿宋_GB2312 → FangSong）。
 * 别名完全由已安装字体自身的 name 表推出，不写字体名表。
 */
function substituteIndex(pairs, face) {
  const index = new Map();
  for (const [key, target] of pairs) {
    const targetFace = face(target);
    if (!targetFace) continue;
    index.set(key.toLowerCase(), targetFace.family);
    for (const family of targetFace.families) {
      if (!key.toLowerCase().startsWith(family.toLowerCase())) continue;
      const suffix = key.slice(family.length);
      if (!suffix) continue;
      for (const other of targetFace.families) {
        const alias = `${other}${suffix}`.toLowerCase();
        if (!index.has(alias)) index.set(alias, targetFace.family);
      }
    }
  }
  return index;
}

/** 字体类别（数据推得）：字符集 + 是否等宽 + 是否衬线；都可能未知（null）。 */
function categoryOf(name, slot, entry, system) {
  let charset = entry?.charset ?? null;
  // fontTable 没登记字符集：东亚槽位按系统缺省字符集；西文槽位一律按西文（ANSI=0），名字含 CJK 字也一样
  // （bb1～bb5 WPS 实测：不存在的字体乙 / STSong / PingFang SC 等，西文都落到 Arial、汉字落到 SimSun）；
  // 复杂文种槽位名字含 CJK 字时按系统缺省字符集，否则按西文。
  if (charset === null) {
    const eastAsian = slot === "eastAsia" || (slot !== LATIN_SLOT && CJK_NAME_RE.test(name));
    charset = eastAsian ? system.defaultCharset : 0;
  }
  const fixed = entry?.pitch === "fixed" || entry?.family === "modern" ? true : entry?.pitch === "variable" ? false : null;
  const serif = entry?.family === "roman" ? true : entry?.family === "swiss" ? false : null;
  return { charset, fixed, serif };
}

/** FontMapper 里与类别最接近、且已安装的登记字体（字符集必须相同；等宽 / 衬线位逐项比较）。 */
function mapperPick(category, system, face) {
  let best = null;
  let bestScore = -1;
  for (const item of system.mapper) {
    if (item.charset !== category.charset) continue;
    const installed = face(item.name);
    if (!installed) continue;
    // 类别未知时优先不带等宽位的登记（即该字符集的普通缺省字体 SimSun，而不是等宽的 NSimSun），
    // 再优先不带衬线位的（西文即 Arial：bb1～bb5 WPS 实测未知字体的西文都是 Arial，不靠注册表的枚举顺序）。
    const score =
      (category.fixed === null || category.fixed === item.fixed ? 2 : 0) +
      (category.serif === null || category.serif === item.serif ? 1 : 0) +
      (category.fixed === null && !item.fixed ? 0.5 : 0) +
      (category.serif === null && !item.serif ? 0.25 : 0);
    if (score > bestScore) {
      best = installed.family;
      bestScore = score;
    }
  }
  return best;
}

/**
 * 回退解析器：resolve(name, slot) → 该字体名后面要追加的已安装字体（CSS 栈从请求名起依次往后）。
 * slot：eastAsia / latin / cs。options.face 可注入字体查询（单测用），缺省查系统字体索引。
 */
export function createFontFallback(system, fontTable, options = {}) {
  const face = options.face ?? installedFontFace;
  const substitutes = substituteIndex(system.substitutes, face);
  const familyFallback = new Map(system.familyFallback.map(([k, v]) => [k.toLowerCase(), v]));
  const cache = new Map();
  return function resolve(name, slot) {
    const cacheKey = `${slot}\u0000${name}`;
    if (cache.has(cacheKey)) return cache.get(cacheKey);
    const out = [];
    const push = (candidate) => {
      const found = candidate ? face(candidate) : null;
      if (found && !out.includes(found.family) && found.family.toLowerCase() !== name.toLowerCase()) {
        out.push(found.family);
      }
    };
    const requested = face(name);
    const entry = fontTable.get(name.toLowerCase());
    const category = categoryOf(name, slot, entry, system);
    if (requested) {
      if (slot === "eastAsia" && !requested.cjk) push(mapperPick({ charset: system.defaultCharset, fixed: null, serif: null }, system, face));
    } else {
      push(substitutes.get(name.toLowerCase()));
      push(familyFallback.get(name.toLowerCase()));
      // altName 排在系统替换表之后：WPS 实测 仿宋_GB2312（altName=黑体 / 宋体）仍落到替换表的 FangSong。
      push(entry?.altName);
      push(mapperPick(category, system, face));
      push(FINAL_FALLBACK);
    }
    cache.set(cacheKey, out);
    return out;
  };
}
