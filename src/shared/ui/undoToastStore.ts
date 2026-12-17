/**
 * 可撤销轻提示（UndoToast）的小 store：同一时间只显示一条，新的顶掉旧的。
 *
 * 业务方调 `showUndoToast` 投递（文案、动作按钮、停留时长），由 `UndoToastHost` 渲染并到时收起。
 * Host 可以在多处挂载（侧栏、设置页），只有最后挂上的那个渲染，不会叠出两条。
 */
import type { ReactNode } from "react";
import { create } from "zustand";

/** 默认停留时长，与 fork 释放提示（`FORK_RELEASE_TOAST_MS`）一致。 */
export const UNDO_TOAST_DEFAULT_MS = 5000;

export interface UndoToastAction {
  key: string;
  label: string;
  /** 点了以后提示随即收起。 */
  onSelect: () => void;
}

export interface UndoToastInput {
  message: ReactNode;
  actions?: readonly UndoToastAction[];
  durationMs?: number;
  /** 渲染到提示根节点的 `data-testid`；默认 `undo-toast`。 */
  testId?: string;
  /** 提示离场（到时、点了动作、被新提示顶掉、调用方收起）时回调一次。 */
  onClose?: () => void;
}

export interface UndoToastItem extends UndoToastInput {
  seq: number;
  durationMs: number;
}

interface UndoToastState {
  current: UndoToastItem | null;
  /** 已挂载的 Host 实例（按挂载先后），只有最后一个渲染。 */
  hosts: number[];
  show: (input: UndoToastInput) => number;
  /** 收起提示；传 `seq` 时只在它仍是当前那条时才收。 */
  dismiss: (seq?: number) => void;
  registerHost: (id: number) => void;
  unregisterHost: (id: number) => void;
}

let lastSeq = 0;

export const useUndoToastStore = create<UndoToastState>((set, get) => ({
  current: null,
  hosts: [],
  show: (input) => {
    const previous = get().current;
    lastSeq += 1;
    const seq = lastSeq;
    set({ current: { ...input, seq, durationMs: input.durationMs ?? UNDO_TOAST_DEFAULT_MS } });
    previous?.onClose?.();
    return seq;
  },
  dismiss: (seq) => {
    const current = get().current;
    if (!current || (seq !== undefined && current.seq !== seq)) return;
    set({ current: null });
    current.onClose?.();
  },
  registerHost: (id) =>
    set((state) => (state.hosts.includes(id) ? state : { hosts: [...state.hosts, id] })),
  unregisterHost: (id) => set((state) => ({ hosts: state.hosts.filter((host) => host !== id) })),
}));

/** 投递一条可撤销提示，返回它的序号（可用于 `dismissUndoToast(seq)`）。 */
export function showUndoToast(input: UndoToastInput): number {
  return useUndoToastStore.getState().show(input);
}

export function dismissUndoToast(seq?: number): void {
  useUndoToastStore.getState().dismiss(seq);
}
