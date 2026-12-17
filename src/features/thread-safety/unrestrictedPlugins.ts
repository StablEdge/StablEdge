/**
 * 前端侧的插件集合，只用于**展示**（横幅附注）与上报插件登记；拦截与发送兜底全在宿主
 * （docs/mode/手机安全档契约.md §7.8）。
 */
import { useEffect, useState } from "react";
import { listWorkerPolicyGrants } from "../../platform/pluginWorkers";
import { logger } from "../../platform/log";
import { pluginLeafRefOf } from "../../stores/workspaceLeafIds";
import { useThreadSafetyStore } from "../../stores/threadSafetyStore";
import {
  activationThreadKey,
  residentPlugins,
  threadActivatedIds,
  usePluginActivationStore,
} from "../plugin-workspace/pluginActivationStore";
import { SAFETY_SOURCE } from "./constants";

const UNRESTRICTED = "unrestricted";

/** 本对话会用到的插件：对话点亮的 + 锚定在本对话的工作区插件块 + 常驻的。 */
export function threadPluginIds(threadId: string): Set<string> {
  const plugins = usePluginActivationStore.getState();
  const key = activationThreadKey(threadId);
  const ids = new Set(threadActivatedIds(plugins, key));
  for (const [leafId, anchor] of Object.entries(plugins.surfaceAnchors)) {
    const ref = anchor === key ? pluginLeafRefOf(leafId) : null;
    if (ref) ids.add(ref.pluginId);
  }
  for (const plugin of residentPlugins(plugins)) ids.add(plugin.pluginId);
  return ids;
}

/** 上报给宿主登记表的那部分：点亮的 + 锚定插件块（常驻由宿主自己合并，§7.8.1）。 */
export function registryPluginIds(threadId: string): string[] {
  const plugins = usePluginActivationStore.getState();
  const key = activationThreadKey(threadId);
  const ids = new Set(threadActivatedIds(plugins, key));
  for (const [leafId, anchor] of Object.entries(plugins.surfaceAnchors)) {
    const ref = anchor === key ? pluginLeafRefOf(leafId) : null;
    if (ref) ids.add(ref.pluginId);
  }
  return [...ids].sort();
}

async function unrestrictedAmong(ids: string[]): Promise<Set<string>> {
  const hits = await Promise.all(
    ids.map(async (id) => {
      try {
        const grants = await listWorkerPolicyGrants(id);
        return grants.some((grant) => grant.policy === UNRESTRICTED) ? id : null;
      } catch (error) {
        logger.debug("[thread-safety] grant lookup failed", error);
        return null;
      }
    }),
  );
  return new Set(hits.filter((id): id is string => id !== null));
}

/** 手机放宽中的对话所用插件里，哪些被授了本电脑模式（横幅附注用，镜像或插件变化时重查）。 */
export function useUnrestrictedPluginIds(): Set<string> {
  const entries = useThreadSafetyStore((state) => state.entries);
  const activation = usePluginActivationStore((state) => state);
  const [found, setFound] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    const ids = new Set<string>();
    for (const [threadId, entry] of Object.entries(entries)) {
      if (entry.source === SAFETY_SOURCE.MOBILE)
        threadPluginIds(threadId).forEach((id) => ids.add(id));
    }
    if (ids.size === 0) {
      setFound(new Set());
      return;
    }
    let cancelled = false;
    void unrestrictedAmong([...ids]).then((hit) => {
      if (!cancelled) setFound(hit);
    });
    return () => {
      cancelled = true;
    };
  }, [entries, activation]);
  return found;
}
