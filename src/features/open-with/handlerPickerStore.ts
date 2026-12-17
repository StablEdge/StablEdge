/**
 * 「选择其他应用…」选择框的全局状态（全局只挂一个 `HandlerPicker`）。
 *
 * - `open`：菜单里点出来，选定后立即用该程序打开这个文件，可勾选存为该扩展名的默认。
 * - `setting`：设置页下拉里点出来，选定后只保存设置，不打开文件。
 */
import { create } from "zustand";
import type { OpenWithOptions } from "./openWith";
import type { HandlerTarget } from "./openWithPrefs";

/** 设置页按类型列候选时传给宿主的占位文件名（宿主只取扩展名，不要求文件存在）。 */
export const HANDLER_PROBE_BASENAME = "probe";

export type HandlerPickerRequest =
  | { mode: "open"; path: string; options?: OpenWithOptions }
  | { mode: "setting"; ext: string; target: HandlerTarget; title: string };

interface HandlerPickerState {
  request: HandlerPickerRequest | null;
  open: (request: HandlerPickerRequest) => void;
  close: () => void;
}

export const useHandlerPickerStore = create<HandlerPickerState>((set) => ({
  request: null,
  open: (request) => set({ request }),
  close: () => set({ request: null }),
}));

export function openHandlerPicker(request: HandlerPickerRequest): void {
  useHandlerPickerStore.getState().open(request);
}

/** 宿主列候选用的路径：打开模式用真实文件，设置模式用占位名。 */
export function pickerProbePath(request: HandlerPickerRequest): string {
  return request.mode === "open" ? request.path : `${HANDLER_PROBE_BASENAME}.${request.ext}`;
}
