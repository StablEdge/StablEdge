/**
 * 对话工作区三栏「有效可见性」的单一判定来源。
 *
 * 隐藏态存在 UI 偏好里，但原始值不能直接当可见性用：三栏被同时隐藏时对话栏强制
 * 回显，否则工作区一片空白。渲染层（`useChatPaneLayout`）与命令式调用方
 * （Ctrl+F 调度）必须共用同一判定，否则会把状态写进没有挂载的面板。
 */
import { useMemo } from "react";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_ORDER,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../../components/Layout/layoutPrefs";
import {
  FRESH_INSTALL_WORKSPACE_LAYOUT_ID,
  officialPaneHidden,
} from "../../stores/workspaceLayoutPresets";
import { isFreshChatWorkspacePrefs, type PrefValues } from "../../stores/workspaceLayoutPrefs";

/** 三栏各自的原始隐藏标记（直接来自偏好值）。 */
export interface ChatPaneHiddenFlags {
  file: boolean;
  conversation: boolean;
  editor: boolean;
  terminal: boolean;
}

export interface ChatPaneVisibility {
  file: boolean;
  conversation: boolean;
  editor: boolean;
  terminal: boolean;
}

export function resolveChatPaneVisibility(hidden: ChatPaneHiddenFlags): ChatPaneVisibility {
  const allHidden = hidden.file && hidden.conversation && hidden.editor && hidden.terminal;
  return {
    file: !hidden.file,
    conversation: allHidden || !hidden.conversation,
    editor: !hidden.editor,
    terminal: !hidden.terminal,
  };
}

/** 从偏好快照算出原始隐藏标记；全新用户回落新安装预设（仅对话）的显隐。 */
export function hiddenFlagsFromPrefValues(values: PrefValues): ChatPaneHiddenFlags {
  if (isFreshChatWorkspacePrefs(values)) {
    return officialPaneHidden(FRESH_INSTALL_WORKSPACE_LAYOUT_ID);
  }
  return {
    file: values[PREF_KEY_FILE_PANEL_HIDDEN] === "1",
    conversation: values[PREF_KEY_CONVERSATION_HIDDEN] === "1",
    editor: values[PREF_KEY_EDITOR_PANEL_HIDDEN] === "1",
    terminal: values[PREF_KEY_TERMINAL_PANEL_HIDDEN] === "1",
  };
}

/** 命令式读取当前的原始隐藏标记（不订阅）。 */
export function readChatPaneHiddenFlags(): ChatPaneHiddenFlags {
  return hiddenFlagsFromPrefValues(useUiPreferences.getState().values);
}

/** 订阅显隐：新用户在偏好落库前也按办公预设显示。 */
export function useChatPaneHiddenFlags(): ChatPaneHiddenFlags {
  const file = useUiPreferences((s) => s.values[PREF_KEY_FILE_PANEL_HIDDEN]);
  const conversation = useUiPreferences((s) => s.values[PREF_KEY_CONVERSATION_HIDDEN]);
  const editor = useUiPreferences((s) => s.values[PREF_KEY_EDITOR_PANEL_HIDDEN]);
  const terminal = useUiPreferences((s) => s.values[PREF_KEY_TERMINAL_PANEL_HIDDEN]);
  const layout = useUiPreferences((s) => s.values[PREF_KEY_CHAT_WORKSPACE_LAYOUT]);
  const order = useUiPreferences((s) => s.values[PREF_KEY_CHAT_WORKSPACE_ORDER]);
  return useMemo(
    () =>
      hiddenFlagsFromPrefValues({
        [PREF_KEY_FILE_PANEL_HIDDEN]: file,
        [PREF_KEY_CONVERSATION_HIDDEN]: conversation,
        [PREF_KEY_EDITOR_PANEL_HIDDEN]: editor,
        [PREF_KEY_TERMINAL_PANEL_HIDDEN]: terminal,
        [PREF_KEY_CHAT_WORKSPACE_LAYOUT]: layout,
        [PREF_KEY_CHAT_WORKSPACE_ORDER]: order,
      }),
    [file, conversation, editor, terminal, layout, order],
  );
}

/** 命令式写回三栏隐藏标记（布局预设切换时整体覆盖）。 */
export function writeChatPaneHiddenFlags(hidden: ChatPaneHiddenFlags): void {
  const { set } = useUiPreferences.getState();
  set(PREF_KEY_FILE_PANEL_HIDDEN, hidden.file ? "1" : "0");
  set(PREF_KEY_CONVERSATION_HIDDEN, hidden.conversation ? "1" : "0");
  set(PREF_KEY_EDITOR_PANEL_HIDDEN, hidden.editor ? "1" : "0");
  set(PREF_KEY_TERMINAL_PANEL_HIDDEN, hidden.terminal ? "1" : "0");
}

/** 可由板块自身关闭按钮收起的板块；对话区不提供，避免误关主交互区。 */
export type HideableChatPane = Exclude<keyof ChatPaneHiddenFlags, "conversation">;

/** 当前可见的板块数（原始标记，与布局下拉的「至少保留一栏」口径一致）。 */
export function visibleChatPaneCount(hidden: ChatPaneHiddenFlags): number {
  return [hidden.file, hidden.conversation, hidden.editor, hidden.terminal].filter((h) => !h)
    .length;
}

/**
 * 收起某个板块，与布局下拉「显示的板块」开关写同一组偏好，两边天然联动。
 * 已隐藏或它是最后一个可见板块时不动，返回 false。
 */
export function hideChatPane(pane: HideableChatPane): boolean {
  const hidden = readChatPaneHiddenFlags();
  if (hidden[pane] || visibleChatPaneCount(hidden) <= 1) return false;
  writeChatPaneHiddenFlags({ ...hidden, [pane]: true });
  return true;
}

/** 命令式读取当前可见性（不订阅）。 */
export function readChatPaneVisibility(): ChatPaneVisibility {
  return resolveChatPaneVisibility(readChatPaneHiddenFlags());
}
