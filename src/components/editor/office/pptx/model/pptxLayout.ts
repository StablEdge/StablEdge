/**
 * 占位符样式 / 几何继承（slide → slideLayout → slideMaster）。
 *
 * 真实 PPT 的占位符（标题/正文）run 上常无 `sz`/`a:latin`，字号·字体·颜色继承自
 * master 的 `p:txStyles`（titleStyle/bodyStyle/otherStyle 按段落 level）；几何亦常
 * 继承自 layout/master 占位符。不解析这条链，渲染字号会全塌成默认值、字体也不对。
 *
 * 纯解析（JSZip 读相关 part），产出一个对 pptxModel 透明的继承解析器。
 */
import type JSZip from "jszip";
import type { PptxAlign } from "../constants";
import { colorFromContainer, resolveTypeface, type PptxTheme } from "./pptxTheme";
import {
  parseParagraphMetrics,
  parseShadow,
  type PptxParagraphMetrics,
  type PptxShadow,
} from "./pptxOoxmlStyle";

const REL_SLIDE_LAYOUT = "/slideLayout";
const REL_SLIDE_MASTER = "/slideMaster";
const MAX_LEVEL = 9;

/** 占位符继承出的样式（已就 theme 解析；null = 该层未指定。 */
export interface InheritedStyle {
  fontSizeHpt: number | null;
  fontFamily: string | null;
  colorHex: string | null;
  bold: boolean | null;
  italic: boolean | null;
  align: PptxAlign | null;
  shadow: PptxShadow | null;
  bullet: boolean | null;
  bulletColorHex: string | null;
  metrics: PptxParagraphMetrics | null;
}

interface Geometry {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

type StyleBucket = "title" | "body" | "other";

/** 占位符继承解析器：按占位符类型 + 段落 level 给出样式 / 几何。 */
export interface PlaceholderResolver {
  styleFor(phType: string | null, phIdx: string | null, level: number): InheritedStyle | null;
  geometryFor(phType: string | null, phIdx: string | null): Geometry | null;
}

function bucketFor(phType: string | null): StyleBucket {
  if (phType === "title" || phType === "ctrTitle") return "title";
  if (phType === null || phType === "" || phType === "body" || phType === "subTitle") return "body";
  return "other";
}

function intAttr(el: Element | null, attr: string): number | null {
  const raw = el?.getAttribute(attr);
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

function boolAttr(el: Element | null, attr: string): boolean | null {
  const raw = el?.getAttribute(attr);
  return raw === null || raw === undefined ? null : raw === "1";
}

function alignAttr(el: Element | null): PptxAlign | null {
  const raw = el?.getAttribute("algn");
  return raw === "ctr" || raw === "r" || raw === "just" || raw === "l" ? raw : null;
}

function firstByTag(parent: Element, tag: string): Element | null {
  return parent.getElementsByTagName(tag).item(0);
}

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, "application/xml");
}

/** 解析单个 `a:lvlNpPr` 为 InheritedStyle。 */
function parseLevel(lvlPr: Element | null, theme: PptxTheme): InheritedStyle | null {
  if (!lvlPr) return null;
  const defRPr = firstByTag(lvlPr, "a:defRPr");
  const latin = defRPr ? firstByTag(defRPr, "a:latin") : null;
  return {
    fontSizeHpt: intAttr(defRPr, "sz"),
    fontFamily: resolveTypeface(latin?.getAttribute("typeface") ?? null, theme),
    colorHex: colorFromContainer(defRPr ? firstByTag(defRPr, "a:solidFill") : null, theme),
    bold: boolAttr(defRPr, "b"),
    italic: boolAttr(defRPr, "i"),
    align: alignAttr(lvlPr),
    shadow: parseShadow(defRPr ? firstByTag(defRPr, "a:effectLst") : null, theme),
    bullet: firstByTag(lvlPr, "a:buChar") !== null ? true : null,
    bulletColorHex: colorFromContainer(firstByTag(lvlPr, "a:buClr"), theme),
    metrics: parseParagraphMetrics(lvlPr),
  };
}

/** 解析某个 *Style 元素（titleStyle/bodyStyle/otherStyle）为各 level 的样式数组。 */
function parseStyleBucket(styleEl: Element | null, theme: PptxTheme): (InheritedStyle | null)[] {
  const levels: (InheritedStyle | null)[] = [];
  if (!styleEl) return levels;
  for (let lvl = 1; lvl <= MAX_LEVEL; lvl += 1) {
    levels[lvl - 1] = parseLevel(firstByTag(styleEl, `a:lvl${lvl}pPr`), theme);
  }
  return levels;
}

/** 从 spTree 收集占位符几何，分别按 idx / type 建索引。 */
function collectGeometry(
  doc: Document,
  byIdx: Map<string, Geometry>,
  byType: Map<string, Geometry>,
) {
  const sps = doc.getElementsByTagName("p:sp");
  for (let i = 0; i < sps.length; i += 1) {
    const sp = sps.item(i);
    if (!sp) continue;
    const ph = firstByTag(sp, "p:ph");
    if (!ph) continue;
    const off = firstByTag(sp, "a:off");
    const ext = firstByTag(sp, "a:ext");
    const x = intAttr(off, "x");
    const y = intAttr(off, "y");
    const cx = intAttr(ext, "cx");
    const cy = intAttr(ext, "cy");
    if (x === null || y === null || cx === null || cy === null) continue;
    const geom: Geometry = { x, y, cx, cy };
    const idx = ph.getAttribute("idx");
    const type = ph.getAttribute("type") ?? "body";
    if (idx !== null && !byIdx.has(idx)) byIdx.set(idx, geom);
    if (!byType.has(type)) byType.set(type, geom);
  }
}

function collectPlaceholderStyles(
  doc: Document,
  byIdx: Map<string, (InheritedStyle | null)[]>,
  byType: Map<string, (InheritedStyle | null)[]>,
  theme: PptxTheme,
) {
  const sps = doc.getElementsByTagName("p:sp");
  for (let i = 0; i < sps.length; i += 1) {
    const sp = sps.item(i);
    if (!sp) continue;
    const ph = firstByTag(sp, "p:ph");
    const lstStyle = firstByTag(sp, "a:lstStyle");
    if (!ph || !lstStyle) continue;
    const levels = parseStyleBucket(lstStyle, theme);
    const idx = ph.getAttribute("idx");
    const type = ph.getAttribute("type") ?? "body";
    if (idx !== null && !byIdx.has(idx)) byIdx.set(idx, levels);
    if (!byType.has(type)) byType.set(type, levels);
  }
}

function relTarget(relsXml: string, typeSuffix: string, baseDir: string): string | null {
  const doc = parseXml(relsXml);
  const rels = doc.getElementsByTagName("Relationship");
  for (let i = 0; i < rels.length; i += 1) {
    const rel = rels.item(i);
    if (rel?.getAttribute("Type")?.endsWith(typeSuffix)) {
      return normalizePath(baseDir, rel.getAttribute("Target") ?? "");
    }
  }
  return null;
}

/** 解析相对 part 路径（处理 `../`）。 */
function normalizePath(baseDir: string, target: string): string {
  const parts = `${baseDir}/${target}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "..") out.pop();
    else if (p !== "." && p !== "") out.push(p);
  }
  return out.join("/");
}

function relsPathOf(partName: string): string {
  const slash = partName.lastIndexOf("/");
  return `${partName.slice(0, slash)}/_rels/${partName.slice(slash + 1)}.rels`;
}

function dirOf(partName: string): string {
  return partName.slice(0, partName.lastIndexOf("/"));
}

async function read(zip: JSZip, name: string | null): Promise<string | undefined> {
  return name ? zip.file(name)?.async("string") : undefined;
}

/**
 * 构建某张幻灯片的占位符继承解析器。任一 part 缺失则相应继承返回 null（优雅回退）。
 */
export async function buildPlaceholderResolver(
  zip: JSZip,
  slidePart: string,
  theme: PptxTheme,
): Promise<PlaceholderResolver> {
  const styles: Record<StyleBucket, (InheritedStyle | null)[]> = { title: [], body: [], other: [] };
  const geomByIdx = new Map<string, Geometry>();
  const geomByType = new Map<string, Geometry>();
  const styleByIdx = new Map<string, (InheritedStyle | null)[]>();
  const styleByType = new Map<string, (InheritedStyle | null)[]>();

  const slideRels = await read(zip, relsPathOf(slidePart));
  const layoutPart = slideRels ? relTarget(slideRels, REL_SLIDE_LAYOUT, dirOf(slidePart)) : null;

  if (layoutPart) {
    const layoutXml = await read(zip, layoutPart);
    if (layoutXml) {
      const layoutDoc = parseXml(layoutXml);
      collectGeometry(layoutDoc, geomByIdx, geomByType);
      collectPlaceholderStyles(layoutDoc, styleByIdx, styleByType, theme);
    }

    const layoutRels = await read(zip, relsPathOf(layoutPart));
    const masterPart = layoutRels
      ? relTarget(layoutRels, REL_SLIDE_MASTER, dirOf(layoutPart))
      : null;
    const masterXml = await read(zip, masterPart);
    if (masterXml) {
      const doc = parseXml(masterXml);
      styles.title = parseStyleBucket(doc.getElementsByTagName("p:titleStyle").item(0), theme);
      styles.body = parseStyleBucket(doc.getElementsByTagName("p:bodyStyle").item(0), theme);
      styles.other = parseStyleBucket(doc.getElementsByTagName("p:otherStyle").item(0), theme);
      collectGeometry(doc, geomByIdx, geomByType);
      collectPlaceholderStyles(doc, styleByIdx, styleByType, theme);
    }
  }

  return {
    styleFor(phType, phIdx, level) {
      const bucket = styles[bucketFor(phType)];
      const type = phType ?? "body";
      const byIdx = phIdx === null ? undefined : styleByIdx.get(phIdx);
      const byType = styleByType.get(type);
      return (
        byIdx?.[level] ??
        byIdx?.[0] ??
        byType?.[level] ??
        byType?.[0] ??
        bucket[level] ??
        bucket[0] ??
        null
      );
    },
    geometryFor(phType, phIdx) {
      if (phIdx !== null && geomByIdx.has(phIdx)) return geomByIdx.get(phIdx) ?? null;
      const type = phType ?? "body";
      return geomByType.get(type) ?? null;
    },
  };
}
