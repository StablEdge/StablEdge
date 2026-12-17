import { useTranslation } from "react-i18next";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { AppDivider } from "../../shared/ui/AppDivider";
import { SlotIcon } from "../../shared/ui/icons";
import { SIDEBAR_GUTTER_CLASS } from "../../shared/ui/sidebarGutter";
import { UNREAD_BADGE_ICON_HOST_CLASS } from "../../shared/ui/unreadBadgeConstants";
import { AccountMenu } from "../../features/account-menu";
import { MeSidebarFooter } from "../../features/me-core/usage/MeSidebarFooter";
import { BUILD_CAPS } from "../../platform/buildFlavor";
import { PluginNavEntries } from "../../features/plugin-pages";
import { IssueNavBadge } from "../../features/issues/quick/IssueNavBadge";
import { RemoteControlNavBadge } from "../../features/remote-control/RemoteControlNavBadge";
import { ThreadScheduleNavBadge } from "../../features/thread-schedule/inbox/ThreadScheduleNavBadge";
import { ChatSidebar } from "./workspaceSidebar/ChatSidebar";
import type { SidebarTab } from "./layoutPrefs";
import {
  SIDEBAR_NAV_ICON_SIZE,
  SIDEBAR_NAV_ROW_GAP_CLASS,
  VISIBLE_NAV_ITEMS,
  sidebarNavRowClass,
} from "./sidebarNavItems";
import { USAGE_INTRO_TARGET_NAV, usageIntroNavTarget } from "../../features/usage-intro";
import { useThemeSidebarWidth } from "../../features/theme/store/useThemeLayoutMetrics";

/**
 * 主窗口左侧栏：一级导航 + 对话会话抽屉（仅对话页展开时）+ 底部用户菜单。
 *
 * 纯应用 chrome：只读取登录态展示，业务交互（页面切换 / 折叠）由上层 `AppLayout`
 * 通过回调注入，便于 `AppLayout` 保持薄壳。
 *
 * 这是**停靠在布局流里**的那一份，展开 280px（用户主题可改）/ 收起 56px 图标栏。窗口窄到放不下展开态时
 * 这里只剩图标栏，完整内容由 `ChatSidebarFloatingLayer` 用它自己的一套 UI 叠在内容列上；
 * 两边共用 `sidebarNavItems` 的行几何，菜单项才会逐行对齐。指针事件用于触发那个悬浮层。
 * 侧栏对齐网格（rowGeometry.ts）混用 rem 与像素，所以整栏挂 DENSITY_FIXED_CLASS，不随主题密度缩放。
 */
export function MainNavSidebar({
  expanded,
  activeTab,
  setActiveTab,
  onPointerEnter,
  onPointerLeave,
}: {
  /** 是否显示完整内容（导航文字 + 会话抽屉）；否则只留一条图标栏。 */
  expanded: boolean;
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
}) {
  const { t } = useTranslation("shell");
  const expandedWidth = useThemeSidebarWidth();

  return (
    <aside
      data-usage-intro-target={USAGE_INTRO_TARGET_NAV}
      onContextMenu={(event) => event.preventDefault()}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      style={expanded ? { width: expandedWidth } : undefined}
      className={`${DENSITY_FIXED_CLASS} sd-system-ui relative z-20 flex shrink-0 flex-col overflow-x-clip overflow-y-visible bg-transparent transition-[width] duration-200 ${
        expanded ? "" : "w-14"
      }`}
    >
      <nav className={`${SIDEBAR_NAV_ROW_GAP_CLASS} ${SIDEBAR_GUTTER_CLASS} pb-2 pt-0`}>
        {VISIBLE_NAV_ITEMS.map(({ id, slot, labelKey }) => {
          const label = t(labelKey);
          // 展开时角标跟在文字后的行尾，收起时挂在图标右上角（不再挂整行的角）。
          const badges = (
            <>
              <IssueNavBadge navId={id} expanded={expanded} />
              <RemoteControlNavBadge navId={id} expanded={expanded} />
              <ThreadScheduleNavBadge navId={id} expanded={expanded} />
            </>
          );
          return (
            <button
              key={id}
              data-usage-intro-target={usageIntroNavTarget(id)}
              onClick={() => setActiveTab(id)}
              className={sidebarNavRowClass(activeTab === id, expanded)}
              title={expanded ? undefined : label}
            >
              <span className={UNREAD_BADGE_ICON_HOST_CLASS}>
                <SlotIcon slot={slot} size={SIDEBAR_NAV_ICON_SIZE} className="shrink-0" />
                {!expanded && badges}
              </span>
              {expanded && <span className="whitespace-nowrap">{label}</span>}
              {expanded && badges}
            </button>
          );
        })}
        <PluginNavEntries activeTab={activeTab} setActiveTab={setActiveTab} expanded={expanded} />
      </nav>

      {expanded && activeTab === "chat" && <ChatSidebar />}

      {!(expanded && activeTab === "chat") && <div className="flex-1" />}

      <AppDivider />
      {/* Me 没有账号：底部换成用量卡 +「设置」（P-030），团队版账户菜单不动。 */}
      {BUILD_CAPS.LOCAL_USAGE_LEDGER ? (
        <MeSidebarFooter sidebarOpen={expanded} onOpenSettings={() => setActiveTab("settings")} />
      ) : (
        <AccountMenu sidebarOpen={expanded} onOpenSettings={() => setActiveTab("settings")} />
      )}
    </aside>
  );
}
