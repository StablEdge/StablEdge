/**
 * 消息面板的「定位请求」（方案 6.3）：数据层写入要打开的会话，界面订阅后打开通知面板、
 * 滚到这一行、展开详情（展开即走 useShareConversation），处理完调 consume 清掉。
 * 面板里点「打开」和系统通知点击共用这一个入口，数据层不 import 界面组件；0.4.6 消息中心沿用。
 */
import { create } from "zustand";

export interface MessagePanelFocus {
  /** 会话 id，见 conversationId.ts（如 `colleague:<share_uuid>`）。 */
  conversationId: string;
  /** 对应的通知 id；有时界面据此定位行并在展开时标这一条已读。 */
  notificationId?: string;
}

interface MessagePanelFocusState {
  focus: MessagePanelFocus | null;
}

const useMessagePanelFocusStore = create<MessagePanelFocusState>(() => ({ focus: null }));

/** 写入定位请求；后一次覆盖前一次（只定位最近点的那条）。 */
export function openMessagePanelAt(target: MessagePanelFocus): void {
  const focus: MessagePanelFocus = target.notificationId
    ? { conversationId: target.conversationId, notificationId: target.notificationId }
    : { conversationId: target.conversationId };
  useMessagePanelFocusStore.setState({ focus });
}

export function useMessagePanelFocus(): MessagePanelFocus | null {
  return useMessagePanelFocusStore((state) => state.focus);
}

/** 非 React 读取（测试与副作用里用）。 */
export function peekMessagePanelFocus(): MessagePanelFocus | null {
  return useMessagePanelFocusStore.getState().focus;
}

export function consumeMessagePanelFocus(): void {
  useMessagePanelFocusStore.setState({ focus: null });
}
