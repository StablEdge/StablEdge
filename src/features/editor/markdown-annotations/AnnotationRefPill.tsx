import { MessageSquareText } from "../../../shared/ui/icons";
import {
  CHIP_LABEL_CLASS,
  CHIP_META_CLASS,
} from "../../../components/Chat/chatInput/chatInputClasses";
import {
  ANNOTATION_REF_CHIP_CLASS,
  annotationRefCount,
  annotationRefTooltip,
  revealAnnotationRef,
} from "./annotationRefChip";
import { annotationRefFileName, type AnnotationReference } from "./annotationReference";
import { ChatChip } from "../../chat/chips/ChatChip";

/** 已发送气泡里的标注引用：双击跳回文件里的第一条标注。 */
export function AnnotationRefPill({ reference }: { reference: AnnotationReference }) {
  return (
    <ChatChip
      kind="annotation-ref"
      onOpen={() => revealAnnotationRef(reference)}
      title={annotationRefTooltip(reference)}
      className={ANNOTATION_REF_CHIP_CLASS}
    >
      <MessageSquareText size={13} className="shrink-0" />
      <span className={CHIP_LABEL_CLASS}>{annotationRefFileName(reference)}</span>
      <span className={CHIP_META_CLASS}>{annotationRefCount(reference)}</span>
    </ChatChip>
  );
}
