import type { ContextReference } from "../../entities/chat";
import {
  CHIP_BASE_CLASS,
  CHIP_LABEL_CLASS,
  contextRefChipStyle,
  contextRefTooltip,
  CONTEXT_REF_ICON_SVG_HTML,
} from "./chatInput";
import { revealContextReference } from "../editor/revealContextReference";
import { ChatChip } from "../../features/chat/chips/ChatChip";

/** 已发送气泡里的工作区对象引用 pill：与输入框 chip 同色同图标，双击回跳。 */
export function ContextReferencePill({ reference }: { reference: ContextReference }) {
  return (
    <ChatChip
      kind="context-ref"
      onOpen={() => revealContextReference(reference)}
      title={contextRefTooltip(reference)}
      className={`${CHIP_BASE_CLASS} cursor-pointer`}
      style={contextRefChipStyle(reference.kind)}
    >
      <span
        className="inline-flex shrink-0 items-center"
        dangerouslySetInnerHTML={{ __html: CONTEXT_REF_ICON_SVG_HTML[reference.kind] }}
      />
      <span className={CHIP_LABEL_CLASS}>{reference.title}</span>
    </ChatChip>
  );
}
