/**
 * 保活层浮动面板的几个小行为（与组件分文件，便于单测与控制行数）：
 *
 * - 隐藏时 iframe 不进 Tab 序、若持有焦点先 blur（外层还有 `inert` / `aria-hidden` / display:none）；
 * - 拖标签时让出指针命中：分屏落点用 `elementFromPoint` 找 `data-editor-pane-id`，浮层不是分屏的
 *   DOM 后代，不让出就命中不到下面的分屏；
 * - 点进 / 聚焦插件时把它所在的分屏设为当前分屏（浮层不在分屏 DOM 里，分屏自己的捕获监听收不到）。
 */
import { useLayoutEffect, useSyncExternalStore, type RefObject } from "react";
import { EDITOR_PANE_DATA_ATTR } from "../../components/editor/constants";
import { subscribeTabDragActive } from "../../components/editor/tabDropZone";
import { useEditorStore } from "../../stores/editorStore";
import { CHAT_PANE_ID_EDITOR } from "../chat-workspace/constants";
import { useChatPaneFocusStore } from "../workspace-search/chatPaneFocusStore";
import { getPluginEditorSlot, subscribePluginEditorSlots } from "./pluginEditorSlotRegistry";

/** 隐藏面板里 iframe 的 tabindex：移出 Tab 序。 */
const HIDDEN_FRAME_TAB_INDEX = "-1";
const TAB_INDEX_ATTR = "tabindex";
const POINTER_EVENTS_NONE = "none";

/** 订阅某标签当前登记的占位槽（没有 = 不可见）。 */
export function usePluginEditorSlot(tabId: string): HTMLElement | null {
  return useSyncExternalStore(subscribePluginEditorSlots, () => getPluginEditorSlot(tabId));
}

/** 隐藏时把面板里的 iframe 移出 Tab 序，并把焦点从插件里拿出来；显示时恢复。 */
export function useHiddenFrameGuard(ref: RefObject<HTMLElement | null>, hidden: boolean): void {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root) return;
    const apply = () => {
      for (const frame of root.querySelectorAll("iframe")) {
        if (hidden) frame.setAttribute(TAB_INDEX_ATTR, HIDDEN_FRAME_TAB_INDEX);
        else frame.removeAttribute(TAB_INDEX_ATTR);
      }
    };
    apply();
    const focused = document.activeElement;
    if (hidden && focused instanceof HTMLElement && root.contains(focused)) focused.blur();
    // 会话在隐藏期间才打开时 iframe 后出现，补一次。
    if (!hidden || typeof MutationObserver === "undefined") return;
    const observer = new MutationObserver(apply);
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [hidden, ref]);
}

/** 标签拖拽期间面板不接指针，落点命中穿透到下面的分屏。同步改样式：命中判定紧跟在置位之后。 */
export function useTabDragPassThrough(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(
    () =>
      subscribeTabDragActive((active) => {
        const el = ref.current;
        if (el) el.style.pointerEvents = active ? POINTER_EVENTS_NONE : "";
      }),
    [ref],
  );
}

/** 插件被点中 / 聚焦：把占位槽所在的分屏设为当前分屏，焦点身份记为编辑器。 */
export function activatePluginEditorSlotOwner(slot: HTMLElement | null): void {
  const paneId = slot?.closest(`[${EDITOR_PANE_DATA_ATTR}]`)?.getAttribute(EDITOR_PANE_DATA_ATTR);
  if (!paneId) return;
  useChatPaneFocusStore.getState().setActiveChatPane(CHAT_PANE_ID_EDITOR);
  const editor = useEditorStore.getState();
  if (editor.activePaneId !== paneId) editor.setActivePane(paneId);
}
