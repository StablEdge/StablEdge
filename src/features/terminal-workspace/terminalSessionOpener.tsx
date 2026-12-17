import { useCallback, useState, type ReactNode } from "react";
import { readChatPaneVisibility } from "../chat-workspace/chatPaneVisibility";
import { TerminalPeekModal } from "./TerminalPeekModal";
import { focusTerminalSession } from "./terminalSessionFocus";

/**
 * 从对话卡片打开 agent 的常驻终端：终端区开着就切过去聚焦，没开就弹一个临时终端。
 * 返回的 `element` 由调用方渲染（弹窗挂在卡片旁边，卡片卸载时一起关）。
 */
export function useTerminalSessionOpener(): {
  open: (shellId: string) => void;
  element: ReactNode;
} {
  const [peekShellId, setPeekShellId] = useState<string | null>(null);
  const open = useCallback((shellId: string) => {
    if (readChatPaneVisibility().terminal) {
      focusTerminalSession(shellId);
    } else {
      setPeekShellId(shellId);
    }
  }, []);
  const element = peekShellId ? (
    <TerminalPeekModal shellId={peekShellId} onClose={() => setPeekShellId(null)} />
  ) : null;
  return { open, element };
}
