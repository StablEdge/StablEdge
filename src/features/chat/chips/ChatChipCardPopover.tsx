import { useState, type ReactNode } from "react";
import { DropdownShell } from "../../../shared/ui/overlay";
import { CHAT_CHIP_ATTR, type ChatChipKind } from "./chatChipMarker";
import type { ChipHoverCard } from "./useChipHoverCard";

/** 悬停卡面板：宽 300、内边距 12、12px 字；浮层底色与阴影沿用聊天下拉面板。 */
export const CHIP_CARD_PANEL_CLASS =
  "w-[18.75rem] rounded-chat-panel bg-surface-overlay p-3 shadow-chat-pop text-caption text-fg";
/** 卡片与包裹的间距（px）。 */
const CHIP_CARD_OFFSET_PX = 8;

export interface ChatChipCardPopoverProps {
  card: ChipHoverCard;
  kind: ChatChipKind;
  /** 卡片内容；参数是锚定的包裹（收起动画期间仍是上一个包裹）。 */
  children: (anchor: HTMLElement) => ReactNode;
}

/**
 * 包裹悬停卡的浮层：气泡与输入框共用。卡片默认在包裹上方，放不下时由定位层翻到下方；
 * 指针移进卡片不收，离开后按状态机的空档收起。
 */
export function ChatChipCardPopover({ card, kind, children }: ChatChipCardPopoverProps) {
  // 收起时锚点已经置空，动画播完前仍贴着上一个包裹、内容不变。
  const [lastAnchor, setLastAnchor] = useState<HTMLElement | null>(card.anchor);
  if (card.anchor && card.anchor !== lastAnchor) setLastAnchor(card.anchor);
  const anchor = card.anchor ?? lastAnchor;
  return (
    <DropdownShell
      within="panel"
      open={card.anchor !== null}
      onOpenChange={(next) => {
        if (!next) card.close();
      }}
      role="dialog"
      placement="top-start"
      offset={CHIP_CARD_OFFSET_PX}
      positionReference={anchor}
      className={CHIP_CARD_PANEL_CLASS}
      // 卡片 portal 到 body，但 React 事件仍沿组件树冒到气泡正文 / 输入框：打上包裹标记并截断。
      floatingProps={{
        [CHAT_CHIP_ATTR]: kind,
        onClick: (event) => event.stopPropagation(),
        onDoubleClick: (event) => event.stopPropagation(),
        onMouseDown: (event) => event.stopPropagation(),
        onMouseEnter: card.holdOpen,
        onMouseLeave: card.hoverLeave,
      }}
    >
      {anchor ? children(anchor) : null}
    </DropdownShell>
  );
}
