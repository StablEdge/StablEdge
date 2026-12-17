import {
  LB_DESIGN_MEASURE_PX,
  LB_EPS_PX,
  LB_MEASURE_REPEAT,
  LB_SNAP_MIN_DIFF_PX,
} from "./constants";
import { docxFontReady } from "./fontEpoch";

/** 量字的字体条件（与渲染时 run span 的计算样式一致）。 */
export interface LbFontKey {
  /** CSS font-family 值（含回退栈）。 */
  family: string;
  sizePx: number;
  bold: boolean;
  italic: boolean;
}

export interface LbMeasureRequest {
  font: LbFontKey;
  ch: string;
}

/** 量字器：返回每个请求字在浏览器里的步进（px）。 */
export type LbMeasurer = (requests: readonly LbMeasureRequest[]) => number[];

/** 字偶间距请求：同一字体下相邻的两个字。 */
export interface LbKernRequest {
  font: LbFontKey;
  pair: string;
}

/** 字偶间距量字器：返回每对字开了字偶间距后步进的变化量（px，通常 ≤ 0）。 */
export type LbKernMeasurer = (requests: readonly LbKernRequest[]) => number[];

const cache = new Map<string, number>();
const kernCache = new Map<string, number>();
/** 字体栈 | 字重 | 斜体 | 字 → 设计步进（每 1px 字号的 px 数，与字号无关）。 */
const designCache = new Map<string, number>();
/** 浏览器把步进取整到整像素的字（键同 cache）→ 按设计宽度算的步进（px）。 */
const snapped = new Map<string, number>();

const fontKeyOf = (font: LbFontKey): string =>
  `${font.family}|${font.sizePx}|${font.bold ? 1 : 0}|${font.italic ? 1 : 0}`;
const keyOf = (r: LbMeasureRequest): string => `${fontKeyOf(r.font)}|${r.ch}`;
const kernKeyOf = (r: LbKernRequest): string => `${fontKeyOf(r.font)}|${r.pair}`;
const designKeyOf = (r: LbMeasureRequest): string =>
  `${r.font.family}|${r.font.bold ? 1 : 0}|${r.font.italic ? 1 : 0}|${r.ch}`;

const isWhole = (px: number): boolean => Math.abs(px - Math.round(px)) < LB_EPS_PX;

/**
 * 浏览器是不是把这个字的步进取整了：步进是整数个像素（CSS 像素或设备像素），又和设计宽度差出量字误差以外。
 * 依据见 LB_SNAP_MIN_DIFF_PX。
 */
function isSnapped(width: number, design: number): boolean {
  if (Math.abs(width - design) <= LB_SNAP_MIN_DIFF_PX) return false;
  const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
  return isWhole(width) || isWhole(width * dpr);
}

const fontShorthand = (font: LbFontKey): string =>
  `${font.italic ? "italic" : "normal"} ${font.bold ? "700" : "400"} ${font.sizePx}px ${font.family}`;

const HOST_STYLE =
  "position:absolute;left:-100000px;top:0;visibility:hidden;pointer-events:none;white-space:pre;" +
  "font-kerning:none;font-variant-ligatures:none;letter-spacing:0;word-spacing:0;" +
  // 同一标点重复排时 Chromium 默认按字体 chws 把相邻标点压成半宽（Noto Serif SC「，」8 个平均 9.37px，单个 16.70px）。
  "text-spacing-trim:space-all";

function measureHost(): HTMLDivElement {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.style.cssText = HOST_STYLE;
  return host;
}

function fontSpan(font: LbFontKey, text: string): HTMLSpanElement {
  const span = document.createElement("span");
  span.style.fontFamily = font.family;
  span.style.fontSize = `${font.sizePx}px`;
  span.style.fontWeight = font.bold ? "700" : "400";
  span.style.fontStyle = font.italic ? "italic" : "normal";
  span.textContent = text;
  return span;
}

/**
 * 浏览器量字（B2 选定的字宽来源）：未缓存的字一次性挂到隐藏容器里、一次布局读完，结果按
 * 字体栈 | 字号 | 字重 | 斜体 | 字 缓存。用 DOM 而不用 canvas：两者逐字一致到 0.015px，但缺字回退不同
 * （拉丁字体里的全角逗号 canvas 1em、DOM 0.51em），DOM 与渲染用同一套回退。
 * 网页字体还在加载时量到的是回退字宽：本次照用但不缓存，字体就绪后由 fontEpoch 触发重排重量。
 * 同一次布局里另按大字号量一遍设计步进（每个 字体 × 字重 × 斜体 × 字 只量一次），记下被浏览器取整的字（snapped）。
 */
export const domMeasurer: LbMeasurer = (requests) => {
  const missing = new Map<string, LbMeasureRequest>();
  const provisional = new Map<string, number>();
  for (const r of requests) {
    const key = keyOf(r);
    if (!cache.has(key)) missing.set(key, r);
  }
  if (missing.size > 0 && typeof document !== "undefined") {
    const host = measureHost();
    const spans: [string, HTMLSpanElement][] = [];
    const designSpans = new Map<string, HTMLSpanElement>();
    for (const [key, r] of missing) {
      const span = fontSpan(r.font, r.ch.repeat(LB_MEASURE_REPEAT));
      host.appendChild(span);
      spans.push([key, span]);
      const designKey = designKeyOf(r);
      if (designCache.has(designKey) || designSpans.has(designKey)) continue;
      const design = fontSpan({ ...r.font, sizePx: LB_DESIGN_MEASURE_PX }, r.ch);
      host.appendChild(design);
      designSpans.set(designKey, design);
    }
    document.body.appendChild(host);
    const designs = new Map<string, number>();
    for (const [designKey, span] of designSpans) {
      designs.set(designKey, span.getBoundingClientRect().width / LB_DESIGN_MEASURE_PX);
    }
    for (const [key, span] of spans) {
      const width = span.getBoundingClientRect().width / LB_MEASURE_REPEAT;
      const r = missing.get(key)!;
      if (!docxFontReady(fontShorthand(r.font), r.ch, r.font.family)) {
        provisional.set(key, width);
        continue;
      }
      const designKey = designKeyOf(r);
      const perPx = designCache.get(designKey) ?? designs.get(designKey) ?? 0;
      designCache.set(designKey, perPx);
      cache.set(key, width);
      if (isSnapped(width, perPx * r.font.sizePx)) snapped.set(key, perPx * r.font.sizePx);
    }
    host.remove();
  }
  return requests.map((r) => {
    const key = keyOf(r);
    return cache.get(key) ?? provisional.get(key) ?? 0;
  });
};

/**
 * 浏览器量字偶间距：同一对字各排两遍（关 / 开 font-kerning），宽度差就是这对字的调整量。
 * 只排一对、不重复：重复排会把「后字 + 前字」的调整也算进去。缓存与网页字体未就绪的处理同 domMeasurer。
 */
export const domKernMeasurer: LbKernMeasurer = (requests) => {
  const missing = new Map<string, LbKernRequest>();
  const provisional = new Map<string, number>();
  for (const r of requests) {
    const key = kernKeyOf(r);
    if (!kernCache.has(key)) missing.set(key, r);
  }
  if (missing.size > 0 && typeof document !== "undefined") {
    const host = measureHost();
    const spans: [string, HTMLSpanElement, HTMLSpanElement][] = [];
    for (const [key, r] of missing) {
      const plain = fontSpan(r.font, r.pair);
      const kerned = fontSpan(r.font, r.pair);
      kerned.style.setProperty("font-kerning", "normal");
      host.append(plain, kerned);
      spans.push([key, plain, kerned]);
    }
    document.body.appendChild(host);
    for (const [key, plain, kerned] of spans) {
      const adjust = kerned.getBoundingClientRect().width - plain.getBoundingClientRect().width;
      const r = missing.get(key)!;
      if (docxFontReady(fontShorthand(r.font), r.pair, r.font.family)) kernCache.set(key, adjust);
      else provisional.set(key, adjust);
    }
    host.remove();
  }
  return requests.map((r) => {
    const key = kernKeyOf(r);
    return kernCache.get(key) ?? provisional.get(key) ?? 0;
  });
};

let activeMeasurer: LbMeasurer = domMeasurer;
let activeKernMeasurer: LbKernMeasurer = domKernMeasurer;

/**
 * 测试注入：换量字器（传 null 恢复浏览器量字）。换了量字器而没给 kern 时字偶间距一律按 0
 * （注入的字宽与浏览器量到的字偶间距不是一套数）。
 */
export function setDocxLineMeasurer(
  measurer: LbMeasurer | null,
  kern: LbKernMeasurer | null = null,
): void {
  activeMeasurer = measurer ?? domMeasurer;
  activeKernMeasurer = kern ?? (measurer ? (requests) => requests.map(() => 0) : domKernMeasurer);
}

export function measureChars(requests: readonly LbMeasureRequest[]): number[] {
  return activeMeasurer(requests);
}

/**
 * 断行用的步进：widths 是 measureChars(requests) 的结果（浏览器实际排出来的步进）；被浏览器取整到整像素的字
 * 换成设计宽度，其余原样。WPS 一律按设计宽度排（依据见 LB_SNAP_MIN_DIFF_PX）；渲染时两者的差由
 * linePlan 的 letter-spacing 补上。换了量字器（测试）或网页字体还没就绪时不换。
 */
export function layoutAdvances(
  requests: readonly LbMeasureRequest[],
  widths: readonly number[],
): readonly number[] {
  if (snapped.size === 0 || activeMeasurer !== domMeasurer) return widths;
  return requests.map((r, i) => snapped.get(keyOf(r)) ?? widths[i]!);
}

export function measureKerns(requests: readonly LbKernRequest[]): number[] {
  return requests.length > 0 ? activeKernMeasurer(requests) : [];
}
