/**
 * 侧栏两种指针拖拽（对话行 / 项目排序）的互斥登记。
 *
 * 同一时刻只有一种拖拽「在途」：对话拖拽在途时排序不画插入线，排序在途时对话落点
 * （含项目标题上的「移回根层」）一律不可放。登记用令牌：后开始的拖拽覆盖先前的，
 * 先前那次即使漏了松手事件也不会把状态永久卡住。
 */
import type { SidebarDragKind } from "./constants";

interface ActiveDrag {
  kind: SidebarDragKind;
  token: symbol;
}

let active: ActiveDrag | null = null;

/** 登记一次进入拖拽态的侧栏拖拽；返回的函数用于结束登记（只清自己那次）。 */
export function claimSidebarDrag(kind: SidebarDragKind): () => void {
  const token = Symbol(kind);
  active = { kind, token };
  return () => {
    if (active?.token === token) active = null;
  };
}

/** 当前在途的侧栏拖拽类型；没有时为 `null`。 */
export function activeSidebarDrag(): SidebarDragKind | null {
  return active?.kind ?? null;
}

/** 当前是否有另一种侧栏拖拽在途（自己这种或无拖拽都返回 `false`）。 */
export function isOtherSidebarDragActive(kind: SidebarDragKind): boolean {
  const current = activeSidebarDrag();
  return current !== null && current !== kind;
}
