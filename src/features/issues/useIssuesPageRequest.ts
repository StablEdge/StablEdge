import { useEffect } from "react";
import { usePendingOffersStore } from "./colleague/pendingOffersStore";
import { useIntakeStore } from "./intake/intakeStore";
import { useIssuesPageRequestStore } from "./issuesPageRequestStore";
import type { IssueListView } from "./list/constants";

export interface IssuesPageRequestHandlers {
  setView: (view: IssueListView) => void;
  select: (id: string) => void;
  startCreate: () => void;
}

/**
 * 待办页取走「打开待办页」请求：切视图、选中待接入（弹出接入弹窗）/ 待接受的派任务（弹出任务卡）/
 * 打开任务、或打开新建对话框。
 */
export function useIssuesPageRequest({ setView, select, startCreate }: IssuesPageRequestHandlers) {
  const seq = useIssuesPageRequestStore((state) => state.seq);
  useEffect(() => {
    const pending = useIssuesPageRequestStore.getState().take();
    if (!pending) return;
    if (pending.tab) setView(pending.tab);
    if (pending.intakeId) useIntakeStore.getState().select(pending.intakeId);
    if (pending.offerId) usePendingOffersStore.getState().select(pending.offerId);
    if (pending.issueId) select(pending.issueId);
    if (pending.create) startCreate();
  }, [seq, setView, select, startCreate]);
}
