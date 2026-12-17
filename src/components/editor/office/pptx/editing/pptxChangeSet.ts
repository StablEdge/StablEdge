/**
 * 人工编辑命令 → ManualChangeSet（纯函数，无副作用，可单测）。
 *
 * 与 Agent 的 OfficeChangeSet 同结构（见 docs/office-local-integration/03），
 * 人工与 Agent 两条来源共用同一落地内核与审批/备份链路。
 *
 * shape 级（过渡保留，diffPptxModel）：
 *   - pptx_replace_text     文本框整串文本替换
 *   - pptx_set_shape_style  文本框级样式
 * paragraph/run 级（目标态，diffPptxModelGranular，buildPptxChangeSet 默认采用）：
 *   - pptx_replace_paragraph_text  单段文本替换
 *   - pptx_set_paragraph_style     段落级对齐
 *   - pptx_set_run_style           run 级字符格式
 *
 * 字段为 snake_case wire shape，便于直接交给后续 office_apply_changes / worker。
 * 这些是 ChangeSet op 的 kind（前端内存结构），并非 Tauri command 名。
 */
import { OFFICE_COMMAND, type PptxAlign } from "../constants";
import type { PptxModel, PptxParagraph, PptxRun } from "../model/pptxModel";
import {
  paragraphFullText,
  shapeEffectiveStyle,
  shapeFullText,
  type PptxShapeStyle,
} from "../model/pptxModelSelectors";

/** PPTX 文本替换 op（slide_index 为 0-based，shape_id 来自解析）。 */
export interface PptxReplaceTextOp {
  kind: typeof OFFICE_COMMAND.PPTX_REPLACE_TEXT;
  slide_index: number;
  shape_id: string;
  text: string;
}

/** PPTX 文本框级样式 op。 */
export interface PptxSetShapeStyleOp {
  kind: typeof OFFICE_COMMAND.PPTX_SET_SHAPE_STYLE;
  slide_index: number;
  shape_id: string;
  font_family: string | null;
  font_size_hpt: number | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color_hex: string | null;
  align: PptxShapeStyle["align"];
}

/** PPTX 单段文本替换 op。 */
export interface PptxReplaceParagraphTextOp {
  kind: typeof OFFICE_COMMAND.PPTX_REPLACE_PARAGRAPH_TEXT;
  slide_index: number;
  shape_id: string;
  paragraph_id: string;
  text: string;
}

/** PPTX 段落级样式 op（段落属性：对齐）。 */
export interface PptxSetParagraphStyleOp {
  kind: typeof OFFICE_COMMAND.PPTX_SET_PARAGRAPH_STYLE;
  slide_index: number;
  shape_id: string;
  paragraph_id: string;
  align: PptxAlign;
}

/** PPTX run 级样式 op（字符属性：字体/字号/粗斜下/颜色）。 */
export interface PptxSetRunStyleOp {
  kind: typeof OFFICE_COMMAND.PPTX_SET_RUN_STYLE;
  slide_index: number;
  shape_id: string;
  paragraph_id: string;
  run_id: string;
  font_family: string | null;
  font_size_hpt: number | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  color_hex: string | null;
}

/** op 集合（shape 级过渡 + paragraph/run 级目标态；后续按引擎扩展 docx/xlsx）。 */
export type OfficeOp =
  | PptxReplaceTextOp
  | PptxSetShapeStyleOp
  | PptxReplaceParagraphTextOp
  | PptxSetParagraphStyleOp
  | PptxSetRunStyleOp;

/** ManualChangeSet（与 Agent ChangeSet 同构）。 */
export interface OfficeChangeSet {
  doc_kind: "pptx";
  ops: OfficeOp[];
}

function styleOp(slideIndex: number, shapeId: string, style: PptxShapeStyle): PptxSetShapeStyleOp {
  return {
    kind: OFFICE_COMMAND.PPTX_SET_SHAPE_STYLE,
    slide_index: slideIndex,
    shape_id: shapeId,
    font_family: style.fontFamily,
    font_size_hpt: style.fontSizeHpt,
    bold: style.bold,
    italic: style.italic,
    underline: style.underline,
    color_hex: style.colorHex,
    align: style.align,
  };
}

function styleEquals(a: PptxShapeStyle, b: PptxShapeStyle): boolean {
  return (
    a.fontFamily === b.fontFamily &&
    a.fontSizeHpt === b.fontSizeHpt &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.underline === b.underline &&
    a.colorHex === b.colorHex &&
    a.align === b.align
  );
}

interface ShapeBaseline {
  text: string;
  style: PptxShapeStyle;
}

function indexShapes(model: PptxModel): Map<string, ShapeBaseline> {
  const map = new Map<string, ShapeBaseline>();
  for (const slide of model.slides) {
    for (const shape of slide.shapes) {
      map.set(`${slide.index}:${shape.shapeId}`, {
        text: shapeFullText(shape),
        style: shapeEffectiveStyle(shape),
      });
    }
  }
  return map;
}

/**
 * 对比原始与当前模型，产出文本 / 样式变化的 op 列表。
 * 仅比较“同 slide 同 shapeId”；几何/对象增删首版不纳入。
 */
export function diffPptxModel(original: PptxModel, current: PptxModel): OfficeOp[] {
  const base = indexShapes(original);
  const ops: OfficeOp[] = [];
  for (const slide of current.slides) {
    for (const shape of slide.shapes) {
      const prev = base.get(`${slide.index}:${shape.shapeId}`);
      if (!prev) continue;
      const text = shapeFullText(shape);
      if (text !== prev.text) {
        ops.push({
          kind: OFFICE_COMMAND.PPTX_REPLACE_TEXT,
          slide_index: slide.index,
          shape_id: shape.shapeId,
          text,
        });
      }
      const style = shapeEffectiveStyle(shape);
      if (!styleEquals(style, prev.style)) {
        ops.push(styleOp(slide.index, shape.shapeId, style));
      }
    }
  }
  return ops;
}

function runStyleChanged(a: PptxRun, b: PptxRun): boolean {
  return (
    a.style.fontFamily !== b.style.fontFamily ||
    a.style.fontSizeHpt !== b.style.fontSizeHpt ||
    a.style.bold !== b.style.bold ||
    a.style.italic !== b.style.italic ||
    a.style.underline !== b.style.underline ||
    a.style.colorHex !== b.style.colorHex
  );
}

function runStyleOp(
  slideIndex: number,
  shapeId: string,
  paragraphId: string,
  run: PptxRun,
): PptxSetRunStyleOp {
  return {
    kind: OFFICE_COMMAND.PPTX_SET_RUN_STYLE,
    slide_index: slideIndex,
    shape_id: shapeId,
    paragraph_id: paragraphId,
    run_id: run.id,
    font_family: run.style.fontFamily,
    font_size_hpt: run.style.fontSizeHpt,
    bold: run.style.bold,
    italic: run.style.italic,
    underline: run.style.underline,
    color_hex: run.style.colorHex,
  };
}

function indexParagraphs(model: PptxModel): Map<string, PptxParagraph> {
  const map = new Map<string, PptxParagraph>();
  for (const slide of model.slides) {
    for (const shape of slide.shapes) {
      for (const p of shape.paragraphs) {
        map.set(`${slide.index}:${shape.shapeId}:${p.id}`, p);
      }
    }
  }
  return map;
}

function diffParagraph(
  slideIndex: number,
  shapeId: string,
  prev: PptxParagraph,
  curr: PptxParagraph,
  ops: OfficeOp[],
): void {
  if (paragraphFullText(curr) !== paragraphFullText(prev)) {
    ops.push({
      kind: OFFICE_COMMAND.PPTX_REPLACE_PARAGRAPH_TEXT,
      slide_index: slideIndex,
      shape_id: shapeId,
      paragraph_id: curr.id,
      text: paragraphFullText(curr),
    });
  }
  if (curr.align !== prev.align) {
    ops.push({
      kind: OFFICE_COMMAND.PPTX_SET_PARAGRAPH_STYLE,
      slide_index: slideIndex,
      shape_id: shapeId,
      paragraph_id: curr.id,
      align: curr.align,
    });
  }
  const prevRuns = new Map(prev.runs.map((r) => [r.id, r]));
  for (const run of curr.runs) {
    const prevRun = prevRuns.get(run.id);
    if (prevRun && runStyleChanged(run, prevRun)) {
      ops.push(runStyleOp(slideIndex, shapeId, curr.id, run));
    }
  }
}

/** 表格单元格段落索引：key=`slide:tableId:paragraphId`（与文本框共用 op 寻址）。 */
function indexTableParagraphs(model: PptxModel): Map<string, PptxParagraph> {
  const map = new Map<string, PptxParagraph>();
  for (const slide of model.slides) {
    for (const table of slide.tables) {
      for (const row of table.rows) {
        for (const cell of row) {
          for (const p of cell.paragraphs) {
            map.set(`${slide.index}:${table.shapeId}:${p.id}`, p);
          }
        }
      }
    }
  }
  return map;
}

/**
 * 表格单元格差异（v1：仅文本）。shape_id=表格 cNvPr id，paragraph_id 形如
 * `<tbl>-r<行>c<列>-p<段>`，由 worker 的 applyInCell 解出行列定位 a:tc。
 * 单元格级对齐/run 样式写回推后期，故此处不产出样式 op。
 */
function diffTables(original: PptxModel, current: PptxModel, ops: OfficeOp[]): void {
  const base = indexTableParagraphs(original);
  for (const slide of current.slides) {
    for (const table of slide.tables) {
      for (const row of table.rows) {
        for (const cell of row) {
          for (const p of cell.paragraphs) {
            const prev = base.get(`${slide.index}:${table.shapeId}:${p.id}`);
            if (prev && paragraphFullText(p) !== paragraphFullText(prev)) {
              ops.push({
                kind: OFFICE_COMMAND.PPTX_REPLACE_PARAGRAPH_TEXT,
                slide_index: slide.index,
                shape_id: table.shapeId,
                paragraph_id: p.id,
                text: paragraphFullText(p),
              });
            }
          }
        }
      }
    }
  }
}

/**
 * paragraph/run 级差异：同 slide 同 shapeId 同 paragraphId / runId 对比文本与样式。
 * 每段独立成 op，确保“同一文本框中每一行可独立增改”；表格单元格文本一并纳入。
 */
export function diffPptxModelGranular(original: PptxModel, current: PptxModel): OfficeOp[] {
  const base = indexParagraphs(original);
  const ops: OfficeOp[] = [];
  for (const slide of current.slides) {
    for (const shape of slide.shapes) {
      for (const p of shape.paragraphs) {
        const prev = base.get(`${slide.index}:${shape.shapeId}:${p.id}`);
        if (prev) diffParagraph(slide.index, shape.shapeId, prev, p, ops);
      }
    }
  }
  diffTables(original, current, ops);
  return ops;
}

/** 由原始 / 当前模型构造 ManualChangeSet（目标态：paragraph/run 级粒度）。 */
export function buildPptxChangeSet(original: PptxModel, current: PptxModel): OfficeChangeSet {
  return { doc_kind: "pptx", ops: diffPptxModelGranular(original, current) };
}
