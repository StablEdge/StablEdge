import { create } from "zustand";
import {
  fetchAgentGeneralSettings,
  patchAgentGeneralSettings,
  type AgentGeneralSettings,
} from "../features/settings/tabs/agent/generalSettings";
import {
  SETTINGS_SECTION,
  subscribeSettingsChanged,
} from "../features/settings/useSettingsChanged";

/** 通用设置里这几组被终端改了就重读（缓存时长与它们同存一份 general settings）。 */
const RELOAD_SECTIONS = [
  SETTINGS_SECTION.RUNTIME,
  SETTINGS_SECTION.SAFETY,
  SETTINGS_SECTION.MODELS,
  SETTINGS_SECTION.SUBAGENT_WS,
] as const;

/** 第一次 load 时才订阅，进程内只订一次（store 跟窗口同生命周期，不退订）。 */
let subscribed = false;

export type PromptCacheTtl = AgentGeneralSettings["prompt_cache_ttl"];

interface PromptCacheTtlState {
  value: PromptCacheTtl;
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  error: string | null;
  load: () => Promise<void>;
  setValue: (value: PromptCacheTtl) => Promise<void>;
}

export const usePromptCacheTtlStore = create<PromptCacheTtlState>((set, get) => ({
  value: "1h",
  loaded: false,
  loading: false,
  saving: false,
  error: null,

  load: async () => {
    if (!subscribed) {
      subscribed = true;
      subscribeSettingsChanged(RELOAD_SECTIONS, () => {
        set({ loaded: false });
        void get().load();
      });
    }
    if (get().loaded || get().loading) return;
    set({ loading: true, error: null });
    try {
      const snapshot = await fetchAgentGeneralSettings();
      set({ value: snapshot.prompt_cache_ttl, loaded: true });
    } catch (error) {
      set({ error: String(error) });
    } finally {
      set({ loading: false });
    }
  },

  setValue: async (value) => {
    if (get().saving || value === get().value) return;
    set({ saving: true, error: null });
    try {
      const snapshot = await patchAgentGeneralSettings({ prompt_cache_ttl: value });
      set({ value: snapshot.prompt_cache_ttl, loaded: true });
    } catch (error) {
      set({ error: String(error) });
      throw error;
    } finally {
      set({ saving: false });
    }
  },
}));
