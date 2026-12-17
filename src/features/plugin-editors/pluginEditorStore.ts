/**
 * 插件编辑器候选缓存：打开文件是同步解析（`resolveOpenAction`），不能每次点文件都去宿主
 * 拉插件列表。首次用到时加载，插件安装 / 启停 / 授权变化（生命周期事件）后刷新。
 * 缓存未就绪时视为「没有候选」，与改动前行为一致。
 */
import { create } from "zustand";
import { listenPluginLifecycleEvent } from "../../platform/listen";
import { logger } from "../../platform/log";
import { listPluginRecords } from "../../platform/pluginWorkspace";
import { mapPluginEditorCandidates, type PluginEditorCandidate } from "./pluginEditorCatalog";

interface PluginEditorCandidatesState {
  candidates: PluginEditorCandidate[];
  loaded: boolean;
  refresh: () => Promise<void>;
}

export const usePluginEditorCandidates = create<PluginEditorCandidatesState>((set) => ({
  candidates: [],
  loaded: false,
  refresh: async () => {
    try {
      const records = await listPluginRecords();
      set({ candidates: mapPluginEditorCandidates(records), loaded: true });
    } catch (error) {
      logger.warn("[plugin-editor] 读取插件编辑器失败", error);
      set({ candidates: [], loaded: true });
    }
  },
}));

let subscribed = false;

/** 首次调用时加载并订阅生命周期事件；之后直接返回缓存。 */
export function ensurePluginEditorCandidates(): void {
  if (subscribed) return;
  subscribed = true;
  const refresh = () => void usePluginEditorCandidates.getState().refresh();
  refresh();
  // 打开文件的同步路径会走到这里：订阅失败只降级为「不自动刷新」，绝不能让打开本身失败。
  void Promise.resolve()
    .then(() => listenPluginLifecycleEvent(refresh))
    .catch((error: unknown) => logger.warn("[plugin-editor] 订阅插件生命周期失败", error));
}

/** 等候选首次加载完（成功或失败都会置 loaded）；启动恢复插件标签前用。 */
export function whenPluginEditorCandidatesLoaded(): Promise<PluginEditorCandidate[]> {
  ensurePluginEditorCandidates();
  const store = usePluginEditorCandidates;
  if (store.getState().loaded) return Promise.resolve(store.getState().candidates);
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe((state) => {
      if (!state.loaded) return;
      unsubscribe();
      resolve(state.candidates);
    });
  });
}

/**
 * 只读缓存，不触发加载：加载由全局挂一次的 `OpenWithHost`（`PluginEditorPrompt`）启动，
 * 打开文件的同步路径不多发宿主命令。
 */
export function readPluginEditorCandidates(): PluginEditorCandidate[] {
  return usePluginEditorCandidates.getState().candidates;
}

/** 组件内读取候选（随插件变化重渲）。 */
export function usePluginEditorCandidateList(): PluginEditorCandidate[] {
  ensurePluginEditorCandidates();
  return usePluginEditorCandidates((s) => s.candidates);
}

/** 测试专用：重置订阅标记。 */
export function resetPluginEditorCandidatesForTest(): void {
  subscribed = false;
  usePluginEditorCandidates.setState({ candidates: [], loaded: false });
}
