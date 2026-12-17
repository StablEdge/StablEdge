import { useTranslation } from "react-i18next";
import { DENSITY_FIXED_CLASS } from "../../shared/theme/constants";
import { SIDEBAR_GUTTER_CLASS, SIDEBAR_GUTTER_TIGHT_CLASS } from "../../shared/ui/sidebarGutter";
import { useOverlayBrowserAvoidance } from "../../shared/ui/overlay/browserAvoidance";
import { useSidebarFloatingOpen, useSidebarFloatingStore } from "../../stores/sidebarFloatingStore";
import { ChatSidebar } from "./workspaceSidebar/ChatSidebar";
import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { ERROR_REGION } from "../../app/shell/regionErrorConstants";
import { PluginNavFloatingEntries } from "../../features/plugin-pages";
import { IssueNavBadge } from "../../features/issues/quick/IssueNavBadge";
import { RemoteControlNavBadge } from "../../features/remote-control/RemoteControlNavBadge";
import { ThreadScheduleNavBadge } from "../../features/thread-schedule/inbox/ThreadScheduleNavBadge";
import { useThemeSidebarWidth } from "../../features/theme/store/useThemeLayoutMetrics";
import type { SidebarTab } from "./layoutPrefs";
import {
  SIDEBAR_NAV_ROW_GAP_CLASS,
  SIDEBAR_NAV_ROW_HEIGHT_CLASS,
  VISIBLE_NAV_ITEMS,
} from "./sidebarNavItems";

/** 悬浮层与工作区上下边缘直接对齐；与停靠侧栏一样不随主题密度缩放，行才对得上图标栏。 */
const LAYER_PAD_CLASS = `${DENSITY_FIXED_CLASS} pt-0`;

/**
 * 与工作区容器同款的圆角灰底卡片。
 *
 * 卡片自带边框，沿用停靠侧栏那 8px 留白会让选中高亮显得又肥又靠边，这里收窄成 4px：
 * 高亮块比停靠态小一圈，两侧也留出一线缝。
 */
const CARD_CLASS = `sd-system-ui pointer-events-auto flex h-full flex-col overflow-hidden rounded-lg border border-line bg-sidebar-floating shadow-xl backdrop-blur-2xl ${SIDEBAR_GUTTER_TIGHT_CLASS}`;

/**
 * 高亮块相对菜单行的纵向缩进，配合 4px 的卡片 gutter 让它四边留白一致。
 *
 * 缩的是高亮、不是行：`h-10` 撑住的外框仍是那 40px（Tailwind 全局 `border-box`，内边距
 * 不会把行撑高），所以每条文字和左侧图标栏的图标依然在同一水平线上，只是被点亮的那块比
 * 整行小一圈，不再显得又肥又顶边。
 */
const NAV_HIGHLIGHT_INSET_CLASS = "py-1";

/** 高亮块自身：悬停态挂在外层按钮的 `group` 上，缩进后的它仍响应整行的指针。 */
function navHighlightClass(active: boolean): string {
  const state = active
    ? "bg-surface-active text-fg font-medium"
    : "text-fg-history-inactive group-hover:bg-surface-hover group-hover:text-fg";
  return `flex h-full w-full items-center whitespace-nowrap rounded-lg px-3 text-body transition-colors ${state}`;
}

/**
 * 侧栏的悬浮形态：窗口窄到放不下停靠展开态时，展开才有的内容改成叠在内容列之上。
 *
 * 只补图标栏放不下的那部分——菜单文字和会话列表。图标和底部头像在图标栏上一直看得见，
 * 这里不再重复。
 *
 * 挂在内容列（`AppLayout` 里那个装着所有一级页面的容器）这一层，而不是钻进对话工作区
 * 内部：布局树、拖块、显隐、最小尺寸推导那套逻辑完全不知道它的存在，因此不会因为多出
 * 一块内容而改变分屏比例。
 *
 * UI 自成一套，不复用停靠态的排版——两边的容器（透明侧栏 vs 圆角卡片）和留白本就不同。
 * 唯一共享的是 `sidebarNavItems` 里的行几何：菜单行高写死在那份常量里，悬浮面板的菜单
 * 才会和左侧图标栏逐行对齐，而不是各自被内容撑出不同行距、越往下错得越多。
 */
export function ChatSidebarFloatingLayer({
  activeTab,
  setActiveTab,
}: {
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
}) {
  const { t } = useTranslation("shell");
  const open = useSidebarFloatingOpen();
  const onPointerEnter = useSidebarFloatingStore((s) => s.hoverEnter);
  const onPointerLeave = useSidebarFloatingStore((s) => s.hoverLeave);
  const width = useThemeSidebarWidth();

  // 内嵌浏览器是原生子 WebView，在系统合成层永远画在主 WebView 之上，DOM 盖不住它。
  // 悬浮层打开期间把可见的浏览器标签挂起，否则最左侧是浏览器时它会被整片顶掉。
  useOverlayBrowserAvoidance(open);

  if (!open) return null;

  return (
    <div className={`pointer-events-none absolute inset-0 z-30 ${LAYER_PAD_CLASS}`}>
      <div
        className={CARD_CLASS}
        style={{ width }}
        onContextMenu={(event) => event.preventDefault()}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        {/* 只留文字：图标就在紧贴左侧的图标栏上，同一行再画一遍是重复的。 */}
        <nav className={`${SIDEBAR_NAV_ROW_GAP_CLASS} ${SIDEBAR_GUTTER_CLASS} pb-2 pt-0`}>
          {VISIBLE_NAV_ITEMS.map(({ id, labelKey }) => (
            <button
              key={id}
              onClick={() => setActiveTab(id)}
              className={`group flex w-full items-center ${SIDEBAR_NAV_ROW_HEIGHT_CLASS} ${NAV_HIGHLIGHT_INSET_CLASS}`}
            >
              <span className={navHighlightClass(activeTab === id)}>
                {t(labelKey)}
                <IssueNavBadge navId={id} expanded />
                <RemoteControlNavBadge navId={id} expanded />
                <ThreadScheduleNavBadge navId={id} expanded />
              </span>
            </button>
          ))}
          <PluginNavFloatingEntries
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            expanded
            floating={{
              rowClassName: `group flex w-full items-center ${SIDEBAR_NAV_ROW_HEIGHT_CLASS} ${NAV_HIGHLIGHT_INSET_CLASS}`,
              highlightClassName: navHighlightClass,
            }}
          />
        </nav>

        {/* 不放用户栏：图标栏底部那颗头像一直露在外面，点它就能开账户菜单，这里再摆一份
            只是把抽屉撑长。 */}
        {activeTab === "chat" ? (
          <RegionErrorBoundary region={ERROR_REGION.SIDEBAR_FLOATING}>
            <ChatSidebar />
          </RegionErrorBoundary>
        ) : (
          <div className="flex-1" />
        )}
      </div>
    </div>
  );
}
