/** 按对话 id 取当前标题（与 id 同序；找不到的为空串），只在这些标题变化时重渲染。 */
import { useShallow } from "zustand/react/shallow";
import { useChatStore } from "../../../stores/chatStore";

export function useThreadTitles(threadIds: readonly string[]): string[] {
  return useChatStore(
    useShallow((s) =>
      threadIds.map((id) => s.threads.find((thread) => thread.id === id)?.title ?? ""),
    ),
  );
}
