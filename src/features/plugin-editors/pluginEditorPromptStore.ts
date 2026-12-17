/**
 * 「用插件打开？」提示框的全局状态（全局只挂一个 `PluginEditorPrompt`，挂在 `OpenWithHost`）。
 * 内置不支持、但有插件编辑器候选、且该扩展名没记住选择时弹出。
 */
import { create } from "zustand";
import type { OpenRequest } from "../open-with/openWithTypes";

export interface PluginEditorPromptRequest {
  request: OpenRequest;
  /** 用默认方式打开（不经插件分支重新解析并执行）。 */
  openDefault: () => Promise<unknown>;
}

interface PluginEditorPromptState {
  prompt: PluginEditorPromptRequest | null;
  open: (prompt: PluginEditorPromptRequest) => void;
  close: () => void;
}

export const usePluginEditorPromptStore = create<PluginEditorPromptState>((set) => ({
  prompt: null,
  open: (prompt) => set({ prompt }),
  close: () => set({ prompt: null }),
}));

export function openPluginEditorPrompt(prompt: PluginEditorPromptRequest): void {
  usePluginEditorPromptStore.getState().open(prompt);
}
