import { useEffect } from "react";
import { startQuestionSync, useQuestionStore } from "./questionStore";

/** 主对话的待答数；首次用到时读一次问题表，之后跟着宿主变更事件走。 */
export function useMasterPendingCount(masterId: string): number {
  const count = useQuestionStore((s) => s.byMaster[masterId]?.pendingCount ?? 0);
  useEffect(() => startQuestionSync(), []);
  useEffect(() => {
    if (!useQuestionStore.getState().byMaster[masterId]?.loaded) {
      void useQuestionStore.getState().load(masterId);
    }
  }, [masterId]);
  return count;
}
