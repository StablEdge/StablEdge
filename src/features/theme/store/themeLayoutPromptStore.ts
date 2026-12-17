/**
 * 退回 / 恢复官方主题时的「布局怎么处理」询问（方案 2.8，P0 设计图 4）。
 *
 * 主题操作在 actions 里，够不到 React；这里用一个 promise 把询问交给 ThemeHost 里的弹窗，
 * 用户选完（或取消）再 resolve。ThemeHost 没挂载（如设置独立窗口还没就绪）时不问，按
 * 「恢复用主题之前的布局」处理——与 15 秒自动退回一致。
 */
import { create } from "zustand";

export type ThemeLayoutChoice = "restore" | "keep";
/** 退回上一个 / 恢复官方 / 删除当前主题（先恢复官方再删）。 */
export type ThemeLayoutPromptKind = "revert" | "reset" | "delete";

export interface ThemeLayoutPrompt {
  kind: ThemeLayoutPromptKind;
  resolve: (choice: ThemeLayoutChoice | null) => void;
}

interface ThemeLayoutPromptState {
  pending: ThemeLayoutPrompt | null;
  /** 已挂载的弹窗宿主数。 */
  hosts: number;
}

export const useThemeLayoutPromptStore = create<ThemeLayoutPromptState>(() => ({
  pending: null,
  hosts: 0,
}));

/** 问用户：恢复应用前的布局还是保留现在的；取消返回 null（整个操作中止）。 */
export function requestLayoutChoice(
  kind: ThemeLayoutPromptKind,
): Promise<ThemeLayoutChoice | null> {
  const state = useThemeLayoutPromptStore.getState();
  if (state.hosts === 0) return Promise.resolve("restore");
  state.pending?.resolve(null);
  return new Promise((resolve) => {
    useThemeLayoutPromptStore.setState({ pending: { kind, resolve } });
  });
}

export function answerLayoutChoice(choice: ThemeLayoutChoice | null): void {
  const { pending } = useThemeLayoutPromptStore.getState();
  useThemeLayoutPromptStore.setState({ pending: null });
  pending?.resolve(choice);
}

/** 弹窗宿主挂载时登记；最后一个卸载时把还在等的询问按「恢复」结掉。 */
export function registerLayoutPromptHost(): () => void {
  useThemeLayoutPromptStore.setState((state) => ({ hosts: state.hosts + 1 }));
  return () => {
    const hosts = Math.max(0, useThemeLayoutPromptStore.getState().hosts - 1);
    useThemeLayoutPromptStore.setState({ hosts });
    if (hosts === 0) answerLayoutChoice("restore");
  };
}
