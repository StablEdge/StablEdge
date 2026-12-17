import { create } from "zustand";

import type { ChatPaneId } from "../chat-workspace/constants";
import { CHAT_PANE_ID_CONVERSATION } from "../chat-workspace/constants";

interface ChatPaneFocusState {
  activeChatPaneId: ChatPaneId;
  setActiveChatPane: (paneId: ChatPaneId) => void;
}

/** 对话工作区当前聚焦栏（不持久化；鼠标按下 / 焦点捕获更新）。 */
export const useChatPaneFocusStore = create<ChatPaneFocusState>((set) => ({
  activeChatPaneId: CHAT_PANE_ID_CONVERSATION,
  setActiveChatPane: (paneId) => set({ activeChatPaneId: paneId }),
}));
