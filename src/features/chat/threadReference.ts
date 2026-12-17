/**
 * 侧栏对话历史右键「引用到新对话」：新开一条对话，把被引用的对话落成输入框里的
 * `<conversation:...>` 引用 chip。
 *
 * 不走投递拖拽的 drop 目标：那条路要靠光标命中输入框，菜单点击没有落点；改为按
 * threadId 定向写入，新对话视图还没挂载时由 `queueComposerInsert` 等它挂载后补写。
 */
import { buildContextReference } from "../../components/Chat/chatInput/contextReference";
import { useChatStore } from "../../stores/chatStore";
import { queueComposerInsert } from "./composerInsert";

export function referenceThreadInNewChat(input: {
  id: string;
  title: string;
  workspaceUuid?: string | null;
}): void {
  const ref = buildContextReference({
    kind: "conversation",
    title: input.title,
    target: input.id,
  });
  if (!ref) return;
  const threadId = useChatStore.getState().createThread(input.workspaceUuid ?? null);
  queueComposerInsert(threadId, [{ kind: "contextRef", ref }]);
}
