/**
 * 时间线要定位的那一条（待办历史 F3b）：点「已结束 · 派出未成」的记录行、或详情右栏的派出记录小卡时记下
 *（任务 id + 历史 id），详情的时间线据此切回「全部」、画到那一条、高亮展开并滚到眼前。
 * `seq` 每点一次加一：同一条再点也会重新滚过去。换了任务就不再生效（只认同一任务 id）。
 */
import { create } from "zustand";

export interface TimelineAnchor {
  issueId: string;
  historyId: string;
  seq: number;
}

interface TimelineAnchorState {
  anchor: TimelineAnchor | null;
  focus: (issueId: string, historyId: string) => void;
  /** 照常打开任务（点任务行、↑↓、别处跳过来）时清掉，免得再打开时还高亮上次那条。 */
  clear: () => void;
}

/** 只增不减（清掉后也不回零），时间线拿它判断是不是新的一次定位。 */
let lastSeq = 0;

export const useTimelineAnchorStore = create<TimelineAnchorState>()((set) => ({
  anchor: null,
  focus: (issueId, historyId) => {
    lastSeq += 1;
    set({ anchor: { issueId, historyId, seq: lastSeq } });
  },
  clear: () => set({ anchor: null }),
}));

/** 这条任务要定位的那一条；没有或是别的任务的为 null。 */
export function anchorOfIssue(anchor: TimelineAnchor | null, issueId: string) {
  return anchor && anchor.issueId === issueId ? anchor : null;
}
