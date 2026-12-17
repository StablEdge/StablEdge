import { useMemo } from "react";
import { useChatStore } from "../../stores/chatStore";
import {
  activationMode,
  activationThreadKey,
  usePluginActivationStore,
  type ActivatablePlugin,
  type PluginActivationMode,
} from "./pluginActivationStore";

export interface PluginActivationItem {
  plugin: ActivatablePlugin;
  mode: PluginActivationMode;
  /** 本轮发送会签发：常驻，或当前对话已点亮。 */
  active: boolean;
}

/**
 * 对话的激活键。输入框里的控件传自己所属的 `threadId`（`null` = 新对话草稿），
 * 分栏时才不会去改另一栏的对话；不传（顶栏等全局入口）时取当前活动对话。
 */
export function useActivationThreadKey(threadId?: string | null): string {
  const activeThreadId = useChatStore((state) => state.activeThreadId);
  return activationThreadKey(threadId === undefined ? activeThreadId : threadId);
}

export function usePluginActivationItems(threadKey: string): PluginActivationItem[] {
  const catalog = usePluginActivationStore((state) => state.catalog);
  const modes = usePluginActivationStore((state) => state.modes);
  const activated = usePluginActivationStore((state) => state.activatedByThread[threadKey]);
  return useMemo(
    () =>
      catalog.map((plugin) => {
        const mode = activationMode({ modes }, plugin.pluginId);
        return {
          plugin,
          mode,
          active: mode === "resident" || Boolean(activated?.includes(plugin.pluginId)),
        };
      }),
    [catalog, modes, activated],
  );
}
