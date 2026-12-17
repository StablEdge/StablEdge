import type { CSSProperties, ReactNode } from "react";

import type { DocxBlock, DocxRun } from "../../../generated/commands";
import type { DocxParagraphLines } from "../linebreak/paragraphLines";
import { emptyParagraphBalloonAnchors } from "./docxBalloonAnchor";
import { cssFontFamily, paragraphSpaceEdges } from "./docxFontStack";
import type { DocxRunLineHeights } from "./docxRunLineHeights";
import { docxRunNode } from "./DocxRunSpan";
import type { DocxReviewConfig } from "./review/docxReviewContext";
import { paragraphHasVisibleText } from "./review/docxReviewModel";
import { fontSizeValue, numberingTextOf } from "./docxRenderStyles";

/** 段落盒里的内容节点：编号、各 run、空段占位。写成普通函数而不是组件（不多 fiber，DOM 不变）；段落盒本身在 DocxParagraphBlock。 */

type DocxParagraphBlockModel = Extract<DocxBlock, { kind: "paragraph" }>;
type DocxEngineLines = Extract<DocxParagraphLines, { kind: "on" }>;

function runSpans(
  runs: readonly DocxRun[],
  engine: DocxEngineLines | null,
  review: DocxReviewConfig,
  heights: DocxRunLineHeights | null,
  raise: CSSProperties | undefined,
): ReactNode {
  // 半角空格取字体看跨 run 的邻字：与量宽（paragraphChars）用同一份。
  const edges = paragraphSpaceEdges(runs, review.layoutView);
  // run 直接出节点、不经组件：每个 run 少一层 fiber（长文档里数以十万计），DOM 不变。
  const span = (run: DocxRun) =>
    docxRunNode(
      run,
      review,
      engine?.runs.get(run.id) ?? null,
      edges?.get(run.id),
      heights?.runs.get(run.id),
      raise,
    );
  return runs.length === 1 ? span(runs[0]!) : runs.map(span);
}

/** 自动编号的文字；没有编号为 null。 */
export function paragraphNumberingNode(
  block: DocxParagraphBlockModel,
  raise: CSSProperties | undefined,
): ReactNode {
  const numberingText = numberingTextOf(block);
  return numberingText ? (
    <span data-docx-numbering="" contentEditable={false} style={{ marginRight: "0.5em", ...raise }}>
      {numberingText}
    </span>
  ) : null;
}

/** 段落的文字：各 run 的节点；该视图下没有可见内容时是空段占位。 */
export function paragraphBodyNode(
  block: DocxParagraphBlockModel,
  engine: DocxEngineLines | null,
  review: DocxReviewConfig,
  heights: DocxRunLineHeights | null,
  raise: CSSProperties | undefined,
  hasImages: boolean,
): ReactNode {
  return paragraphHasVisibleText(block.runs, review.layoutView) || hasImages ? (
    // 单 run 段落不包数组（数组子节点会多一层 Fragment fiber），DOM 相同。
    runSpans(block.runs, engine, review, heights, raise)
  ) : (
    // 空段：用段落标记 run 的字号/字体撑出正确的空行高度。气泡模式下整段文字被删的段在这里留定位点。
    <span
      style={{
        fontFamily: cssFontFamily(block.runs[0]?.style.fontFamily),
        fontSize: fontSizeValue(block.runs[0]?.style.sizeHalfPt),
        lineHeight: "inherit",
        ...raise,
      }}
    >
      {emptyParagraphBalloonAnchors(block.runs, review)}
      {"\u00a0"}
    </span>
  );
}
