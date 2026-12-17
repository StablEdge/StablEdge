import { useEditorStore } from "../../stores/editorStore";
import { pinPeek, useChatPeekStore } from "../chat-peek/chatPeekStore";
import {
  hideChatPane,
  readChatPaneHiddenFlags,
  writeChatPaneHiddenFlags,
} from "./chatPaneVisibility";

/**
 * 显示编辑器栏：预览窗开着时把预览内容固定成常驻标签（同时点亮编辑器栏）；否则直接点亮，
 * 没有任何标签时开主页，免得显示出来一片空白。
 */
export function revealEditorPane(): void {
  if (useChatPeekStore.getState().target) {
    pinPeek();
    return;
  }
  const hidden = readChatPaneHiddenFlags();
  if (hidden.editor) writeChatPaneHiddenFlags({ ...hidden, editor: false });
  const editor = useEditorStore.getState();
  if (editor.tabs.length === 0) editor.openHome();
}

/** 编辑器栏开关的结果：显示了、隐藏了，或因「至少保留一栏」没动。 */
export type EditorPaneToggleResult = "shown" | "hidden" | "unchanged";

/**
 * 编辑器栏的显隐开关。顶部栏布局下拉里的编辑器开关和对话视图右上角的编辑器按钮共用这一个
 * 入口，规则一致：隐藏时显示（见 {@link revealEditorPane}）；显示时隐藏，但它是最后一个可见
 * 板块时不动（与其它板块的「至少保留一栏」同一口径，见 `hideChatPane`）。
 */
export function toggleEditorPane(): EditorPaneToggleResult {
  if (readChatPaneHiddenFlags().editor) {
    revealEditorPane();
    return "shown";
  }
  return hideChatPane("editor") ? "hidden" : "unchanged";
}
