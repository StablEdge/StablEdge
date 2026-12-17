import { RegionErrorBoundary } from "../../app/shell/RegionErrorBoundary";
import { RegionErrorPanel } from "../../app/shell/RegionErrorPanel";
import { ERROR_REGION } from "../../app/shell/regionErrorConstants";
import { MainNavSidebar } from "./MainNavSidebar";
import { SIDEBAR_DOCK } from "./sidebarDocking";
import { useSidebarPresentation } from "./useSidebarPresentation";
import type { SidebarTab } from "./layoutPrefs";

export interface MainNavSidebarRegionProps {
  /** 用户在标题栏点出来的展开意图。 */
  sidebarOpen: boolean;
  /**
   * 展开侧栏还能停靠在布局流里的整窗最小宽度；`0` 表示当前页面不受此约束。
   */
  expandedDockMinWidth: number;
  activeTab: SidebarTab;
  setActiveTab: (tab: SidebarTab) => void;
}

/**
 * 左侧栏所在的布局槽位：按可用宽度决定停靠展开还是退成图标栏。
 *
 * 退成图标栏后，会话抽屉不在这里渲染——它由 `ChatSidebarFloatingLayer` 叠在对话工作区
 * 之上，两边通过 `sidebarFloatingStore` 对接。这样让位省下的宽度真的还给了三栏。
 *
 * 侧栏自己一道错误边界（A2）：会话列表等渲染出错只坏侧栏，切一级页自动复位。
 */
export function MainNavSidebarRegion(props: MainNavSidebarRegionProps) {
  return (
    <RegionErrorBoundary
      region={ERROR_REGION.SIDEBAR}
      resetKeys={[props.activeTab]}
      fallback={({ error, reset }) => <RegionErrorPanel error={error} onRetry={reset} compact />}
    >
      <MainNavSidebarRegionContent {...props} />
    </RegionErrorBoundary>
  );
}

function MainNavSidebarRegionContent({
  sidebarOpen,
  expandedDockMinWidth,
  activeTab,
  setActiveTab,
}: MainNavSidebarRegionProps) {
  const sidebar = useSidebarPresentation({ sidebarOpen, expandedDockMinWidth });

  return (
    <MainNavSidebar
      expanded={sidebar.dock === SIDEBAR_DOCK.EXPANDED}
      activeTab={activeTab}
      setActiveTab={setActiveTab}
      onPointerEnter={sidebar.onFloatingPointerEnter}
      onPointerLeave={sidebar.onFloatingPointerLeave}
    />
  );
}
