/**
 * 布局树里的插件槽位 ↔ 常驻浮层之间的对接表。
 *
 * 布局一变，React 常会把叶子卸掉再在别处挂上；iframe 只要换过父节点就会重新加载，所以插件
 * 面板不能住在布局树里。槽位只登记「这块占位现在是哪个 DOM」，面板由 MountLayer 挂在固定
 * 浮层上、照着槽位矩形摆位（见 `PluginWorkspaceMountLayer`）。
 */

import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";

type Listener = () => void;

const slots = new Map<WorkspaceLeafId, HTMLElement>();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** 布局叶子挂载/卸载时登记；同一 leafId 后写覆盖前写（投影树重建时的正常次序）。 */
export function setPluginWorkspaceSlot(leafId: WorkspaceLeafId, element: HTMLElement | null): void {
  const current = slots.get(leafId) ?? null;
  if (element === current) return;
  if (element) slots.set(leafId, element);
  else if (current) slots.delete(leafId);
  emit();
}

export function getPluginWorkspaceSlot(leafId: WorkspaceLeafId): HTMLElement | null {
  return slots.get(leafId) ?? null;
}

export function subscribePluginWorkspaceSlots(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
