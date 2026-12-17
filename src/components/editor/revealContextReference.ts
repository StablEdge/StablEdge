/**
 * 工作区对象引用 chip / pill 点击回跳的统一入口：按种类把用户带回它指向的对象。
 *
 * - 对话 → 切到该 thread；
 * - 网页 → 在编辑工作区打开（同 URL 已有标签则复用）；
 * - 子代理 → 打开该 worker 的实况标签。
 *
 * 同时被输入框 chip 与已发送气泡 pill 调用，保证两处一致。
 */
import type { ContextReference } from "../../entities/chat";
import { useChatStore } from "../../stores/chatStore";
import { useEditorStore } from "../../stores/editorStore";
import { openSubAgentTab } from "../../stores/subAgentTabActions";

export function revealContextReference(ref: ContextReference): void {
  if (!ref.target) return;
  switch (ref.kind) {
    case "conversation":
      useChatStore.getState().switchThread(ref.target);
      return;
    case "web_page":
      useEditorStore.getState().openBrowserTab({ url: ref.target, title: ref.title });
      return;
    case "sub_agent":
      openSubAgentTab(ref.target, ref.title);
      return;
  }
}
