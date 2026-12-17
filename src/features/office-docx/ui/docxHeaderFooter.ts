import type {
  DocxBlock,
  DocxHeaderFooterPart,
  DocxHeaderFooterRefs,
  DocxImage,
  DocxInspectResult,
  DocxPage,
  DocxSection,
} from "../../../generated/commands";
import {
  headerFooterPartView,
  sectionPageNumberFormat,
  type DocxHeaderFooterPartView,
} from "./docxHeaderFooterParts";
import { twipsToPx } from "./docxLayout";

/**
 * 页眉 / 页脚对版面的影响（WPS 实测 y47）：页眉 / 页脚比页边距高时挤占正文区——
 *   正文区顶 = max(上边距, 页眉距边界 + 页眉高)，正文区底 = 页高 − max(下边距, 页脚距边界 + 页脚高)。
 * 页眉 / 页脚的高度 = 里面各段照常排版的高度（含段前段后、段落边框），不对齐行网格；图文框段落一般不占高度
 * （例外见 docxHeaderFooterParts 的 inFlow）。首页不同、奇偶页不同时各页用各自那一套；奇偶按页码算
 * （y47_hf_restart）。上 / 下边距写成负数时正文区固定、不挤占（y47_hf_negative）。
 * 这里算版面和页码；画到每页纸面上的是 DocxPageHeaderFooter。
 */
export type DocxHeaderFooterKind = "header" | "footer";
export type DocxHeaderFooterVariant = "primary" | "first" | "even";

const KINDS: readonly DocxHeaderFooterKind[] = ["header", "footer"];
const VARIANTS: readonly DocxHeaderFooterVariant[] = ["primary", "first", "even"];
const HEIGHT_ATTR = "data-docx-hf";

type VariantBlocks = Partial<Record<DocxHeaderFooterVariant, DocxBlock[]>>;
type VariantParts = Partial<Record<DocxHeaderFooterVariant, DocxHeaderFooterPartView>>;

/** 一节的页眉 / 页脚（对象身份随 model 稳定：分页 effect 的依赖）。 */
export interface DocxSectionChrome {
  /** 页眉顶到纸张上沿 / 页脚底到纸张下沿的距离（px，未缩放）。 */
  headerPx: number;
  footerPx: number;
  titlePage: boolean;
  evenAndOdd: boolean;
  topFixed: boolean;
  bottomFixed: boolean;
  pageNumberStart: number | null;
  /** 各套排在流里的块：量高度用（只有图文框、流里没有块的那套不在其中）。 */
  header: VariantBlocks;
  footer: VariantBlocks;
  /** 本节的页码格式（w:pgNumType/@w:fmt）；没写时缺省。 */
  pageNumberFormat?: string | null;
  /** 各套画到纸面上的数据（流里的块、图文框、图片）；缺省 = 不画。 */
  draw?: { header: VariantParts; footer: VariantParts };
}

export interface DocxSectionView {
  page: DocxPage;
  blocks: DocxBlock[];
  /** 本节第一个块在全文里的序号。 */
  offset: number;
  chrome: DocxSectionChrome | null;
  /** 本节写的起始页码（没有页眉页脚的节也要算，后面的节接着它编）；没写时缺省。 */
  pageNumberStart?: number | null;
}

/** 一页的正文区（px，未缩放）。 */
export interface DocxPageArea {
  paddingTop: number;
  paddingBottom: number;
  contentHeight: number;
}

/** 量到的页眉 / 页脚高度（键 `header:first` 等）。 */
export type DocxHeaderFooterHeights = Record<string, number>;

function variantParts(
  refs: DocxHeaderFooterRefs | null | undefined,
  parts: DocxHeaderFooterPart[],
): { blocks: VariantBlocks; draw: VariantParts } {
  const blocks: VariantBlocks = {};
  const draw: VariantParts = {};
  for (const variant of VARIANTS) {
    const index = refs?.[variant];
    const part = index === null || index === undefined ? null : parts[index];
    if (!part) continue;
    const view = headerFooterPartView(part);
    if (view.blocks.length > 0) blocks[variant] = view.blocks;
    if (view.blocks.length + view.frames.length > 0) draw[variant] = view;
  }
  return { blocks, draw };
}

const NO_PARTS: { blocks: VariantBlocks; draw: VariantParts } = { blocks: {}, draw: {} };

/** 按分节切分块：每节用各自的页面设置（含横页）与页眉页脚。没有 sections 时退回单一 page。 */
export function docxSectionViews(model: DocxInspectResult): DocxSectionView[] {
  const sections: DocxSection[] =
    model.sections && model.sections.length > 0
      ? model.sections
      : [{ page: model.page, blockCount: model.blocks.length }];
  const set = model.headerFooter ?? null;
  let offset = 0;
  return sections.map((section) => {
    const blocks = model.blocks.slice(offset, offset + section.blockCount);
    offset += section.blockCount;
    const spec = set ? (section.headerFooter ?? null) : null;
    const header = spec && set ? variantParts(spec.header, set.parts) : NO_PARTS;
    const footer = spec && set ? variantParts(spec.footer, set.parts) : NO_PARTS;
    const used = Object.keys(header.draw).length + Object.keys(footer.draw).length > 0;
    const chrome: DocxSectionChrome | null =
      spec && used
        ? {
            headerPx: twipsToPx(spec.headerTwips),
            footerPx: twipsToPx(spec.footerTwips),
            titlePage: spec.titlePage === true,
            evenAndOdd: set?.evenAndOdd === true,
            topFixed: spec.topFixed === true,
            bottomFixed: spec.bottomFixed === true,
            pageNumberStart: spec.pageNumberStart ?? null,
            header: header.blocks,
            footer: footer.blocks,
            pageNumberFormat: sectionPageNumberFormat(spec),
            draw: { header: header.draw, footer: footer.draw },
          }
        : null;
    return {
      page: section.page,
      blocks,
      offset: offset - blocks.length,
      chrome,
      pageNumberStart: spec?.pageNumberStart ?? null,
    };
  });
}

function pageNumberStartOf(view: DocxSectionView): number | null {
  return view.pageNumberStart ?? view.chrome?.pageNumberStart ?? null;
}

/** 各节的页码：第一页的页码（写了起始页码从它起，没写接着上一节往下编）和全文页数。还没量到页数的节按一页算。 */
export function sectionPageNumbering(
  views: DocxSectionView[],
  pageCounts: number[],
): { first: number; total: number }[] {
  const total = views.reduce((sum, _, index) => sum + (pageCounts[index] || 1), 0);
  let next = 1;
  return views.map((view, index) => {
    const first = pageNumberStartOf(view) ?? next;
    next = first + (pageCounts[index] || 1);
    return { first, total };
  });
}

/**
 * 各节第一页的页码是不是奇数（pageCounts：各节已量到的页数）。只有奇偶页不同的文档才算，
 * 其余恒为 true：页数变化不引起别的节重新分页。
 */
export function sectionFirstPageOdd(views: DocxSectionView[], pageCounts: number[]): boolean[] {
  if (!views.some((view) => view.chrome?.evenAndOdd)) return views.map(() => true);
  return sectionStartsOnOddPage(views, pageCounts);
}

/** 各节第一页的页码是不是奇数，不管文档分不分奇偶页（变更竖线的左右用，不参与分页）。 */
export function sectionStartsOnOddPage(views: DocxSectionView[], pageCounts: number[]): boolean[] {
  let next = 1;
  return views.map((view, index) => {
    const start = pageNumberStartOf(view) ?? next;
    next = start + (pageCounts[index] || 1);
    return Math.abs(start) % 2 === 1;
  });
}

/** 本节第 pageIndex 页（从 0 起）用哪一套页眉 / 页脚。 */
export function headerFooterVariant(
  chrome: DocxSectionChrome,
  pageIndex: number,
  firstPageOdd: boolean,
): DocxHeaderFooterVariant {
  if (chrome.titlePage && pageIndex === 0) return "first";
  const odd = (pageIndex % 2 === 0) === firstPageOdd;
  return chrome.evenAndOdd && !odd ? "even" : "primary";
}

const NO_IMAGES: ReadonlyMap<string, DocxImage> = new Map();

/** 要量高度的页眉 / 页脚：[键, 块, 这一套自己的图片]。 */
export function headerFooterEntries(
  chrome: DocxSectionChrome,
): [string, DocxBlock[], ReadonlyMap<string, DocxImage>][] {
  const out: [string, DocxBlock[], ReadonlyMap<string, DocxImage>][] = [];
  for (const kind of KINDS) {
    for (const variant of VARIANTS) {
      const blocks = chrome[kind][variant];
      const images = chrome.draw?.[kind][variant]?.images ?? NO_IMAGES;
      if (blocks) out.push([`${kind}:${variant}`, blocks, images]);
    }
  }
  return out;
}

export function headerFooterHeightProps(key: string): Record<string, string> {
  return { [HEIGHT_ATTR]: key };
}

/** 读隐藏测量容器里各页眉 / 页脚的高度（px，未缩放）。 */
export function measureHeaderFooterHeights(root: HTMLElement | null): DocxHeaderFooterHeights {
  const heights: DocxHeaderFooterHeights = {};
  root?.querySelectorAll<HTMLElement>(`[${HEIGHT_ATTR}]`).forEach((el) => {
    heights[el.getAttribute(HEIGHT_ATTR) ?? ""] = el.getBoundingClientRect().height;
  });
  return heights;
}

/** 各页的正文区：(本节第几页) → 上下留白与正文区高。 */
export function docxPageAreaResolver(
  geometry: { pageHeight: number; paddingTop: number; paddingBottom: number },
  chrome: DocxSectionChrome,
  heights: DocxHeaderFooterHeights,
  firstPageOdd: boolean,
): (pageIndex: number) => DocxPageArea {
  const cache = new Map<DocxHeaderFooterVariant, DocxPageArea>();
  return (pageIndex) => {
    const variant = headerFooterVariant(chrome, pageIndex, firstPageOdd);
    let area = cache.get(variant);
    if (!area) {
      const headerBottom = chrome.headerPx + (heights[`header:${variant}`] ?? 0);
      const footerTop = chrome.footerPx + (heights[`footer:${variant}`] ?? 0);
      const paddingTop = chrome.topFixed
        ? geometry.paddingTop
        : Math.max(geometry.paddingTop, headerBottom);
      const paddingBottom = chrome.bottomFixed
        ? geometry.paddingBottom
        : Math.max(geometry.paddingBottom, footerTop);
      area = {
        paddingTop,
        paddingBottom,
        contentHeight: geometry.pageHeight - paddingTop - paddingBottom,
      };
      cache.set(variant, area);
    }
    return area;
  };
}
