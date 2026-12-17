import { MousePointerClick } from "../../../shared/ui/icons";
import {
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import {
  HTML_ANNOTATION_CHIP_CLASS,
  htmlAnnotationLabel,
  htmlAnnotationMeta,
  htmlAnnotationTooltip,
  revealHtmlAnnotation,
} from "./htmlAnnotationChip";
import type { HtmlAnnotation } from "./htmlAnnotationReference";
import { ChatChip } from "../../chat/chips/ChatChip";

/** 已发送气泡里的 HTML 注释：双击打开被注释的文件。 */
export function HtmlAnnotationPill({ annotation }: { annotation: HtmlAnnotation }) {
  return (
    <ChatChip
      kind="html-annotation"
      onOpen={() => revealHtmlAnnotation(annotation)}
      title={htmlAnnotationTooltip(annotation)}
      className={HTML_ANNOTATION_CHIP_CLASS}
    >
      <MousePointerClick size={13} className="shrink-0" />
      <span className={CHIP_LABEL_CLASS}>{htmlAnnotationLabel(annotation)}</span>
      <span className={CHIP_META_CLASS}>{htmlAnnotationMeta(annotation)}</span>
    </ChatChip>
  );
}
