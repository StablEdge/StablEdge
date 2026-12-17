import { useEditorStore } from "../../../stores/editorStore";
import { afterPaneSlides } from "../../../stores/paneCloseSlideStore";
import {
  collectLeafIds,
  leafKindOf,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import { EDITOR_PANE_DATA_ATTR } from "../../../components/editor/constants";
import { CHAT_PANE_ID_CONVERSATION, CHAT_PANE_ID_EDITOR } from "../../chat-workspace/constants";
import { toggleEditorPane } from "../../chat-workspace/editorPaneToggle";
import { useChatPaneFocusStore } from "../../workspace-search/chatPaneFocusStore";
import { EDITOR_SIDE_LEFT, EDITOR_SIDE_RIGHT, type EditorSide } from "./constants";

/** 编辑器分屏里能接焦点的元素：Monaco 的输入层优先，其次任意可聚焦控件。 */
const EDITOR_FOCUS_TARGET_SELECTOR = [
  ".monaco-editor textarea",
  "textarea",
  "input",
  "[contenteditable='true']",
  "[tabindex]:not([tabindex='-1'])",
  "button",
].join(", ");

function focusActiveEditorPane(): void {
  const paneId = useEditorStore.getState().activePaneId;
  const pane = document.querySelector<HTMLElement>(`[${EDITOR_PANE_DATA_ATTR}="${paneId}"]`);
  pane?.querySelector<HTMLElement>(EDITOR_FOCUS_TARGET_SELECTOR)?.focus();
}

/**
 * 编辑器相对对话区在哪一侧：按布局树的视觉顺序（深度优先即从左 / 上到右 / 下），第一个
 * 编辑器分屏排在对话区前面就算左侧，否则右侧。上下叠放时同样按先后折算成左 / 右。
 */
export function editorPaneSide(root: WorkspaceNode | null): EditorSide {
  if (!root) return EDITOR_SIDE_RIGHT;
  const kinds = collectLeafIds(root).map(leafKindOf);
  const editor = kinds.indexOf(CHAT_PANE_ID_EDITOR);
  const conversation = kinds.indexOf(CHAT_PANE_ID_CONVERSATION);
  return editor >= 0 && conversation >= 0 && editor < conversation
    ? EDITOR_SIDE_LEFT
    : EDITOR_SIDE_RIGHT;
}

/**
 * 对话视图里的编辑器开关：与顶部栏的编辑器显隐开关走同一个 {@link toggleEditorPane}。
 * 显示出来后把焦点栏切到编辑器，并等滑入结束、编辑器按最终尺寸挂好之后再聚焦。
 */
export function toggleEditorFromChat(): void {
  if (toggleEditorPane() !== "shown") return;
  useChatPaneFocusStore.getState().setActiveChatPane(CHAT_PANE_ID_EDITOR);
  afterPaneSlides(focusActiveEditorPane);
}
