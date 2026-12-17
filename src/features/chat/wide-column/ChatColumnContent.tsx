import type { ReactNode, Ref } from "react";
import type { ChatColumnLayout } from "./useChatColumnTier";

interface ChatColumnContentProps {
  ref: Ref<HTMLDivElement>;
  column: ChatColumnLayout;
  children: ReactNode;
}

/** 消息列表的内容列：按对话区宽度档限宽（`max-w-chat` 读根节点上的 CSS 变量）。 */
export function ChatColumnContent({ ref, column, children }: ChatColumnContentProps) {
  return (
    <div ref={ref} className={column.className}>
      {children}
    </div>
  );
}
