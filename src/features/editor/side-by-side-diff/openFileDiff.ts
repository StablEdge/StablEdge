import { useEditorStore } from "../../../stores/editorStore";
import { resolveWorkspacePath } from "../../../stores/workspacePath";
import { showEditorPane } from "../../chat-peek/chatPeekStore";
import type { DiffBase } from "./constants";
import { useDiffViewStore } from "./diffViewStore";

/**
 * 在编辑器栏以对比视图打开文件（改动文件栏的「对比」入口）：亮起编辑器栏、打开或激活
 * 文件标签，并把这个标签切到对比视图。`base` 省略时按是否有本对话改动自动选基准。
 */
export async function openFileDiff(requestedPath: string, base: DiffBase | null = null) {
  const path = resolveWorkspacePath(requestedPath);
  showEditorPane();
  // openFile 同步插入标签后才 await 读盘；先发起再标记，标签关闭监听不会把刚标的项当成孤儿。
  const opening = useEditorStore.getState().openFile(path);
  useDiffViewStore.getState().open(path, base);
  await opening;
}
