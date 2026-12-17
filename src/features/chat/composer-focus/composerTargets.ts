/**
 * 哪些元素是对话输入框：复用已有的两份登记（有 threadId 的对话见 `composerRoots`，新对话草稿见
 * `plugin-chip/pluginChipDraftRoots`），不另起一份；以及某个输入框是不是聚焦栏里的那个。
 */
import { useChatStore } from "../../../stores/chatStore";
import { allComposerRoots, subscribeComposerRoots } from "../composerRoots";
import { THREAD_SLOT_ATTR } from "../keep-alive/useThreadHostSlot";
import {
  allDraftComposerRoots,
  subscribeDraftComposers,
} from "../plugin-chip/pluginChipDraftRoots";

/** 当前挂着的全部对话输入框（去重）。 */
export function mountedComposerRoots(): HTMLElement[] {
  return Array.from(new Set([...allComposerRoots(), ...allDraftComposerRoots()]));
}

/** `el` 所在的对话输入框；不在任何输入框里为 null。 */
export function composerRootContaining(el: Element | null): HTMLElement | null {
  if (!el) return null;
  return mountedComposerRoots().find((root) => root === el || root.contains(el)) ?? null;
}

/** 输入框登记变化（挂载 / 卸载、草稿切走切回）时回调；返回取消订阅。 */
export function subscribeComposerTargets(listener: () => void): () => void {
  const offThreads = subscribeComposerRoots(listener);
  const offDrafts = subscribeDraftComposers(listener);
  return () => {
    offThreads();
    offDrafts();
  };
}

/**
 * 是否聚焦栏的输入框：分屏时切回对话页，几栏的输入框同时重新显示，只给聚焦栏聚焦
 * （聚焦别栏的输入框会顺带把聚焦栏换走）。不在任何栏槽位里的（岛胶囊、任务编排）视为聚焦。
 */
export function isPrimaryComposer(el: Element): boolean {
  const groupId = el.closest(`[${THREAD_SLOT_ATTR}]`)?.getAttribute(THREAD_SLOT_ATTR);
  if (!groupId) return true;
  return useChatStore.getState().focusedChatGroupId === groupId;
}
