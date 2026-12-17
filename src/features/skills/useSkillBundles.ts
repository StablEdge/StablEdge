import { useCallback, useEffect, useState } from "react";
import { create } from "zustand";
import {
  addSkillBundleMembers,
  createSkillBundle,
  dissolveSkillBundle,
  listSkillBundles,
  removeSkillBundleMembers,
  renameSkillBundle,
  setSkillBundleEnabled,
  toSkillInstallError,
  uninstallSkillBundle,
  type SkillBundleSummary,
  type SkillInstallStructuredError,
} from "../../platform/skillInstall";
import { logger } from "../../platform/log";
import { useSkillRegistryRefresh } from "../skill-install";
import { BUNDLE_BUSY_NEW, BUNDLE_DEFAULT_EXPANDED } from "./skillBundleConstants";

interface BundleExpandState {
  expanded: Record<string, boolean>;
  setExpanded: (bundleId: string, expanded: boolean) => void;
}

/** #14 展开状态只放内存（不 persist），本次会话内切页回来还记得，重启后回到默认。 */
export const useBundleExpandStore = create<BundleExpandState>((set) => ({
  expanded: {},
  setExpanded: (bundleId, expanded) =>
    set((state) => ({ expanded: { ...state.expanded, [bundleId]: expanded } })),
}));

export function useBundleExpanded(bundleId: string): [boolean, (next: boolean) => void] {
  const expanded = useBundleExpandStore(
    (state) => state.expanded[bundleId] ?? BUNDLE_DEFAULT_EXPANDED,
  );
  const setExpanded = useBundleExpandStore((state) => state.setExpanded);
  return [expanded, (next) => setExpanded(bundleId, next)];
}

interface UseSkillBundlesOptions {
  /** 合集启停 / 卸载后重读 Skill 列表（沿用页面现有的 `loadSkills` + `SKILLS_CHANGED`）。 */
  onSkillsChanged: () => void | Promise<unknown>;
}

/**
 * 合集列表与整组操作。刷新时机沿用现有 Skill 列表：宿主 registry 变更事件
 * （`useSkillRegistryRefresh`）到达时重读；本地操作完成后也主动重读一次。
 */
export function useSkillBundles({ onSkillsChanged }: UseSkillBundlesOptions) {
  const [bundles, setBundles] = useState<SkillBundleSummary[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<SkillInstallStructuredError | null>(null);

  const reload = useCallback(async () => {
    try {
      setBundles(await listSkillBundles());
    } catch (cause) {
      logger.warn("skill bundle list failed", cause);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);
  useSkillRegistryRefresh(reload);

  /** 成功返回 `true`；失败时记入 `error`（页面顶部提示）并返回 `false`。 */
  const run = useCallback(
    async (bundleId: string, action: () => Promise<unknown>): Promise<boolean> => {
      setBusyId(bundleId);
      setError(null);
      try {
        await action();
        await reload();
        await onSkillsChanged();
        return true;
      } catch (cause) {
        logger.error("skill bundle action failed", cause);
        setError(toSkillInstallError(cause));
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [onSkillsChanged, reload],
  );

  const setEnabled = useCallback(
    (bundleId: string, enabled: boolean) =>
      run(bundleId, () => setSkillBundleEnabled(bundleId, enabled)),
    [run],
  );
  const uninstall = useCallback(
    (bundleId: string) => run(bundleId, () => uninstallSkillBundle(bundleId)),
    [run],
  );
  const create = useCallback(
    (name: string, skillUuids: string[]) =>
      run(BUNDLE_BUSY_NEW, () => createSkillBundle(name, skillUuids)),
    [run],
  );
  const addMembers = useCallback(
    (bundleId: string, skillUuids: string[]) =>
      run(bundleId, () => addSkillBundleMembers(bundleId, skillUuids)),
    [run],
  );
  const rename = useCallback(
    (bundleId: string, name: string) => run(bundleId, () => renameSkillBundle(bundleId, name)),
    [run],
  );
  const removeMembers = useCallback(
    (bundleId: string, skillUuids: string[]) =>
      run(bundleId, () => removeSkillBundleMembers(bundleId, skillUuids)),
    [run],
  );
  const dissolve = useCallback(
    (bundleId: string) => run(bundleId, () => dissolveSkillBundle(bundleId)),
    [run],
  );

  return {
    bundles,
    busyId,
    error,
    clearError: () => setError(null),
    reload,
    setEnabled,
    uninstall,
    create,
    addMembers,
    rename,
    removeMembers,
    dissolve,
  };
}
