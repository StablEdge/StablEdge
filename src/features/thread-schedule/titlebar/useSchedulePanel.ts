/**
 * 对话定时「全部未读」的取齐（挂在常驻的「消息」按钮上，见 `messages/message-center/useMessagePending.ts`）：
 * 宿主未读计数比已读到的未读多（第一页装不下）时翻页取齐，消息中心的定时条目与按钮件数才按全部未读算。
 * store 侧按计数去重，不跟随失败反复重试。
 *
 * 文件名与目录沿用原标题栏「定时」的（按钮和面板已删），导入方不用改路径。
 */
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useScheduleInboxStore } from "../inbox/inboxStore";
import { allUnreadRuns } from "../inbox/unreadRuns";

export function useUnreadRunsSync(): void {
  const { runs, unreadExtra, unreadTotal } = useScheduleInboxStore(
    useShallow((s) => ({ runs: s.runs, unreadExtra: s.unreadExtra, unreadTotal: s.unreadTotal })),
  );
  const known = useMemo(() => allUnreadRuns(runs, unreadExtra).length, [runs, unreadExtra]);
  useEffect(() => {
    if (known < unreadTotal) void useScheduleInboxStore.getState().loadUnreadRuns();
  }, [known, unreadTotal]);
}
