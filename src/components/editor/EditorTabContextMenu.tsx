import { useTranslation } from "react-i18next";
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Copy,
  ExternalLink,
  FolderOpen,
  FolderTree,
  Pin,
  PinOff,
  X,
} from "../../shared/ui/icons";
import { useEditorStore, type EditorTab } from "../../stores/editorStore";
import { isBrowserTab, isFileTab } from "../../stores/editorTabs";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { WORKSPACE_DROP_EDGE, type WorkspaceDropEdge } from "../../stores/workspaceLayoutTree";
import {
  copyTextToClipboard,
  openPath,
  relativePath,
  revealPath,
} from "../Layout/projectFiles/fileActions";
import { revealInFilePanel } from "../../features/chat-workspace/revealInFilePanel";
import { hostTextKey } from "../../platform/linuxTextKeys";
import { closeEditorTabsGuarded } from "../../features/office-save/officeUnsavedGuard";
import {
  TabContextMenu,
  type TabMenuAnchor,
  type TabMenuEntry,
} from "../../shared/ui/TabContextMenu";

/** 「关闭其他 / 右侧」不动固定标签；有未保存修改的照样列入，关闭前统一弹「保存 / 不保存 / 取消」。 */
function unpinned(tab: EditorTab): boolean {
  return !tab.pinned;
}

/** 「关闭已保存」：只挑没有未保存修改的非固定标签。 */
function savedUnpinned(tab: EditorTab): boolean {
  return !tab.pinned && !(isFileTab(tab) && tab.dirty);
}

/** 编辑区标签右键菜单（复刻 VS Code 标签菜单，去掉本应用没有的预览标签 / 新窗口项）。 */
export function EditorTabContextMenu({
  menu,
  tabs,
  paneId,
  canSplit,
  onClose,
}: {
  menu: (TabMenuAnchor & { tabId: string }) | null;
  tabs: EditorTab[];
  paneId: string;
  canSplit: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation("workspace");
  const tab = menu ? tabs.find((item) => item.id === menu.tabId) : undefined;
  if (!menu || !tab) return null;

  const editor = useEditorStore.getState();
  const index = tabs.indexOf(tab);
  const others = tabs.filter((item) => item.id !== tab.id && unpinned(item));
  const toRight = tabs.slice(index + 1).filter(unpinned);
  const saved = tabs.filter(savedUnpinned);
  // 「全部关闭」连固定标签一起关；有未保存修改的先确认，取消则一个都不关。
  const all = tabs;
  const closeGuarded = (targets: readonly EditorTab[]) =>
    void closeEditorTabsGuarded(targets.map((item) => item.id));
  const file = isFileTab(tab) ? tab : null;
  const browser = isBrowserTab(tab) ? tab : null;
  const ws = useWorkspaceStore.getState().state;
  const root = ws?.active_workspace?.path ?? ws?.projects_home ?? "";
  const split = (edge: WorkspaceDropEdge) => editor.splitPaneWithTab(tab.id, paneId, edge);

  const entries: TabMenuEntry[] = [
    {
      key: "close",
      label: t("tabMenu.close"),
      icon: <X size={14} />,
      hint: t("tabMenu.middleClick"),
      onSelect: () => void closeEditorTabsGuarded([tab.id]),
    },
    {
      key: "closeOthers",
      label: t("tabMenu.closeOthers"),
      disabled: others.length === 0,
      onSelect: () => closeGuarded(others),
    },
    {
      key: "closeRight",
      label: t("tabMenu.closeRight"),
      disabled: toRight.length === 0,
      onSelect: () => closeGuarded(toRight),
    },
    {
      key: "closeSaved",
      label: t("tabMenu.closeSaved"),
      disabled: saved.length === 0,
      onSelect: () => closeGuarded(saved),
    },
    {
      key: "closeAll",
      label: t("tabMenu.closeAll"),
      disabled: all.length === 0,
      onSelect: () => closeGuarded(all),
    },
    "divider",
    ...(file
      ? ([
          {
            key: "copyPath",
            label: t("tabMenu.copyPath"),
            icon: <Copy size={14} />,
            onSelect: () => void copyTextToClipboard(file.path),
          },
          {
            key: "copyRelativePath",
            label: t("tabMenu.copyRelativePath"),
            onSelect: () =>
              void copyTextToClipboard(root ? relativePath(root, file.path) : file.path),
          },
          "divider",
          {
            key: "openDefault",
            label: t("tabMenu.openWithDefault"),
            icon: <ExternalLink size={14} />,
            onSelect: () => void openPath(file.path),
          },
          "divider",
          {
            key: "revealOs",
            label: t(hostTextKey("tabMenu.revealInOs")),
            icon: <FolderOpen size={14} />,
            onSelect: () => void revealPath(file.path),
          },
          {
            key: "revealTree",
            label: t("tabMenu.revealInTree"),
            icon: <FolderTree size={14} />,
            onSelect: () => revealInFilePanel(file.path),
          },
        ] satisfies TabMenuEntry[])
      : []),
    ...(browser
      ? ([
          {
            key: "copyUrl",
            label: t("tabMenu.copyUrl"),
            icon: <Copy size={14} />,
            onSelect: () => void copyTextToClipboard(browser.url),
          },
          {
            key: "openExternal",
            label: t("tabMenu.openInBrowser"),
            icon: <ExternalLink size={14} />,
            onSelect: () => editor.openBrowserExternal(browser.id),
          },
        ] satisfies TabMenuEntry[])
      : []),
    "divider",
    {
      key: "pin",
      label: tab.pinned ? t("tabMenu.unpin") : t("tabMenu.pin"),
      icon: tab.pinned ? <PinOff size={14} /> : <Pin size={14} />,
      onSelect: () => editor.togglePinTab(tab.id),
    },
    "divider",
    {
      key: "splitUp",
      label: t("tabMenu.splitUp"),
      icon: <ArrowUpToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => split(WORKSPACE_DROP_EDGE.TOP),
    },
    {
      key: "splitDown",
      label: t("tabMenu.splitDown"),
      icon: <ArrowDownToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => split(WORKSPACE_DROP_EDGE.BOTTOM),
    },
    {
      key: "splitLeft",
      label: t("tabMenu.splitLeft"),
      icon: <ArrowLeftToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => split(WORKSPACE_DROP_EDGE.LEFT),
    },
    {
      key: "splitRight",
      label: t("tabMenu.splitRight"),
      icon: <ArrowRightToLine size={14} />,
      disabled: !canSplit,
      onSelect: () => split(WORKSPACE_DROP_EDGE.RIGHT),
    },
  ];

  return (
    <TabContextMenu
      anchor={menu}
      entries={entries}
      onClose={onClose}
      testId="editor-tab-context-menu"
    />
  );
}
