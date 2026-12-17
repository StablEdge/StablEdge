import {
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_FILE,
  CHAT_PANE_ID_TERMINAL,
  type ChatPaneId,
} from "../chat-workspace/constants";
import { readChatPaneVisibility } from "../chat-workspace/chatPaneVisibility";
import { useChatPaneFocusStore } from "./chatPaneFocusStore";
import type { SearchTarget } from "./constants";
import { openActiveMonacoFind } from "./monacoFind";
import { OFFICE_EDITOR_ATTR } from "../office-save/constants";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import { openConversationSearchModal } from "../conversation-search";
import { useFileSearchStore } from "../file-search/fileSearchStore";
import { useChatStore } from "../../stores/chatStore";
import { useEditorStore } from "../../stores/editorStore";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { useWorkspaceLayoutStore } from "../../stores/workspaceLayoutStore";
import { collectLeafIds, isResidentPaneKind, leafKindOf } from "../../stores/workspaceLayoutTree";
import { PREF_KEY_ACTIVE_PAGE } from "../../components/Layout/layoutPrefs";

/** 记忆栏不可用时的回落次序：对话最常用，编辑器自带原生 Find 放最后。 */
const FALLBACK_PANE_ORDER: readonly ChatPaneId[] = [
  CHAT_PANE_ID_CONVERSATION,
  CHAT_PANE_ID_FILE,
  CHAT_PANE_ID_EDITOR,
  CHAT_PANE_ID_TERMINAL,
];

/**
 * 焦点是否落在自带查找 / 需要独占按键的内嵌控件里（Monaco、终端、Office 编辑器）。
 *
 * 只有这类控件才让位；普通输入框（对话输入区、文件树重命名框、查找条自身）
 * 仍要响应 Ctrl+F，否则用户在输入区打字时按快捷键会毫无反应。
 */
function ownsFindShortcut(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  return Boolean((target as Element).closest(`.monaco-editor, .xterm, [${OFFICE_EDITOR_ATTR}]`));
}

function isInsideMonaco(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") return false;
  return Boolean((target as Element).closest(".monaco-editor"));
}

/** 对话工作区是否为当前一级页面：其它页面下三栏未挂载，快捷键不应生效。 */
function isChatWorkspaceActive(): boolean {
  const active = useUiPreferences.getState().values[PREF_KEY_ACTIVE_PAGE];
  // 偏好尚未写入时（首次启动停留在默认页）按对话工作区处理。
  return active === undefined || active === "chat";
}

/**
 * 此刻真的挂在工作区里的栏。
 *
 * 直接数布局树上还剩哪些可见叶子，而不是枚举「插件占了哪一栏」之类的情形——插件能被
 * 拖到任何位置，任何基于位置的枚举早晚会漏。
 */
function availablePanes(): Set<ChatPaneId> {
  const { root } = useWorkspaceLayoutStore.getState();
  const visible = readChatPaneVisibility();
  const panes = new Set<ChatPaneId>();
  for (const leafId of collectLeafIds(root)) {
    const kind = leafKindOf(leafId);
    if (isResidentPaneKind(kind) && visible[kind]) panes.add(kind);
  }
  return panes;
}

/** 已确认可用的栏 → 其搜索目标；栏内没有可搜索内容时返回 none。 */
function paneSearchTarget(paneId: ChatPaneId): SearchTarget {
  if (paneId === CHAT_PANE_ID_FILE) {
    const workspaceUuid = useWorkspaceStore.getState().state?.active_workspace?.uuid ?? null;
    return { kind: "file-search", workspaceUuid };
  }
  if (paneId === CHAT_PANE_ID_CONVERSATION) {
    const threadId = useChatStore.getState().activeThreadId;
    return threadId ? { kind: "conversation-find", threadId } : { kind: "none" };
  }
  if (paneId === CHAT_PANE_ID_EDITOR) {
    return useEditorStore.getState().activeKey ? { kind: "editor-native" } : { kind: "none" };
  }
  return { kind: "none" };
}

/**
 * 解析当前应响应的搜索目标。
 *
 * 记忆栏可能已被隐藏或正给插件让位（此时面板根本没挂载，写入状态等于按键失效），
 * 这种情况回落到第一个可用栏；栏可用但没有内容（未开会话 / 未开文件）则返回
 * none，不跨栏改派，避免在编辑器里按 Ctrl+F 却弹出文件搜索。
 */
export function resolveSearchTarget(): SearchTarget {
  if (!isChatWorkspaceActive()) return { kind: "none" };

  const available = availablePanes();
  const remembered = useChatPaneFocusStore.getState().activeChatPaneId;

  if (available.has(remembered)) return paneSearchTarget(remembered);

  const fallback = FALLBACK_PANE_ORDER.find((paneId) => available.has(paneId));
  return fallback ? paneSearchTarget(fallback) : { kind: "none" };
}

/** Ctrl/Cmd+F：按当前聚焦栏分发；Monaco / 终端自带查找时让位。 */
export function handleWorkspaceFindShortcut(event: KeyboardEvent): boolean {
  const isMac = navigator.platform.toLowerCase().includes("mac");
  const mod = isMac ? event.metaKey : event.ctrlKey;
  if (!mod || event.altKey || event.key.toLowerCase() !== "f") return false;

  if (event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    openConversationSearchModal();
    return true;
  }

  if (ownsFindShortcut(event.target)) return false;

  const target = resolveSearchTarget();
  if (target.kind === "none") return false;

  if (target.kind === "editor-native") {
    // 焦点不在 Monaco 内（如停在编辑器标签条）时事件传不到它，主动触发原生 Find。
    if (isInsideMonaco(event.target) || !openActiveMonacoFind()) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  event.preventDefault();
  event.stopPropagation();
  openWorkspaceSearch(target);
  return true;
}

export function openWorkspaceSearch(target?: SearchTarget): void {
  const resolved = target ?? resolveSearchTarget();
  switch (resolved.kind) {
    case "global-conversations":
      openConversationSearchModal();
      return;
    case "conversation-find":
      useConversationFindStore.getState().open(resolved.threadId);
      return;
    case "file-search":
      // 搜索视图顶替文件树占满文件栏；调度前已确认文件栏可用，无需再管显隐。
      useFileSearchStore.getState().openView(resolved.workspaceUuid);
      return;
    default:
      return;
  }
}
