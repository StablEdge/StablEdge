/**
 * 复制成对话引用时带出去的文字（纯函数）：整页，或只取选中的对象。
 * 图片、图形、图表没有可取的文字，只计入对象个数。
 *
 * 同一个对象里的段落（表格是格子）之间换一行，对象和对象之间空一行：读引用的 Agent 靠空行
 * 分辨哪几行属于同一个对象。没有文字的对象不留空行。
 */
import type { PptxParagraph, PptxSlide, PptxTableShape } from "../model/pptxModel";
import { paragraphFullText } from "../model/pptxModelSelectors";
import type { PptxRenderItem } from "../render/pptxShapeTreeRenderer";

function paragraphText(paragraph: PptxParagraph): string {
  return paragraphFullText(paragraph).trim();
}

/** 表格按行优先逐格取字，一格一段（格内多段用换行连接）。 */
function tableCellTexts(table: PptxTableShape): string[] {
  return table.rows.flatMap((row) =>
    row.map((cell) => cell.paragraphs.map(paragraphText).filter(Boolean).join("\n")),
  );
}

/** 一个对象里的各行。 */
function joinLines(lines: string[]): string {
  return lines.filter(Boolean).join("\n");
}

/** 各个对象的文字，中间空一行。 */
function joinObjects(blocks: string[]): string {
  return blocks.filter(Boolean).join("\n\n");
}

/** 整页文字：先文本框、后表格。 */
export function slideReferenceText(slide: PptxSlide): string {
  return joinObjects([
    ...slide.shapes.map((shape) => joinLines(shape.paragraphs.map(paragraphText))),
    ...slide.tables.map((table) => joinLines(tableCellTexts(table))),
  ]);
}

/** 选中对象里的文字，顺序同渲染项。 */
export function objectsReferenceText(items: PptxRenderItem[]): string {
  return joinObjects(
    items.map((item) => {
      if (item.kind === "text") return joinLines(item.shape.paragraphs.map(paragraphText));
      if (item.kind === "table") return joinLines(tableCellTexts(item.table));
      return "";
    }),
  );
}
