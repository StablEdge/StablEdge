import type {
  DocxAnchor,
  DocxBlock,
  DocxRun,
  DocxRunRevisionKind,
  DocxTableCell,
  DocxTableRow,
} from "../../../../generated/commands";
import { DOCX_REVIEW_VIEW, type DocxReviewView } from "../../constants";
import { runImagesVisible } from "../docxImageContext";
import { runDeletionOf, runReviewDisplay, type DocxParagraphModel } from "./docxReviewModel";

/**
 * 最终状态 / 原始状态下哪些块还在（WPS 实测，样例 j5_mark_join、j6_cellmark_rows，各 2 字体 × 2 字号）。
 *
 * 「段落标记在该视图下不存在」= 最终状态下标记被删 / 移出，原始状态下标记是插入 / 移入的。
 * - 这样的段落与下一段接成一段，接成的段落用后一段的段落属性（对齐、缩进、段距、编号）；
 *   连续多段依次接到最后那一段上。
 * - 这样的段落在该视图下没有任何内容时整段不存在（后面是表格也一样）。
 * - 行本身被删 / 是插入的（w:trPr 里的修订），或者行里每个单元格的段落都没有内容且段落标记都不存在：
 *   这一行不存在；行全都不存在的表格不存在。只有部分单元格这样的行还在，单元格是空的。
 *
 * 带标记视图、没有这类修订的文档：原数组原样返回（引用不变，不引起重新排版）。
 *
 * 气泡模式的带标记视图（keepAnchors）：正文按最终状态排，但被删内容要给批注栏的修订气泡留定位点——
 * - 接段时前段里被删的 run、被删的段落标记留成零宽 run（样式借相邻 run 的，不影响行高）；
 *   没有内容的前段也接过去（只留定位点）；
 * - 行本身被删（w:trPr）但单元格的段落标记还在的行照旧留着、单元格是空的（WPS 实测，样例 j2_rev_paragraphs）。
 */

type DocxTableModel = Extract<DocxBlock, { kind: "table" }>;
type Kinds = ReadonlySet<DocxRunRevisionKind>;

const INSERT_KINDS: Kinds = new Set<DocxRunRevisionKind>(["ins", "moveTo"]);
const DELETE_KINDS: Kinds = new Set<DocxRunRevisionKind>(["del", "moveFrom"]);

/** 该视图下不存在的修订种类；带标记视图什么都在（null）。 */
function removedKindsOf(view: DocxReviewView): Kinds | null {
  if (view === DOCX_REVIEW_VIEW.FINAL) return DELETE_KINDS;
  if (view === DOCX_REVIEW_VIEW.ORIGINAL) return INSERT_KINDS;
  return null;
}

function runVisible(run: DocxRun, view: DocxReviewView): boolean {
  const display = runReviewDisplay(run, view);
  if (display.text.length > 0 || (display.deletedText?.length ?? 0) > 0) return true;
  return (run.images?.length ?? 0) > 0 && runImagesVisible(run, view);
}

function markRemoved(block: DocxParagraphModel, kinds: Kinds): boolean {
  return !!block.markRevision && kinds.has(block.markRevision.kind);
}

/** 接成的段落：不能按段落 id 整段回写（文字来自几段），编辑时要锁住。 */
const joinedParagraphs = new WeakSet<DocxParagraphModel>();

export function isViewJoinedParagraph(block: DocxParagraphModel): boolean {
  return joinedParagraphs.has(block);
}

/** 接段时复制 / 合成的 run → 它在原模型里对应的对象（run；段落标记的定位点对应那一段）。 */
const anchorSources = new WeakMap<DocxRun, object>();

/** 修订气泡认定位点用：视图里的 run 在原模型里对应的对象（没有接段的就是它自己）。 */
export function balloonAnchorSourceOf(run: DocxRun): object {
  return anchorSources.get(run) ?? run;
}

function tracked(run: DocxRun, source: object): DocxRun {
  anchorSources.set(run, source);
  return run;
}

/**
 * 前面几段（标记不存在）接到 last 上：段落属性、id 都是 last 的；run id 只在段内唯一，前段的加段落 id 前缀。
 * keepAnchors：前段里看不见的被删 run、被删的段落标记留成零宽 run。前段还有文字留下的，零宽 run 带着那层修订
 * （所在的行画变更竖线）；整段都不在了的不带（WPS 实测：只有气泡和连线，接过去的那一行不画竖线）。
 */
function joinParagraphs(
  carried: readonly DocxParagraphModel[],
  last: DocxParagraphModel,
  view: DocxReviewView,
  keepAnchors: boolean,
): DocxParagraphModel {
  const runs: DocxRun[] = [];
  const anchors: DocxAnchor[] = [];
  let text = "";
  // 零宽 run 的样式：前一个看得见的 run 的，没有就用 last 的第一个 run 的（不带进新的字号 / 字体）。
  let style = last.runs[0]?.style;
  for (const paragraph of carried) {
    const survives = keepAnchors && paragraph.runs.some((run) => runVisible(run, view));
    for (const run of paragraph.runs) {
      const id = `${paragraph.id}/${run.id}`;
      if (runVisible(run, view)) {
        runs.push(tracked({ ...run, id }, run));
        style = run.style;
      } else if (keepAnchors && run.deletedText && style) {
        const revision = survives ? runDeletionOf(run) : null;
        runs.push(tracked({ id, text: "", style, revision }, run));
      }
    }
    if (keepAnchors && paragraph.markRevision && style) {
      const id = `${paragraph.id}/mark`;
      const revision = survives ? paragraph.markRevision : null;
      runs.push(tracked({ id, text: "", style, revision }, paragraph));
    }
    anchors.push(...(paragraph.anchors ?? []));
    text += paragraph.text;
  }
  const joined: DocxParagraphModel = {
    ...last,
    text: text + last.text,
    runs: [...runs, ...last.runs],
  };
  if (anchors.length > 0) joined.anchors = [...anchors, ...(last.anchors ?? [])];
  joinedParagraphs.add(joined);
  return joined;
}

function cellRemoved(cell: DocxTableCell, view: DocxReviewView, kinds: Kinds): boolean {
  const blocks = cell.blocks ?? cell.paragraphs ?? [];
  return (
    blocks.length > 0 &&
    blocks.every(
      (block) =>
        block.kind === "paragraph" &&
        markRemoved(block, kinds) &&
        !block.runs.some((run) => runVisible(run, view)),
    )
  );
}

function rowRemoved(
  row: DocxTableRow,
  view: DocxReviewView,
  kinds: Kinds,
  keepAnchors: boolean,
): boolean {
  if (!keepAnchors && row.revision && kinds.has(row.revision.kind)) return true;
  return row.cells.length > 0 && row.cells.every((cell) => cellRemoved(cell, view, kinds));
}

function cellForView(
  cell: DocxTableCell,
  view: DocxReviewView,
  kinds: Kinds,
  keepAnchors: boolean,
): DocxTableCell {
  const nested = cell.blocks ?? null;
  const source = nested ?? cell.paragraphs ?? [];
  const blocks = listForView(source, view, kinds, keepAnchors);
  if (blocks === source) return cell;
  const paragraphs = nested ? blocks.filter((block) => block.kind === "paragraph") : blocks;
  return { ...cell, paragraphs, ...(nested ? { blocks } : null) };
}

/** 表格在该视图下的样子；整表都不存在时 null；没有变化时返回原对象。 */
function tableForView(
  table: DocxTableModel,
  view: DocxReviewView,
  kinds: Kinds,
  keepAnchors: boolean,
): DocxTableModel | null {
  let changed = false;
  const rows: DocxTableRow[] = [];
  for (const row of table.rows) {
    if (rowRemoved(row, view, kinds, keepAnchors)) {
      changed = true;
      continue;
    }
    let cellsChanged = false;
    const cells = row.cells.map((cell) => {
      const next = cellForView(cell, view, kinds, keepAnchors);
      if (next !== cell) cellsChanged = true;
      return next;
    });
    changed ||= cellsChanged;
    rows.push(cellsChanged ? { ...row, cells } : row);
  }
  if (!changed) return table;
  return rows.length > 0 ? { ...table, rows } : null;
}

/** 一串块（正文、单元格内容）在该视图下的样子；没有变化时返回原数组。最后一块段落总是保留。 */
function listForView(
  blocks: DocxBlock[],
  view: DocxReviewView,
  kinds: Kinds,
  keepAnchors: boolean,
): DocxBlock[] {
  // 绝大多数块序列里既没有表格也没有标记修订：不分配新数组。
  if (!blocks.some((block) => block.kind === "table" || markRemoved(block, kinds))) return blocks;
  const out: DocxBlock[] = [];
  let carried: DocxParagraphModel[] = [];
  blocks.forEach((block, index) => {
    if (block.kind !== "paragraph") {
      const table = tableForView(block, view, kinds, keepAnchors);
      if (table) out.push(table);
      return;
    }
    const next = blocks[index + 1];
    if (next && markRemoved(block, kinds)) {
      const hasContent = block.runs.some((run) => runVisible(run, view));
      if (next.kind === "paragraph") {
        if (hasContent || keepAnchors) carried.push(block);
        return;
      }
      // 后面是表格：没有东西要留下时整段不存在；有内容时接不过去，留作一段。
      if (!hasContent && carried.length === 0) return;
    }
    out.push(carried.length > 0 ? joinParagraphs(carried, block, view, keepAnchors) : block);
    carried = [];
  });
  const same = out.length === blocks.length && out.every((block, index) => block === blocks[index]);
  return same ? blocks : out;
}

export function blocksForView(
  blocks: DocxBlock[],
  view: DocxReviewView,
  keepAnchors = false,
): DocxBlock[] {
  const kinds = removedKindsOf(view);
  if (!kinds) return blocks;
  const out = listForView(blocks, view, kinds, keepAnchors);
  // 一节里什么都不剩（只可能是整节就一张被删的表）：照旧全显示，不出空节。
  return out.length > 0 ? out : blocks;
}
