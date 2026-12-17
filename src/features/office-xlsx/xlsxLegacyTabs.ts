/**
 * 按标签（文件路径）记录哪些 xlsx 已切回旧编辑器（甲方案的兜底入口，0.4.7 删旧编辑器时一起收掉）。
 * XLSX_LEGACY_EDITOR_ENABLED 为 false 时用户无法手动切回，只有 XlsxEditorBody 的静默兜底（远端工作区、路径被拒）会记 ready。
 *
 * 切回的标签不再按路径加载（见 xlsxPathBacked.ts），要从磁盘取 data URL 给旧编辑器：
 * - "loading"：正在重读，入口先显示加载中，免得旧编辑器拿到空 data URL 报 noBinary；
 * - "ready"：交给旧编辑器。
 * 标签关掉后记录清掉（xlsxSwitchToLegacy.ts 里盯着标签列表），再打开同一文件回到默认入口。
 */
import { useCallback, useSyncExternalStore } from "react";

export type XlsxLegacyTabState = "loading" | "ready";

const states = new Map<string, XlsxLegacyTabState>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function xlsxLegacyTabState(path: string): XlsxLegacyTabState | null {
  return states.get(path) ?? null;
}

export function isXlsxLegacyTab(path: string): boolean {
  return states.has(path);
}

export function xlsxLegacyTabPaths(): string[] {
  return [...states.keys()];
}

export function setXlsxLegacyTab(path: string, state: XlsxLegacyTabState): void {
  if (states.get(path) === state) return;
  states.set(path, state);
  emit();
}

export function clearXlsxLegacyTab(path: string): void {
  if (states.delete(path)) emit();
}

export function subscribeXlsxLegacyTabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 订阅某个标签的记录：切回 / 重读完成 / 关标签后入口立刻重渲染。 */
export function useXlsxLegacyTab(path: string): XlsxLegacyTabState | null {
  const read = useCallback(() => xlsxLegacyTabState(path), [path]);
  return useSyncExternalStore(subscribeXlsxLegacyTabs, read, read);
}
