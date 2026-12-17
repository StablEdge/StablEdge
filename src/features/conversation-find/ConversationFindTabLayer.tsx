import type { ReactNode } from "react";
import { ConversationFindCapsule } from "./ConversationFindCapsule";

/**
 * 对话标签栏 + 查找胶囊：胶囊作为绝对定位的覆盖层叠在标签栏这一行上，
 * 不在对话区上方新开一行，打开 / 关闭时对话区高度不变。
 */
export function ConversationFindTabLayer({
  threadId,
  children,
}: {
  threadId: string | null;
  /** 标签栏本体。 */
  children: ReactNode;
}) {
  return (
    <div className="relative min-w-0 shrink-0" data-testid="conversation-tab-row">
      {children}
      <ConversationFindCapsule threadId={threadId} />
    </div>
  );
}
