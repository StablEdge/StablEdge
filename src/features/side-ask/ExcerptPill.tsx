import {
  EXCERPT_CHIP_CLASS,
  EXCERPT_TEXT_CLASS,
  excerptLabel,
  excerptTooltip,
} from "./excerptChip";
import type { ExcerptReference } from "./excerptReference";
import { revealExcerptSource } from "./revealExcerpt";
import { UserQuestionIcon } from "./userQuestionIcon";
import { ChatChip } from "../chat/chips/ChatChip";

/** 已发送气泡里的片段引用：双击在原对话里高亮并选中那段。 */
export function ExcerptPill({ reference }: { reference: ExcerptReference }) {
  return (
    <ChatChip
      kind="excerpt"
      onOpen={() => revealExcerptSource(reference)}
      title={excerptTooltip(reference)}
      className={EXCERPT_CHIP_CLASS}
    >
      <UserQuestionIcon size={13} className="shrink-0" />
      <span className={EXCERPT_TEXT_CLASS}>{excerptLabel(reference)}</span>
    </ChatChip>
  );
}
