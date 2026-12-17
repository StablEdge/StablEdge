import type { XlsxCanvasPalette } from "../canvas/canvasPalette";
import {
  XLSX_FORCED_ACTIVE_BORDER_PX,
  XLSX_DARK_SCHEME_QUERY,
  XLSX_FORCED_COLORS_QUERY,
  XLSX_SYSTEM_COLOR,
  type XlsxSystemColorKeyword,
} from "./constants";

/**
 * 系统高对比模式（Windows「对比度主题」，CSS `forced-colors: active`）下的画布配色。
 * 画布不受浏览器强制配色影响，所以要自己读系统色：用一个探针元素把关键字（Canvas、Highlight…）解析成实际 rgb。
 * 字段和批 1 的 XlsxCanvasPalette 一一对应（末尾有编译期校验）。批 1 接法见 gridBridge.ts 第 3 条：
 * readCanvasPalette() 先问 readForcedCanvasPalette()，非 null 就直接返回；refreshPalette() 订阅 subscribeForcedColors()。
 */

export type XlsxSystemColors = Record<XlsxSystemColorKeyword, string>;

/** 高对比下各绘制角色用的颜色，以及哪些文件自带的装饰不画（照 Excel 高对比的行为）。 */
export type XlsxForcedPalette = {
  background: string;
  text: string;
  gridline: string;
  headerGridline: string;
  headerBackground: string;
  headerText: string;
  headerSelectedBackground: string;
  headerSelectedText: string;
  selectionFill: string;
  selectionText: string;
  activeBorder: string;
  activeBorderPx: number;
  fillHandle: string;
  marquee: string;
  /** 公式引用框：系统色只有这几种，按顺序循环 */
  refColors: string[];
  objectHandle: string;
  /** 文件里的填充色、条件格式底色、数据条不画 */
  drawCellFills: false;
  drawDataBars: false;
};

export type XlsxMediaQueryLike = {
  matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
  removeEventListener(type: "change", listener: () => void): void;
};
export type XlsxMatchMedia = (query: string) => XlsxMediaQueryLike;

export function isForcedColorsActive(matchMedia: XlsxMatchMedia | undefined): boolean {
  return matchMedia?.(XLSX_FORCED_COLORS_QUERY).matches ?? false;
}

/** 系统对比度主题切换时回调；返回取消订阅函数。 */
export function watchForcedColors(
  matchMedia: XlsxMatchMedia | undefined,
  onChange: (active: boolean) => void,
): () => void {
  const query = matchMedia?.(XLSX_FORCED_COLORS_QUERY);
  if (!query) return () => undefined;
  const listener = () => onChange(query.matches);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** 用探针元素把系统色关键字解析成浏览器算出的颜色字符串。探针用完即移除。 */
export function resolveSystemColors(doc: Document): XlsxSystemColors {
  const probe = doc.createElement("span");
  probe.setAttribute("aria-hidden", "true");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  doc.body.appendChild(probe);
  try {
    const view = doc.defaultView;
    const read = (keyword: XlsxSystemColorKeyword): string => {
      probe.style.color = keyword;
      return view?.getComputedStyle(probe).color || keyword;
    };
    return readSystemColors(read);
  } finally {
    probe.remove();
  }
}

/** 逐个关键字取色；resolve 拿不到时原样用关键字（canvas 的 fillStyle 也认系统色关键字）。 */
export function readSystemColors(
  resolve: (keyword: XlsxSystemColorKeyword) => string,
): XlsxSystemColors {
  const out = {} as XlsxSystemColors;
  for (const keyword of Object.values(XLSX_SYSTEM_COLOR)) {
    out[keyword] = resolve(keyword) || keyword;
  }
  return out;
}

export function forcedPalette(sys: XlsxSystemColors): XlsxForcedPalette {
  const c = XLSX_SYSTEM_COLOR;
  return {
    background: sys[c.CANVAS],
    text: sys[c.CANVAS_TEXT],
    gridline: sys[c.GRAY_TEXT],
    headerGridline: sys[c.GRAY_TEXT],
    headerBackground: sys[c.BUTTON_FACE],
    headerText: sys[c.BUTTON_TEXT],
    headerSelectedBackground: sys[c.HIGHLIGHT],
    headerSelectedText: sys[c.HIGHLIGHT_TEXT],
    selectionFill: sys[c.HIGHLIGHT],
    selectionText: sys[c.HIGHLIGHT_TEXT],
    activeBorder: sys[c.HIGHLIGHT],
    activeBorderPx: XLSX_FORCED_ACTIVE_BORDER_PX,
    fillHandle: sys[c.HIGHLIGHT],
    marquee: sys[c.CANVAS_TEXT],
    refColors: [sys[c.HIGHLIGHT], sys[c.LINK_TEXT], sys[c.CANVAS_TEXT]],
    objectHandle: sys[c.HIGHLIGHT],
    drawCellFills: false,
    drawDataBars: false,
  };
}

/** 编译期校验：高对比配色表能直接当批 1 的画布配色返回，字段对不上时这里报错。 */
const asCanvasPalette = (palette: XlsxForcedPalette): XlsxCanvasPalette => palette;

type XlsxPaletteHost = { document: Document; matchMedia?: XlsxMatchMedia };

/** 系统色解析要挂探针、读计算样式，结果缓存到对比度主题切换为止。 */
let cached: XlsxCanvasPalette | null = null;

function defaultHost(): XlsxPaletteHost | undefined {
  return typeof window === "undefined" ? undefined : window;
}

/**
 * 批 1 的 readCanvasPalette() 第一步调用：系统高对比时返回系统色配色表，否则返回 null（照常读主题）。
 * 没有 window / matchMedia 的环境（测试、SSR）一律 null。
 */
export function readForcedCanvasPalette(
  host: XlsxPaletteHost | undefined = defaultHost(),
): XlsxCanvasPalette | null {
  if (!host || !isForcedColorsActive(host.matchMedia?.bind(host))) return null;
  cached ??= asCanvasPalette(forcedPalette(resolveSystemColors(host.document)));
  return cached;
}

/**
 * 批 1 的 refreshPalette() 入口订阅这里：系统对比度主题开关时先清缓存再回调。
 * 在两套对比度主题之间切换时 forced-colors 一直为 active、不会触发 change，
 * 但深浅会变，所以同时订阅 prefers-color-scheme。返回取消订阅函数。
 */
export function subscribeForcedColors(
  onChange: () => void,
  host: XlsxPaletteHost | undefined = defaultHost(),
): () => void {
  const listener = () => {
    cached = null;
    onChange();
  };
  const queries = [XLSX_FORCED_COLORS_QUERY, XLSX_DARK_SCHEME_QUERY].flatMap((q) => {
    const mq = host?.matchMedia?.call(host, q);
    return mq ? [mq] : [];
  });
  for (const mq of queries) mq.addEventListener("change", listener);
  return () => {
    for (const mq of queries) mq.removeEventListener("change", listener);
  };
}
