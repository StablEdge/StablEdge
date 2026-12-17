import type { ReactNode } from "react";
import { ICON_SLOT, SlotIcon } from "../../../shared/ui/icons";
import type { Thread } from "../../../entities/chat/types";
import { SIDEBAR_ROW_ICON_SIZE } from "./rowGeometry";

/** 行首图标统一的淡色；主从行的网络图标、从对话状态点由调用方经 iconSlot 自带颜色。 */
const LEAD_ICON_CLASS = "shrink-0 text-fg-subtle";

/** 子任务转成的对话（宿主 thread_promote 在 forked_from 里记了原子任务对话）。 */
export function isSubagentThread(thread: Thread): boolean {
  return Boolean(thread.forkedFrom?.subagentThreadId);
}

/**
 * 侧栏对话行的行首图标，沿用「只有少数几种对话才显示图标」的规则（用户 05:17）：
 * 子任务转成的对话 → 机器人（Q341）；挂在原对话下的 fork 子行 → 分叉；旧版备份对话 → 分支；其余不画。
 * 主从对话的网络图标与从对话状态点由 MasterThreadRow 经 iconSlot 传入，不走这里。
 *
 * 只看对话的静态类型（用户 11-08 16:09）：返回 null 的行不占图标格，文字直接落在图标格起点，
 * 所以这里不能放任何会随状态变化的内容。置顶图钉因此不在行首，改跟在标题后（SidebarThreadItem）；
 * 运行中 / 未读在行尾状态位。
 */
export function threadLeadIcon(thread: Thread, isForkKid: boolean): ReactNode {
  if (isSubagentThread(thread)) {
    return (
      <SlotIcon
        slot={ICON_SLOT.SIDEBAR_THREAD_SUBAGENT}
        size={SIDEBAR_ROW_ICON_SIZE}
        className={LEAD_ICON_CLASS}
        aria-hidden="true"
        data-testid="sidebar-thread-lead-bot"
      />
    );
  }
  if (isForkKid) {
    return (
      <SlotIcon
        slot={ICON_SLOT.SIDEBAR_THREAD_FORK}
        size={SIDEBAR_ROW_ICON_SIZE}
        className={LEAD_ICON_CLASS}
        aria-hidden="true"
        data-testid="sidebar-thread-lead-fork"
      />
    );
  }
  if (thread.id.startsWith("thread-bak-")) {
    return (
      <SlotIcon
        slot={ICON_SLOT.SIDEBAR_THREAD_BACKUP}
        size={SIDEBAR_ROW_ICON_SIZE}
        className="shrink-0"
        aria-hidden="true"
        data-testid="sidebar-thread-lead-backup"
      />
    );
  }
  return null;
}
