import { create } from "zustand";

/**
 * 「系统关了动画」提示条的占位（Q-286-4）。分栏时每个对话面板都挂一份提示条组件，
 * 先挂上、条件满足的那一份占位显示，其余不显示；占位者卸载或不再满足条件时让出，
 * 下一份接上。只在内存里，不持久化（「点过就不再弹」记在 themeStore）。
 */
interface MotionOffNoticeOwnerState {
  owner: string | null;
  claim: (id: string) => void;
  release: (id: string) => void;
}

export const useMotionOffNoticeOwner = create<MotionOffNoticeOwnerState>((set) => ({
  owner: null,
  claim: (id) => set((s) => (s.owner === null ? { owner: id } : s)),
  release: (id) => set((s) => (s.owner === id ? { owner: null } : s)),
}));
