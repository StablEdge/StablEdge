/**
 * Excel Canvas 开关（甲方案正式开关，0.4.7 删旧编辑器时一起收掉）：开发版和正式包都生效。
 * XLSX_LEGACY_EDITOR_ENABLED 为 false 时开关恒为开，不读本机存的值，调试按钮也不出现。
 * 开着时所有 xlsx 走 Canvas 可编辑编辑器、标签按路径加载；关着时只有大表走只读 Canvas，其余旧编辑器。
 * - 默认值是 XLSX_CANVAS_DEFAULT_ON；本机存了开 / 关（localStorage `STORAGE_KEY.XLSX_CANVAS`，"1" 开、"0" 关）
 *   就以本机为准。改回默认值时清掉这个键，以后默认值变了跟着走。
 * - 切换即时生效，不用重启。切换入口只有开发版的调试按钮（XlsxCanvasDevFrame）；
 *   正式包里用户按标签「切回旧编辑器」（xlsxLegacyTabs.ts），整体回退改默认值发版。
 */
import { useSyncExternalStore } from "react";
import { STORAGE_KEY } from "../../platform/storage";
import { XLSX_CANVAS_DEFAULT_ON, XLSX_LEGACY_EDITOR_ENABLED } from "./constants";

const STORED_ON = "1";
const STORED_OFF = "0";

const listeners = new Set<() => void>();

function storedChoice(): boolean | null {
  try {
    const value = globalThis.localStorage?.getItem(STORAGE_KEY.XLSX_CANVAS);
    if (value === STORED_ON) return true;
    if (value === STORED_OFF) return false;
    return null;
  } catch {
    return null;
  }
}

export function isXlsxCanvasEnabled(): boolean {
  if (!XLSX_LEGACY_EDITOR_ENABLED) return true;
  return storedChoice() ?? XLSX_CANVAS_DEFAULT_ON;
}

export function setXlsxCanvasEnabled(on: boolean): void {
  try {
    const storage = globalThis.localStorage;
    if (on === XLSX_CANVAS_DEFAULT_ON) storage?.removeItem(STORAGE_KEY.XLSX_CANVAS);
    else storage?.setItem(STORAGE_KEY.XLSX_CANVAS, on ? STORED_ON : STORED_OFF);
  } catch {
    // 写不进去就保持原状；下面照常通知，订阅方按实际读到的值渲染。
  }
  for (const listener of listeners) listener();
}

export function subscribeXlsxCanvas(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 订阅开关：切换后编辑器立刻重渲染。 */
export function useXlsxCanvasEnabled(): boolean {
  return useSyncExternalStore(subscribeXlsxCanvas, isXlsxCanvasEnabled, isXlsxCanvasEnabled);
}

/** 调试按钮只在开发构建、不在单测里（单测断言的 DOM 与正式包一致）、且还允许回旧编辑器时出现。 */
export function showXlsxCanvasDevToggle(): boolean {
  return import.meta.env.DEV && import.meta.env.MODE !== "test" && XLSX_LEGACY_EDITOR_ENABLED;
}
