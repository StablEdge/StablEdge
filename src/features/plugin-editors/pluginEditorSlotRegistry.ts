/**
 * 编辑器标签里的插件占位槽 ↔ 保活层之间的对接表（按标签 id）。
 *
 * 编辑器各分屏只渲染当前标签：插件标签被显示时，`EditorBody` 渲染 `PluginEditorSlot`，
 * 它把自己这块 DOM 登记到这里；保活层（`PluginEditorKeepAliveLayer`）照着槽位矩形摆放
 * 常驻的插件 iframe。**登记着槽位 = 标签当前可见**，离开确认、保存通道、磁盘监听都以此为准。
 *
 * 只依赖 react（`useSyncExternalStore`），stores 经 leave guard / save channel 间接引用它不成环。
 */
import { useSyncExternalStore } from "react";

type Listener = () => void;

const slots = new Map<string, HTMLElement>();
const listeners = new Set<Listener>();
let version = 0;

function emit(): void {
  version += 1;
  for (const listener of listeners) listener();
}

/** 槽位挂载时登记；同一标签后写覆盖前写（分屏间移动时新槽可能先于旧槽登记）。 */
export function setPluginEditorSlot(tabId: string, element: HTMLElement): void {
  if (slots.get(tabId) === element) return;
  slots.set(tabId, element);
  emit();
}

/** 槽位卸载时注销；只注销自己登记的那一个，不误删新槽。 */
export function clearPluginEditorSlot(tabId: string, element: HTMLElement): void {
  if (slots.get(tabId) !== element) return;
  slots.delete(tabId);
  emit();
}

export function getPluginEditorSlot(tabId: string): HTMLElement | null {
  return slots.get(tabId) ?? null;
}

/** 标签当前是否被某个分屏（或对话临时预览窗）显示着。 */
export function isPluginEditorTabVisible(tabId: string): boolean {
  return slots.has(tabId);
}

export function listPluginEditorSlots(): Array<[string, HTMLElement]> {
  return [...slots.entries()];
}

export function subscribePluginEditorSlots(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 组件内订阅登记表变化：返回递增的版本号，变化即重渲。 */
export function usePluginEditorSlotVersion(): number {
  return useSyncExternalStore(subscribePluginEditorSlots, () => version);
}

/** 测试专用：清空登记。 */
export function resetPluginEditorSlotsForTest(): void {
  slots.clear();
  emit();
}
