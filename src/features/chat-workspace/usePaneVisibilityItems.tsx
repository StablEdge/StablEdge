import { MessageSquare, SquareTerminal } from "../../shared/ui/icons";
import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import editViewRaw from "../../assets/system/edit_view.svg?raw";
import fileTreeRaw from "../../assets/system/file_tree.svg?raw";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { collectLeafIds, isResidentPaneKind, leafKindOf } from "../../stores/workspaceLayoutTree";
import {
  writeChatPaneHiddenFlags,
  useChatPaneHiddenFlags,
  visibleChatPaneCount,
} from "./chatPaneVisibility";
import {
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_FILE,
  CHAT_PANE_ID_TERMINAL,
  type ChatPaneId,
} from "./constants";
import { useChatPaneLabels } from "./useChatPaneLabels";
import { toggleEditorPane } from "./editorPaneToggle";

/** 顶部栏 / 三栏各自的一条显隐开关，供图标按钮与下拉菜单共用。 */
export interface PaneVisibilityItem {
  id: string;
  /** 该区域的名字（"文件区"），菜单行直接用它做标题。 */
  label: string;
  visible: boolean;
  /** 带动作前缀的说明（"隐藏文件区"），图标按钮用它做 tooltip。 */
  actionLabel: string;
  toggle: () => void;
  renderIcon: (size: number) => ReactNode;
}

/** 内联 SVG 改用 currentColor，尺寸跟随上下文。 */
function rawSvgIcon(raw: string, size: number) {
  return raw
    .replace(/fill="#[0-9a-fA-F]+"/g, 'fill="currentColor"')
    .replace(/width="\d+"/, `width="${size}"`)
    .replace(/height="\d+"/, `height="${size}"`);
}

function SystemSvgIcon({ raw, size }: { raw: string; size: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: rawSvgIcon(raw, size) }}
    />
  );
}

/**
 * 对话工作区顶部栏与三栏的显隐开关。
 *
 * 隐藏只影响渲染与空间分配；对话 / 编辑器标签等运行态仍保存在各自 store 中，且布局树
 * 会保留该栏的位置，重新显示即回到原处。
 * 三栏顺序跟随用户自定义的工作区排布（`PREF_KEY_CHAT_WORKSPACE_LAYOUT`）。
 */
export function usePaneVisibilityItems(): PaneVisibilityItem[] {
  const { t } = useTranslation("workspace");
  const paneLabels = useChatPaneLabels();
  const hiddenFlags = useChatPaneHiddenFlags();
  const fileHidden = hiddenFlags.file;
  const conversationHidden = hiddenFlags.conversation;
  const editorHidden = hiddenFlags.editor;
  const terminalHidden = hiddenFlags.terminal;
  const layoutRoot = useWorkspaceLayoutStore((s) => s.root);

  // 开关顺序跟随布局树的视觉顺序（深度优先即从左/上到右/下）。编辑器可能有多个分屏
  // 散在树上，按首次出现的位置计入一次；插件那一块随会话来去，没有显隐开关。
  const paneOrder = useMemo(() => {
    const seen = new Set<ChatPaneId>();
    const order: ChatPaneId[] = [];
    for (const leafId of collectLeafIds(layoutRoot)) {
      const kind = leafKindOf(leafId);
      if (!isResidentPaneKind(kind) || seen.has(kind)) continue;
      seen.add(kind);
      order.push(kind);
    }
    return order;
  }, [layoutRoot]);

  const visiblePaneCount = visibleChatPaneCount(hiddenFlags);

  useEffect(() => {
    if (visiblePaneCount === 0) {
      writeChatPaneHiddenFlags({ ...hiddenFlags, conversation: false });
    }
  }, [hiddenFlags, visiblePaneCount]);

  const actionLabel = (visible: boolean, label: string) =>
    `${visible ? t("topbar.hide") : t("topbar.show")}${label}`;

  const toggleHidden = (pane: keyof typeof hiddenFlags) => {
    if (!hiddenFlags[pane] && visiblePaneCount <= 1) return;
    writeChatPaneHiddenFlags({ ...hiddenFlags, [pane]: !hiddenFlags[pane] });
  };

  const paneHidden: Record<ChatPaneId, boolean> = {
    [CHAT_PANE_ID_FILE]: fileHidden,
    [CHAT_PANE_ID_CONVERSATION]: conversationHidden,
    [CHAT_PANE_ID_EDITOR]: editorHidden,
    [CHAT_PANE_ID_TERMINAL]: terminalHidden,
  };

  const paneToggle: Record<ChatPaneId, () => void> = {
    [CHAT_PANE_ID_FILE]: () => toggleHidden("file"),
    [CHAT_PANE_ID_CONVERSATION]: () => toggleHidden("conversation"),
    // 与对话视图里的编辑器开关同一套规则（预览窗开着时点亮 = 把预览固定为常驻标签）。
    [CHAT_PANE_ID_EDITOR]: () => void toggleEditorPane(),
    [CHAT_PANE_ID_TERMINAL]: () => toggleHidden("terminal"),
  };

  const paneIcon =
    (paneId: ChatPaneId) =>
    (size: number): ReactNode => {
      switch (paneId) {
        case CHAT_PANE_ID_FILE:
          return <SystemSvgIcon raw={fileTreeRaw} size={size} />;
        case CHAT_PANE_ID_CONVERSATION:
          return <MessageSquare size={size} className="shrink-0" />;
        case CHAT_PANE_ID_EDITOR:
          return <SystemSvgIcon raw={editViewRaw} size={size} />;
        case CHAT_PANE_ID_TERMINAL:
          return <SquareTerminal size={size} className="shrink-0" />;
      }
    };

  const items: PaneVisibilityItem[] = [];
  for (const paneId of paneOrder) {
    const label = paneLabels[paneId];
    items.push({
      id: paneId,
      label,
      visible: !paneHidden[paneId],
      actionLabel: actionLabel(!paneHidden[paneId], label),
      toggle: paneToggle[paneId],
      renderIcon: paneIcon(paneId),
    });
  }
  return items;
}
