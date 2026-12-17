/**
 * 保活登记的对账：决定哪些常驻插件实例该销毁（走原来的卸载流程、释放会话）。
 *
 * 销毁时机：
 * - 标签已关闭，或已不再是插件主体（改用内置 / 换了别的打开方式）——这两种动作在 store 里
 *   已先过离开确认，这里只收尾；
 * - 插件被停用 / 卸载（候选里没有它）——有未保存修改的暂不销毁（候选读取偶发失败时不丢修改）；
 * - 超过 {@link PLUGIN_EDITOR_KEEP_ALIVE_MAX}：按最久未显示回收，跳过脏的；
 * - 切换活动项目：只回收隐藏且干净的；可见的、隐藏但脏的保留（记 warn）；
 * - 账号 / 企业切换：主界面按 scopeRevision 整体重挂，保活层卸载即全部销毁，并清空登记。
 *
 * 自动回收绝不静默丢弃有未保存修改的实例。
 */
import { useEffect, useRef } from "react";
import { logger } from "../../platform/log";
import { useEditorStore } from "../../stores/editorStore";
import { isFileTab, type EditorTab, type FileEditorTab } from "../../stores/editorTabs";
import { useWorkspaceStore } from "../../stores/workspaceStore";
import { findCandidate, type PluginEditorCandidate } from "./pluginEditorCatalog";
import { PLUGIN_EDITOR_KEEP_ALIVE_MAX } from "./pluginEditorConstants";
import {
  planKeepAliveEviction,
  releasePluginEditorKeepAlive,
  resetPluginEditorKeepAlive,
  showPluginEditorKeepAlive,
  usePluginEditorKeepAliveStore,
  type KeepAliveItem,
} from "./pluginEditorKeepAlive";
import {
  isPluginEditorTabVisible,
  listPluginEditorSlots,
  usePluginEditorSlotVersion,
} from "./pluginEditorSlotRegistry";
import { usePluginEditorCandidates } from "./pluginEditorStore";

/** 「没有活动项目（全局）」在项目切换比较里的键；与真实 uuid 不会相撞。 */
const GLOBAL_WORKSPACE_KEY = "global";

/** 按标签 id 取仍绑定插件编辑器的文件标签；已关闭或已解绑返回 null。 */
export function pluginTabOf(tabs: readonly EditorTab[], tabId: string): FileEditorTab | null {
  const tab = tabs.find((item) => item.id === tabId);
  return tab && isFileTab(tab) && tab.pluginEditor ? tab : null;
}

export interface KeepAliveReconcileInput {
  entries: Record<string, number>;
  tabs: readonly EditorTab[];
  candidates: readonly PluginEditorCandidate[];
  loaded: boolean;
  isVisible: (tabId: string) => boolean;
  max: number;
}

export interface KeepAliveReconcilePlan {
  release: string[];
  /** 插件已不可用、但有未保存修改而暂不销毁的标签。 */
  keptUnavailable: string[];
  /** 回收后仍超出上限的个数（都脏 / 都可见）。 */
  overBy: number;
}

/** 纯函数：对账一次保活登记。 */
export function planKeepAliveReconcile(input: KeepAliveReconcileInput): KeepAliveReconcilePlan {
  const release: string[] = [];
  const keptUnavailable: string[] = [];
  const items: KeepAliveItem[] = [];
  for (const [tabId, seq] of Object.entries(input.entries)) {
    const tab = pluginTabOf(input.tabs, tabId);
    const binding = tab?.pluginEditor;
    if (!tab || !binding) {
      release.push(tabId);
      continue;
    }
    if (input.loaded && !findCandidate(input.candidates, binding.pluginId, binding.editorId)) {
      if (!tab.dirty) {
        release.push(tabId);
        continue;
      }
      keptUnavailable.push(tabId);
    }
    items.push({ tabId, seq, visible: input.isVisible(tabId), dirty: tab.dirty });
  }
  const { evict, overBy } = planKeepAliveEviction(items, input.max);
  return { release: [...release, ...evict], keptUnavailable, overBy };
}

/** 纯函数：切换活动项目时回收隐藏且干净的实例；隐藏但脏的列入 `keptDirty`。 */
export function planWorkspaceSwitchRelease(
  entries: Record<string, number>,
  tabs: readonly EditorTab[],
  isVisible: (tabId: string) => boolean,
): { release: string[]; keptDirty: string[] } {
  const release: string[] = [];
  const keptDirty: string[] = [];
  for (const tabId of Object.keys(entries)) {
    if (isVisible(tabId)) continue;
    if (pluginTabOf(tabs, tabId)?.dirty) keptDirty.push(tabId);
    else release.push(tabId);
  }
  return { release, keptDirty };
}

function useWorkspaceSwitchRelease(): void {
  // null = 工作区状态尚未加载（启动期），不算一次切换。
  const workspaceKey = useWorkspaceStore((s) =>
    s.state ? (s.state.active_workspace?.uuid ?? GLOBAL_WORKSPACE_KEY) : null,
  );
  const previous = useRef(workspaceKey);
  useEffect(() => {
    const before = previous.current;
    previous.current = workspaceKey;
    if (before === null || before === workspaceKey) return;
    const plan = planWorkspaceSwitchRelease(
      usePluginEditorKeepAliveStore.getState().entries,
      useEditorStore.getState().tabs,
      isPluginEditorTabVisible,
    );
    releasePluginEditorKeepAlive(plan.release);
    if (plan.keptDirty.length > 0) {
      logger.warn("[plugin-editor] 切换项目：有未保存修改的隐藏插件编辑器继续保活", {
        count: plan.keptDirty.length,
      });
    }
  }, [workspaceKey]);
}

/** 保活层挂一次：随标签、候选、可见性变化对账；卸载时清空登记。 */
export function usePluginEditorKeepAliveReconcile(): void {
  const entries = usePluginEditorKeepAliveStore((s) => s.entries);
  const tabs = useEditorStore((s) => s.tabs);
  const candidates = usePluginEditorCandidates((s) => s.candidates);
  const loaded = usePluginEditorCandidates((s) => s.loaded);
  // 可见性只在登记表里，版本号变化时重新对账（隐藏后才可能被回收）。
  const slotVersion = usePluginEditorSlotVersion();
  const warnedOverBy = useRef(0);
  const warnedUnavailable = useRef(new Set<string>());

  useEffect(() => {
    // 保活层（重）挂载：已经在显示的槽位补登记；卸载即全部销毁，登记随之清空。
    for (const [tabId] of listPluginEditorSlots()) showPluginEditorKeepAlive(tabId);
    return () => resetPluginEditorKeepAlive();
  }, []);

  useEffect(() => {
    const plan = planKeepAliveReconcile({
      entries,
      tabs,
      candidates,
      loaded,
      isVisible: isPluginEditorTabVisible,
      max: PLUGIN_EDITOR_KEEP_ALIVE_MAX,
    });
    releasePluginEditorKeepAlive(plan.release);
    if (plan.overBy > 0 && plan.overBy !== warnedOverBy.current) {
      logger.warn(
        `[plugin-editor] 保活实例超过上限 ${PLUGIN_EDITOR_KEEP_ALIVE_MAX}：其余都有未保存修改或正在显示，暂不回收`,
        { overBy: plan.overBy },
      );
    }
    warnedOverBy.current = plan.overBy;
    const kept = new Set(plan.keptUnavailable);
    for (const tabId of kept) {
      if (warnedUnavailable.current.has(tabId)) continue;
      logger.warn("[plugin-editor] 插件已不可用，但标签有未保存修改，暂不销毁实例", {
        pluginId: pluginTabOf(tabs, tabId)?.pluginEditor?.pluginId ?? null,
      });
    }
    warnedUnavailable.current = kept;
  }, [entries, tabs, candidates, loaded, slotVersion]);

  useWorkspaceSwitchRelease();
}
