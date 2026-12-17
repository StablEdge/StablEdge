/**
 * 侧栏「自动化节点」那一行的未读角标：对话定时运行记录的未读总数（宿主计数）+ 定时工作流
 * 没看过的条目数（用户 11-16 定，口径同消息中心「定时」页签里的工作流条目：失败一次一条、
 * 成功按工作流 · 某天一条）。两处共用同一份看过状态，在哪边看过两边一起减。
 * 位置档位同「待办任务」角标：展开在行尾、收起挂在图标右上角；其余导航项不渲染。
 */
import { UnreadBadge } from "../../../shared/ui/UnreadBadge";
import { UNREAD_BADGE_PLACEMENT } from "../../../shared/ui/unreadBadgeConstants";
import { useWorkflowCenterCount } from "../../task/schedule/useWorkflowSchedulePanel";
import { TASK_NAV_ID } from "./constants";
import { useScheduleInboxStore } from "./inboxStore";

export interface ThreadScheduleNavBadgeProps {
  navId: string;
  expanded: boolean;
}

export function ThreadScheduleNavBadge({ navId, expanded }: ThreadScheduleNavBadgeProps) {
  const threadUnread = useScheduleInboxStore((s) => s.unreadTotal);
  const workflowFresh = useWorkflowCenterCount();
  const count = threadUnread + workflowFresh;
  if (navId !== TASK_NAV_ID) return null;
  return (
    <UnreadBadge
      count={count}
      placement={expanded ? UNREAD_BADGE_PLACEMENT.INLINE : UNREAD_BADGE_PLACEMENT.ICON}
    />
  );
}
