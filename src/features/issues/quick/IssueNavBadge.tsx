/**
 * 侧栏「待办任务」那一行的黄色角标；其余导航项不渲染。展开时放行尾，收起时挂在图标上（宿主用
 * `UNREAD_BADGE_ICON_HOST_CLASS` 包住图标）。
 * 用 `UnreadBadge` 与 `useTodoCount`；标题栏「消息」按钮悬停提示里的「待办 N 件」是同一个数。
 */
import { UnreadBadge } from "../../../shared/ui/UnreadBadge";
import { UNREAD_BADGE_PLACEMENT, UNREAD_BADGE_TONE } from "../../../shared/ui/unreadBadgeConstants";
import { ISSUES_NAV_ID } from "./constants";
import { useTodoCount } from "./todoCount";

export interface IssueNavBadgeProps {
  navId: string;
  expanded: boolean;
}

export function IssueNavBadge({ navId, expanded }: IssueNavBadgeProps) {
  const count = useTodoCount();
  if (navId !== ISSUES_NAV_ID) return null;
  return (
    <UnreadBadge
      count={count}
      tone={UNREAD_BADGE_TONE.WARNING}
      placement={expanded ? UNREAD_BADGE_PLACEMENT.INLINE : UNREAD_BADGE_PLACEMENT.ICON}
    />
  );
}
