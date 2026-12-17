import { useFileRevealStore } from "../../stores/fileRevealStore";
import { readChatPaneHiddenFlags, writeChatPaneHiddenFlags } from "./chatPaneVisibility";

/** 亮出文件面板并在文件树里定位到该路径（文件选中高亮；目录同时展开）。 */
export function revealInFilePanel(path: string): void {
  const hidden = readChatPaneHiddenFlags();
  if (hidden.file) writeChatPaneHiddenFlags({ ...hidden, file: false });
  useFileRevealStore.getState().reveal(path);
}
