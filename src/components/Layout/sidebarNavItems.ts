import { BUILD_CAPS } from "../../platform/buildFlavor";
import { ICON_SLOT, type IconSlot } from "../../shared/ui/icons";
import type { SidebarTab } from "./layoutPrefs";

/** 一级菜单图标走图标位（nav.*），主题可以按位置单独换；默认图标登记在 iconSlots.ts。 */
const NAV_ITEMS = [
  { id: "chat", slot: ICON_SLOT.NAV_CHAT, labelKey: "nav.chat" },
  { id: "kb", slot: ICON_SLOT.NAV_KB, labelKey: "nav.kb" },
  { id: "skills", slot: ICON_SLOT.NAV_SKILLS, labelKey: "nav.skills" },
  { id: "task", slot: ICON_SLOT.NAV_AUTOMATION, labelKey: "nav.automation" },
  { id: "issues", slot: ICON_SLOT.NAV_ISSUES, labelKey: "nav.issues" },
  // 没有账号体系的形态（Me）里「团队」容易读成人的团队，写明是 Agent 团队。
  {
    id: "team",
    slot: ICON_SLOT.NAV_TEAM,
    labelKey: BUILD_CAPS.ACCOUNT_LOGIN ? "nav.team" : "nav.agentTeam",
  },
  { id: "remote-control", slot: ICON_SLOT.NAV_REMOTE_CONTROL, labelKey: "nav.remoteControl" },
] as const satisfies ReadonlyArray<{
  id: SidebarTab;
  slot: IconSlot;
  labelKey: string;
}>;

/** 关掉能力位的入口不显示（Me 不显示「Agent 团队」）。 */
export const VISIBLE_NAV_ITEMS = NAV_ITEMS.filter(
  (item) => item.id !== "team" || BUILD_CAPS.AGENT_TEAM,
);

export const SIDEBAR_NAV_ICON_SIZE = 18;

/**
 * 一级菜单的行高与行距——图标栏与悬浮面板**必须**共用这一份。
 *
 * 两边内容不同（一边只有图标，一边图标带文字），行高若交给内容自己撑，收起态由 18px 图标
 * 决定、展开态由文字行高决定，每行差两三像素，五个菜单项累积下来肉眼可见地错位。写死行高
 * 才能让悬浮面板里的菜单和左侧图标栏逐行对齐。
 */
export const SIDEBAR_NAV_ROW_HEIGHT_CLASS = "h-10";
export const SIDEBAR_NAV_ROW_GAP_CLASS = "space-y-0.5";

/** 一级菜单行的完整 class；`expanded` 决定图标居中还是图标 + 文字左对齐。 */
export function sidebarNavRowClass(active: boolean, expanded: boolean): string {
  const state = active
    ? "bg-surface-active text-fg font-medium"
    : "text-fg-history-inactive hover:bg-surface-hover hover:text-fg";
  const align = expanded ? "px-3" : "justify-center px-0";
  return `relative flex w-full items-center gap-3 whitespace-nowrap rounded-lg text-body transition-colors ${SIDEBAR_NAV_ROW_HEIGHT_CLASS} ${state} ${align}`;
}
