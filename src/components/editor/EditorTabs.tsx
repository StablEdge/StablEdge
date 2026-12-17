import { useState, type ReactNode } from "react";
import { Globe, Bot, House, Workflow } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { FileIcon } from "../fileIcons/FileIcon";
import { type EditorTab, useEditorStore } from "../../stores/editorStore";
import {
  isFileTab,
  isBrowserTab,
  isSubAgentTab,
  isHomeTab,
  isCicdRunTab,
  browserWebviewTabId,
} from "../../stores/editorTabs";
import { BrowserAgentTabDot } from "../../features/browser-agent/BrowserAgentActingBar";
import {
  WorkspaceTabBar,
  type TabReorderPlacement,
  type WorkspaceTabItem,
} from "../../shared/ui/WorkspaceTabBar";
import { EditorTabContextMenu } from "./EditorTabContextMenu";

/**
 * 浏览器标签图标：有 favicon（data: URL）就显示，缺失 / 解码失败回退地球图标。
 *
 * 底板固定浅色、不跟应用明暗主题切换：多数网站 favicon 假设自己显示在亮色
 * 标签上（深色图标 + 透明底），标签栏在深色模式下若不垫底，深色图标会直接
 * 消失（见 `EditorHomeSections.tsx` 常用网站卡片同一处理）。
 */
function BrowserTabIcon({ favicon }: { favicon: string | null }) {
  const [broken, setBroken] = useState(false);
  if (favicon && !broken) {
    return (
      <span className="flex h-3.5 w-3.5 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-icon-plate">
        <img
          src={favicon}
          alt=""
          className="h-full w-full object-contain"
          onError={() => setBroken(true)}
        />
      </span>
    );
  }
  return <Globe size={14} className="shrink-0 text-fg-muted" />;
}

interface EditorTabsProps {
  tabs: EditorTab[];
  activeKey: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onReorder: (draggedId: string, targetId: string, placement: TabReorderPlacement) => void;
  paneId: string;
  onTabBarDrop: (
    draggedId: string,
    targetPaneId: string,
    targetId: string | null,
    placement: TabReorderPlacement,
  ) => void;
  rightActions?: ReactNode;
  onExternalDragMove?: (tabId: string, clientX: number, clientY: number) => void;
  onExternalDrop?: (tabId: string, clientX: number, clientY: number) => boolean;
  onExternalDragEnd?: () => void;
  /** 右键菜单里的「向上 / 下 / 左 / 右拆分」是否可用（已达分屏上限时禁用）。 */
  canSplit?: boolean;
}

/** 编辑器多标签条：文件（图标 + 名称 + 脏点）/ 浏览器（地球图标 + 标题）+ 关闭。 */
export function EditorTabs({
  tabs,
  activeKey,
  onSelect,
  onClose,
  onReorder,
  paneId,
  onTabBarDrop,
  rightActions,
  onExternalDragMove,
  onExternalDrop,
  onExternalDragEnd,
  canSplit = false,
}: EditorTabsProps) {
  const { t } = useTranslation("editor");
  const { t: tw } = useTranslation("workspace");
  const errorsByPath = useEditorStore((s) => s.errorsByPath);
  const togglePinTab = useEditorStore((s) => s.togglePinTab);
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const tabItems: WorkspaceTabItem[] = tabs.map((tab) => {
    const file = isFileTab(tab);
    const subAgent = isSubAgentTab(tab);
    const home = isHomeTab(tab);
    const hasError = file && (errorsByPath[tab.path] ?? 0) > 0;
    const cicd = isCicdRunTab(tab);
    const tooltip = file
      ? tab.path
      : home
        ? t("home.title")
        : subAgent || cicd
          ? tab.title
          : tab.url;
    return {
      id: tab.id,
      title: file ? tab.name : home ? t("home.title") : tab.title,
      active: tab.id === activeKey,
      tooltip,
      titleClassName: hasError ? "text-danger" : "",
      dirty: file && tab.dirty,
      dirtyTitle: t("file.dirtyHint"),
      pinned: tab.pinned,
      trailing: isBrowserTab(tab) ? (
        <BrowserAgentTabDot tabId={browserWebviewTabId(tab.id)} />
      ) : undefined,
      icon: file ? (
        <FileIcon fileName={tab.name} />
      ) : home ? (
        <House size={14} className="shrink-0 text-fg-muted" />
      ) : subAgent ? (
        <Bot size={14} className="shrink-0 text-fg-muted" />
      ) : cicd ? (
        <Workflow size={14} className="shrink-0 text-fg-muted" />
      ) : (
        <BrowserTabIcon
          key={(isBrowserTab(tab) ? tab.favicon : null) ?? "globe"}
          favicon={isBrowserTab(tab) ? tab.favicon : null}
        />
      ),
    };
  });

  return (
    <>
      <WorkspaceTabBar
        tabs={tabItems}
        onSelect={onSelect}
        onClose={onClose}
        onReorder={onReorder}
        tabBarId={paneId}
        onTabBarDrop={onTabBarDrop}
        closeTitle={t("file.closeTab")}
        rightActions={rightActions}
        onExternalDragMove={onExternalDragMove}
        onExternalDrop={onExternalDrop}
        onExternalDragEnd={onExternalDragEnd}
        onTabContextMenu={(tabId, anchor) => setMenu({ tabId, ...anchor })}
        onUnpin={togglePinTab}
        unpinTitle={tw("tabMenu.unpin")}
      />
      <EditorTabContextMenu
        menu={menu}
        tabs={tabs}
        paneId={paneId}
        canSplit={canSplit}
        onClose={() => setMenu(null)}
      />
    </>
  );
}
