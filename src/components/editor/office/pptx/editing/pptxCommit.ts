/**
 * 段落文本就地提交（纯函数，无 React）：把可编辑容器读出的 run 段写回模型。
 *
 * 文本框（p:sp）与表格单元格（a:tc）共用同一提交内核（DRY）：按 run_id 对齐保留各
 * run 样式与换行 run；段落全空时退化为单空 run（保留首 run 样式占位）。
 */
import type { PptxModel, PptxParagraph, PptxRun } from "../model/pptxModel";

/** 提交时回传的 run 段：用 run_id 对齐原 run，仅改文本。 */
export interface ParagraphRunEdit {
  id: string;
  text: string;
}

function applySegments(p: PptxParagraph, segments: ParagraphRunEdit[]): PptxParagraph {
  const byId = new Map(p.runs.map((r) => [r.id, r]));
  const runs: PptxRun[] = [];
  for (const seg of segments) {
    const prev = byId.get(seg.id);
    if (prev) runs.push({ ...prev, text: seg.text });
  }
  if (runs.length === 0) {
    const first = p.runs[0];
    return { ...p, runs: [{ id: first.id, text: "", style: first.style }] };
  }
  return { ...p, runs };
}

/**
 * 把段落 run 段提交到模型：shapeId 命中文本框则改其段落，命中表格则改该表格单元格
 * 中同 id 段落（paragraphId 全 slide 唯一，故跨容器按 id 命中即可）。
 */
export function commitParagraph(
  model: PptxModel,
  slideIndex: number,
  shapeId: string,
  paragraphId: string,
  segments: ParagraphRunEdit[],
): PptxModel {
  return {
    ...model,
    slides: model.slides.map((slide) =>
      slide.index !== slideIndex
        ? slide
        : {
            ...slide,
            shapes: slide.shapes.map((shape) =>
              shape.shapeId !== shapeId
                ? shape
                : {
                    ...shape,
                    paragraphs: shape.paragraphs.map((p) =>
                      p.id !== paragraphId ? p : applySegments(p, segments),
                    ),
                  },
            ),
            tables: slide.tables.map((table) =>
              table.shapeId !== shapeId
                ? table
                : {
                    ...table,
                    rows: table.rows.map((row) =>
                      row.map((cell) => ({
                        ...cell,
                        paragraphs: cell.paragraphs.map((p) =>
                          p.id !== paragraphId ? p : applySegments(p, segments),
                        ),
                      })),
                    ),
                  },
            ),
          },
    ),
  };
}
