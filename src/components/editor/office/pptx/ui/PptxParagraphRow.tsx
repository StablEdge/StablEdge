import { renderParagraph } from "../render/pptxTextRenderer";
import type { PptxParagraph } from "../model/pptxModel";
import type { PptxTextWrap } from "../model/pptxOoxmlStyle";
import type { ParagraphRunEdit } from "../editing/pptxCommit";
import {
  ESCAPE_KEY,
  isComposingKey,
  leaveEditingToPagingRoot,
} from "../../../../../features/editor/doc-key-paging";

export type { ParagraphRunEdit } from "../editing/pptxCommit";

interface PptxParagraphRowProps {
  slideIndex: number;
  shapeId: string;
  paragraph: PptxParagraph;
  isFirst: boolean;
  selected: boolean;
  scale: number;
  defaultColor: string;
  slideKey: number;
  fontScale: number;
  lineSpaceReduction: number;
  wrap: PptxTextWrap;
  onSelect: (slideIndex: number, shapeId: string, paragraphId: string) => void;
  onCommit: (
    slideIndex: number,
    shapeId: string,
    paragraphId: string,
    segments: ParagraphRunEdit[],
  ) => void;
}

/** 从可编辑容器读取各 run span 的当前文本，按 run_id 对齐（保留多 run 样式）。 */
function readSegments(root: HTMLElement, fallbackId: string): ParagraphRunEdit[] {
  const spans = root.querySelectorAll<HTMLElement>("[data-run-id]");
  if (spans.length === 0) {
    return [{ id: fallbackId, text: root.textContent ?? "" }];
  }
  return Array.from(spans).map((span) => ({
    id: span.dataset.runId ?? fallbackId,
    text: span.textContent ?? "",
  }));
}

/** 单段落行：仅承载就地编辑与选区事件；排版计算全部来自 render/pptxTextRenderer。 */
export function PptxParagraphRow({
  slideIndex,
  shapeId,
  paragraph,
  isFirst,
  selected,
  scale,
  defaultColor,
  slideKey,
  fontScale,
  lineSpaceReduction,
  wrap,
  onSelect,
  onCommit,
}: PptxParagraphRowProps) {
  const rendered = renderParagraph(paragraph, {
    scale,
    defaultColor,
    isFirst,
    fontScale,
    lineSpaceReduction,
    wrap,
  });

  const editable = (
    <div
      key={`${slideKey}-${paragraph.id}`}
      contentEditable
      suppressContentEditableWarning
      dir="ltr"
      onMouseDown={(e) => {
        e.stopPropagation();
        onSelect(slideIndex, shapeId, paragraph.id);
      }}
      onFocus={() => onSelect(slideIndex, shapeId, paragraph.id)}
      onKeyDown={(e) => {
        // 同 PowerPoint：Esc 退出文字编辑（失焦即提交），焦点回到画布，接着就能用方向键翻页。
        if (e.key !== ESCAPE_KEY || isComposingKey(e.nativeEvent)) return;
        e.preventDefault();
        e.stopPropagation();
        leaveEditingToPagingRoot(e.currentTarget);
      }}
      onBlur={(e) =>
        onCommit(
          slideIndex,
          shapeId,
          paragraph.id,
          readSegments(e.currentTarget, paragraph.runs[0]?.id ?? `${paragraph.id}-r0`),
        )
      }
      className={`rounded-sm outline-none ${selected ? "ring-1 ring-line" : ""}`}
      style={rendered.textStyle}
    >
      {rendered.runs.map((run) => (
        <span key={run.id} data-run-id={run.id} style={run.style}>
          {run.text}
        </span>
      ))}
    </div>
  );

  if (!rendered.bullet) return editable;
  return (
    <div style={rendered.bulletWrapperStyle ?? undefined}>
      <span
        contentEditable={false}
        style={{ color: rendered.bullet.color, fontSize: rendered.bullet.fontSizePx }}
      >
        {rendered.bullet.char}
      </span>
      {editable}
    </div>
  );
}
