import { useCallback } from "react";
import type { ThreadMemoryEntry } from "../../../generated/commands";
import { ThreadMemoryButton } from "./ThreadMemoryButton";
import { upgradeThreadMemory } from "./upgradeThreadMemory";
import { useThreadMemory } from "./useThreadMemory";

/** 输入框上沿的「本对话记忆」入口：读写这条对话的会话级记忆，升级交给 Agent 走审批。 */
export function ChatThreadMemoryButton({ threadId }: { threadId: string }) {
  const memory = useThreadMemory(threadId);
  const onUpgrade = useCallback(
    (entry: ThreadMemoryEntry) => {
      upgradeThreadMemory(threadId, entry);
    },
    [threadId],
  );
  return <ThreadMemoryButton memory={memory} onUpgrade={onUpgrade} />;
}
