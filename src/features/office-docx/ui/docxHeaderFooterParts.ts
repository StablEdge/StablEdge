import type {
  DocxBlock,
  DocxHeaderFooterFrame,
  DocxHeaderFooterPart,
  DocxImage,
  DocxRun,
  DocxRunField,
  DocxSectionHeaderFooter,
} from "../../../generated/commands";
import { formatDocxDatePicture } from "./docxFieldDates";
import { docxImageMap } from "./docxImageContext";
import { formatPageNumber } from "./docxPageNumberFormat";
import type { DocxPageStyleRefs } from "./docxStyleRefPages";

/** 页眉 / 页脚部件画到纸面上要用的数据：流里的块、图文框、部件自己的图片，和按页重算的页码域。 */

/** 一节的页码格式（w:pgNumType/@w:fmt）；没写为 null。 */
export function sectionPageNumberFormat(spec: DocxSectionHeaderFooter): string | null {
  return spec.pageNumberFormat ?? null;
}

/** 一页上页码域要用的数。 */
export interface DocxPageNumbers {
  /** 本页页码。 */
  page: number;
  /** 全文页数（NUMPAGES）。 */
  numPages: number;
  /** 本节页数（SECTIONPAGES）。 */
  sectionPages: number;
  /** 本节的页码格式（w:pgNumType/@w:fmt）；没写为 null。 */
  format: string | null;
  /** 本页的 STYLEREF 文字（见 docxStyleRefPages）；没有时 STYLEREF 显示存的值（正文里的也是）。 */
  styleRefs?: DocxPageStyleRefs | null;
}

export interface DocxPlacedFrame {
  /** 图文框（w:framePr）：定位属性是文件原值（twips），没写的缺省。 */
  frame: DocxHeaderFooterFrame;
  /** 流里它后面那一块的序号（= 流的块数时在流的末尾）：纵向相对文字的框从这一块的顶起算。 */
  before: number;
  /** 没写宽度的多段框：占满版心宽（WPS 实测 hf_frame two / two_after）。 */
  fullWidth: boolean;
}

export interface DocxHeaderFooterPartView {
  /** 流里的块（量高度、画到纸面都用它）：部件的块，加上排在流里的图文框段落。 */
  blocks: DocxBlock[];
  /** 不占流高度、按定位属性画的图文框。 */
  frames: DocxPlacedFrame[];
  /** 部件自己的图片（关系 id 只在本部件内有效）。 */
  images: ReadonlyMap<string, DocxImage>;
  /** 用到了哪几种页码域：没用到的数变了不用重画。 */
  uses: { page: boolean; numPages: boolean; sectionPages: boolean };
}

function mapList<T>(items: T[], map: (item: T) => T): T[] {
  let changed = false;
  const out = items.map((item) => {
    const next = map(item);
    if (next !== item) changed = true;
    return next;
  });
  return changed ? out : items;
}

/** 逐个 run 映射块（含单元格、文本框里的）；run 都没变时返回原对象。 */
function mapBlock(block: DocxBlock, mapRun: (run: DocxRun) => DocxRun): DocxBlock {
  if (block.kind === "table") {
    const rows = mapList(block.rows, (row) => {
      const cells = mapList(row.cells, (cell) => {
        const paragraphs = cell.paragraphs ? mapBlocks(cell.paragraphs, mapRun) : null;
        const blocks = cell.blocks ? mapBlocks(cell.blocks, mapRun) : null;
        if (paragraphs === (cell.paragraphs ?? null) && blocks === (cell.blocks ?? null)) {
          return cell;
        }
        const next = { ...cell };
        if (paragraphs) next.paragraphs = paragraphs;
        if (blocks) next.blocks = blocks;
        return next;
      });
      return cells === row.cells ? row : { ...row, cells };
    });
    return rows === block.rows ? block : { ...block, rows };
  }
  const runs = mapList(block.runs, mapRun);
  const anchors = block.anchors
    ? mapList(block.anchors, (anchor) => {
        const inner = anchor.blocks ? mapBlocks(anchor.blocks, mapRun) : anchor.blocks;
        return inner === anchor.blocks ? anchor : { ...anchor, blocks: inner };
      })
    : block.anchors;
  if (runs === block.runs && anchors === block.anchors) return block;
  // 段落文字 = 各 run 文字相接（worker 同口径）：run 变了跟着重算，DocxFlow 的 key 也用它。
  const text = runs === block.runs ? block.text : runs.map((run) => run.text).join("");
  return { ...block, runs, anchors, text };
}

function mapBlocks(blocks: DocxBlock[], mapRun: (run: DocxRun) => DocxRun): DocxBlock[] {
  return mapList(blocks, (block) => mapBlock(block, mapRun));
}

/**
 * 没写宽度的多段框后面还有段落、又是「四周型」时排在流里：WPS 里它占满版心宽，把后面的段落挤到框下面，
 * 页眉 / 页脚的高度跟着变大（hf_frame two）。其余的框不占流的高度。
 */
function inFlow(frame: DocxHeaderFooterFrame, flowBlockCount: number): boolean {
  return (
    frame.blocks.length > 1 &&
    (frame.widthTwips ?? null) === null &&
    frame.vAnchor === "text" &&
    frame.wrap === "around" &&
    frame.before < flowBlockCount
  );
}

const views = new WeakMap<DocxHeaderFooterPart, DocxHeaderFooterPartView>();

/** 一个部件的绘制数据（按部件对象缓存：几节引用同一个部件时是同一份）。 */
export function headerFooterPartView(part: DocxHeaderFooterPart): DocxHeaderFooterPartView {
  const cached = views.get(part);
  if (cached) return cached;
  const pending = [...(part.frames ?? [])].sort((a, b) => a.before - b.before);
  const blocks: DocxBlock[] = [];
  const frames: DocxPlacedFrame[] = [];
  const place = (limit: number) => {
    while (pending.length > 0 && pending[0]!.before <= limit) {
      const frame = pending.shift()!;
      if (inFlow(frame, part.blocks.length)) {
        blocks.push(...frame.blocks);
        continue;
      }
      const fullWidth = frame.blocks.length > 1 && (frame.widthTwips ?? null) === null;
      frames.push({ frame, before: blocks.length, fullWidth });
    }
  };
  part.blocks.forEach((block, index) => {
    place(index);
    blocks.push(block);
  });
  place(Number.POSITIVE_INFINITY);

  const uses = { page: false, numPages: false, sectionPages: false };
  const note = (run: DocxRun): DocxRun => {
    const kind = run.field?.kind;
    if (kind === "page" || kind === "numPages" || kind === "sectionPages") uses[kind] = true;
    return run;
  };
  mapBlocks(blocks, note);
  for (const { frame } of frames) mapBlocks(frame.blocks, note);

  const view = { blocks, frames, images: docxImageMap(part.images ?? []), uses };
  views.set(part, view);
  return view;
}

/** 域在这一页显示的文字；算不出来（或不认识的种类）返回 null，显示文件里存的值。 */
function fieldText(field: DocxRunField, numbers: DocxPageNumbers): string | null {
  // 同一个域的结果占了几个 run 时，只在第一个 run 上显示。
  if (field.continued) return "";
  switch (field.kind) {
    // PAGE 没带格式开关时跟节的页码格式；NUMPAGES / SECTIONPAGES 不跟（WPS 实测 hf_fmt）。
    case "page":
      return formatPageNumber(numbers.page, field.format ?? numbers.format);
    case "numPages":
      return formatPageNumber(numbers.numPages, field.format);
    case "sectionPages":
      return formatPageNumber(numbers.sectionPages, field.format);
    case "styleRef": {
      const hit = field.argument ? numbers.styleRefs?.get(field.argument) : undefined;
      return hit ? (field.fromBottom ? hit.last : hit.first) : null;
    }
    // 按打开时的时刻重算（WPS 实测导出时重算）；锁定的、没有图样的 worker 不标。
    case "date":
    case "time":
      return field.picture ? formatDocxDatePicture(new Date(), field.picture) : null;
    default:
      return null;
  }
}

/** 把块里的页码域换成这一页的值（run.text 原本是文件里存的旧值）；没有页码域时返回原数组。 */
export function resolvePageFields(blocks: DocxBlock[], numbers: DocxPageNumbers): DocxBlock[] {
  return mapBlocks(blocks, (run) => {
    const text = run.field ? fieldText(run.field, numbers) : null;
    return text === null || text === run.text ? run : { ...run, text };
  });
}
