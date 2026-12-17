/**
 * 产物右键菜单（聊天里的产物卡与产物抽屉行共用）：打开方式取 `useFileOpenEntries` 同一份，
 * 系统类动作改走 `agent_output_*` 命令；前后再拼上产物自己的操作。
 */
import { useEffect, useState, type MouseEvent } from "react";
import { OpenMenuItems } from "../../components/Chat/chatCards/OpenMenuItems";
import { useFileOpenEntries } from "../../components/Chat/chatCards/openMenuEntries";
import type { OpenMenuGroups } from "../../components/Chat/chatCards/openMenuTypes";
import { canPreviewInBrowser } from "../../components/editor/constants";
import {
  CONTEXT_MENU_DIVIDER_CLASS,
  CONTEXT_MENU_MIN_WIDTH_CLASS,
  ContextMenuShell,
  contextMenuItemClass,
} from "../../shared/ui/overlay";
import { useArtifactOutputStore } from "../../stores/artifactOutputStore";
import type { ArtifactItem } from "./types";
import type { useArtifactActions } from "./useArtifactCard";
import { resolveArtifactPath } from "./artifactPath";

type ArtifactActions = ReturnType<typeof useArtifactActions>;

const DEFAULT_ICON_SIZE = 14;

/**
 * 菜单锚点：鼠标打开时就是指针位置；键盘按下「更多」按钮（click 的 detail 为 0、坐标全 0）
 * 时贴在按钮左下角，不跑到窗口左上角。
 */
function menuAnchorOf(event: MouseEvent<HTMLElement>): { x: number; y: number } {
  if (event.detail === 0 && event.clientX === 0 && event.clientY === 0) {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: rect.left, y: rect.bottom };
  }
  return { x: event.clientX, y: event.clientY };
}

export function useArtifactMenu({
  item,
  actions,
  before,
  after,
  iconSize = DEFAULT_ICON_SIZE,
  iconClassName,
  onUsed,
  only,
}: {
  item: ArtifactItem;
  actions: ArtifactActions;
  before?: OpenMenuGroups;
  after?: OpenMenuGroups;
  iconSize?: number;
  iconClassName?: string;
  onUsed?: () => void;
  /** 给了就只列这些项（文件已不在原位置时只留复制路径和删除记录），不查打开方式。 */
  only?: OpenMenuGroups;
}) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  // storedPath 是产物仓里的路径；图标与「设为默认」要拿解析后的真实路径。
  const [resolvedPath, setResolvedPath] = useState<string | null>(null);
  const previewsInBrowser = canPreviewInBrowser(item.fileName);
  const { groups, load } = useFileOpenEntries({
    path: resolvedPath ?? "",
    typeName: item.fileName,
    // html 产物的内置浏览器并入「应用内打开」，不再与后面重复列一项。
    onOpenBuiltin: previewsInBrowser ? actions.openInBrowserTab : actions.openWorkspace,
    handlers: {
      system: actions.open,
      reveal: actions.reveal,
      browser: actions.openInSystemBrowser,
      external: actions.openWith,
    },
    withMisc: false,
    before,
    after,
  });

  useEffect(() => {
    if (!menuAt) return;
    return useArtifactOutputStore.getState().holdPanel();
  }, [menuAt]);

  const openMenu = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setMenuAt(menuAnchorOf(event));
    if (only) return;
    load();
    void resolveArtifactPath(item)
      .then(setResolvedPath)
      .catch(() => setResolvedPath(null));
  };

  const close = () => setMenuAt(null);
  const menu = menuAt ? (
    <ContextMenuShell
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      pointerAnchor={menuAt}
      className={CONTEXT_MENU_MIN_WIDTH_CLASS}
    >
      <OpenMenuItems
        groups={only ?? groups}
        close={close}
        itemClassName={contextMenuItemClass()}
        dangerItemClassName={contextMenuItemClass({ danger: true })}
        dividerClassName={CONTEXT_MENU_DIVIDER_CLASS}
        iconSize={iconSize}
        iconClassName={iconClassName}
        menuItemRole
        disabled={actions.busy}
        onRun={onUsed}
      />
    </ContextMenuShell>
  ) : null;

  return { openMenu, menu, menuOpen: menuAt !== null };
}
