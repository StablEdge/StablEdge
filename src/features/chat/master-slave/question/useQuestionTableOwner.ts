/**
 * 「这个对话有没有待确定表」：只有在 UI 上关联成主对话（thread_link 里挂着从对话）的对话才有。
 * 从对话不显示面板（它的问题记在主对话组里，由主对话的面板与左栏角标统计）；只靠 peer
 * 收发消息的普通对话、子代理线程一律没有，名下有历史记录也不显示。与宿主
 * `thread_question::scope::is_linked` 同一口径，面板显示与否只看是不是主对话。
 */
import { useEffect } from "react";
import { isSubagentThreadId } from "../../../../entities/chat/workerTypes";
import { useThreadLinkStore } from "../threadLinkStore";
import { isMaster } from "../threadLinkModel";
import { startQuestionSync, useQuestionStore } from "./questionStore";

/** 纯判断：有对话、不是子代理线程、且是主对话。 */
export function hasQuestionTable(threadId: string | null, isMasterThread: boolean): boolean {
  return Boolean(threadId) && !isSubagentThreadId(threadId) && isMasterThread;
}

/** 当前对话有待确定表时返回它的 id（表就记在它名下），否则 null。首次用到时读一次它名下的列表。 */
export function useQuestionTableOwner(threadId: string | null): string | null {
  const master = useThreadLinkStore((s) => Boolean(threadId && isMaster(s.groups, threadId)));
  const owner = threadId && hasQuestionTable(threadId, master) ? threadId : null;
  useEffect(() => startQuestionSync(), []);
  useEffect(() => {
    if (owner && !useQuestionStore.getState().byMaster[owner]?.loaded) {
      void useQuestionStore.getState().load(owner);
    }
  }, [owner]);
  return owner;
}
