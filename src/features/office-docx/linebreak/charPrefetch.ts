import type { DocxBlock } from "../../../generated/commands";
import type { DocxReviewView } from "../constants";
import { cssFontFamily } from "../ui/docxFontStack";
import { numberingTextOf, primaryRunStyleOf } from "../ui/docxRenderStyles";
import {
  measureChars,
  measureKerns,
  type LbKernRequest,
  type LbMeasureRequest,
} from "./charMeasure";
import { docxFontEpoch } from "./fontEpoch";
import { paragraphMeasureRequests, PX_PER_PT } from "./paragraphChars";
import { docxLineEngineEnabled } from "./paragraphLines";

type DocxParagraphModel = Extract<DocxBlock, { kind: "paragraph" }>;

const done = new WeakMap<readonly DocxBlock[], Set<string>>();

export interface DocxPrefetchInput {
  view: DocxReviewView;
  defaultFontFamily: string | null;
  /** 页面默认字号（段落没写字号时继承，与断行的 grid.defaultSizeHalfPt 同一来源）。 */
  defaultSizeHalfPt: number | null;
}

interface PrefetchRequests {
  chars: LbMeasureRequest[];
  kerns: LbKernRequest[];
}

/** 一段要量的字：正文字与字偶（与 computeLines 同一套字体继承）+ 编号前缀字。 */
function paragraphRequests(
  block: DocxParagraphModel,
  input: DocxPrefetchInput,
  out: PrefetchRequests,
): void {
  const primary = primaryRunStyleOf(block.runs, input.defaultFontFamily);
  const sizeHalfPt = primary.sizeHalfPt ?? input.defaultSizeHalfPt;
  const requests = paragraphMeasureRequests(block.runs, input.view, {
    fontFamily: primary.fontFamily,
    sizeHalfPt,
    gridExtraPt: 0,
  });
  for (const r of requests.chars) out.chars.push(r);
  for (const r of requests.kerns) out.kerns.push(r);
  const numbering = numberingTextOf(block);
  const family = cssFontFamily(primary.fontFamily);
  if (!numbering || numbering.includes("\t") || !family || !sizeHalfPt) return;
  const font = { family, sizePx: (sizeHalfPt / 2) * PX_PER_PT, bold: false, italic: false };
  for (const ch of numbering) out.chars.push({ font, ch });
}

function collectRequests(
  blocks: readonly DocxBlock[],
  input: DocxPrefetchInput,
  out: PrefetchRequests,
): void {
  for (const block of blocks) {
    if (block.kind === "paragraph") {
      paragraphRequests(block, input, out);
      continue;
    }
    if (block.kind !== "table") continue;
    for (const row of block.rows) {
      for (const cell of row.cells) {
        const cellBlocks =
          cell.blocks ??
          (cell.paragraphs ?? []).filter((p): p is DocxParagraphModel => p.kind === "paragraph");
        collectRequests(cellBlocks, input, out);
      }
    }
  }
}

/**
 * 整篇一次量完断行要用的字：逐段量字时每段未缓存的字各挂一次隐藏容器、各触发一次同步布局
 * （大文档上千次）；先把全篇的字合成一批量进缓存，之后逐段量字全部命中缓存。
 * 只是预热缓存：量到的字宽与逐段量完全相同（同一量字器、同一缓存键），断行结果不变。
 */
export function prefetchDocxLineChars(
  blocks: readonly DocxBlock[],
  input: DocxPrefetchInput,
): void {
  if (!docxLineEngineEnabled()) return;
  // 同一份块 × 视图 × 字体 × 字体轮次只预热一次（StrictMode 重复渲染、父组件重渲染不再重走全篇）。
  const key = `${input.view}|${input.defaultFontFamily}|${input.defaultSizeHalfPt}|${docxFontEpoch()}`;
  const seen = done.get(blocks);
  if (seen?.has(key)) return;
  if (seen) seen.add(key);
  else done.set(blocks, new Set([key]));
  const requests: PrefetchRequests = { chars: [], kerns: [] };
  collectRequests(blocks, input, requests);
  if (requests.chars.length > 0) measureChars(requests.chars);
  measureKerns(requests.kerns);
}
