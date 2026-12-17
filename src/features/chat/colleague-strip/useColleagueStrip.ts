/**
 * 同事提示条的取数：把铃铛的通知快照和待接受列表汇成条目，并判断这个对话里此刻要不要显示。
 * 只读各个 store，不发任何命令。
 */
import { useEffect, useMemo } from "react";
import { useChatStore } from "../../../stores/chatStore";
import { TEAM_SHARE } from "../../../flavor/teamShare";
import { useIntakeStore } from "../../issues/intake/intakeStore";
import { useIssuesStore } from "../../issues/issuesStore";
import { useNotificationStore } from "../../notifications/notificationStore";
import { useOsStripStore } from "../../os-notify/osStripStore";
import {
  collectStripItems,
  hasArrivalSince,
  stripIntakeItems,
  type ColleagueStripItem,
} from "./stripItems";
import { useColleagueStripStore } from "./stripStore";

/**
 * 记下待接受列表的基线（第一次读到时已有的单不算新到）。挂在输入框上方提示区的最外层：提示条
 * 没显示（空白新对话、额度用尽）时也要记，否则这期间新到的单会被当成积压的。
 */
export function useColleagueStripIntakeWatch(): void {
  const listing = useIntakeStore((state) => state.listing);
  const observeIntake = useColleagueStripStore((state) => state.observeIntake);
  useEffect(() => observeIntake(listing), [listing, observeIntake]);
}

/**
 * 这个对话里要显示的条目（时间从新到旧）；不显示返回 null。
 *
 * 不显示的情况：没有未读条目；点过 × 之后还没有新的到达；空白新对话（那里已有待办卡，发出第一条
 * 消息后才出现）；子代理的对话。提示条是账号级的，换一个有内容的对话照样显示同一批条目。
 */
export function useColleagueStrip(threadId: string): readonly ColleagueStripItem[] | null {
  const hasContent = useChatStore((state) => (state.segmentsByThread[threadId]?.length ?? 0) > 0);
  const isSubagent = useChatStore((state) => Boolean(state.subagentTabs?.[threadId]));
  const notifications = useNotificationStore((state) => state.items);
  const neutralized = TEAM_SHARE.useNeutralizedEntries();
  const issues = useIssuesStore((state) => state.issues);
  const listing = useIntakeStore((state) => state.listing);
  const baseline = useColleagueStripStore((state) => state.intakeBaseline);
  const read = useColleagueStripStore((state) => state.intakeRead);
  const dismissed = useColleagueStripStore((state) => state.dismissed);
  const os = useOsStripStore((state) => state.entries);
  const items = useMemo(
    () =>
      collectStripItems({
        notifications,
        neutralized,
        issues,
        intake: stripIntakeItems(listing, baseline, read),
        os,
      }),
    [notifications, neutralized, issues, listing, baseline, read, os],
  );
  if (!hasContent || isSubagent || items.length === 0) return null;
  return hasArrivalSince(items, dismissed) ? items : null;
}
