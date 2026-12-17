/**
 * 插件编辑器保活登记：哪些插件标签的 iframe / 会话仍常驻（切走只隐藏、不卸载）。
 *
 * - 标签第一次被显示（占位槽登记）时进入登记，之后切走只是隐藏；保活层
 *   （`PluginEditorKeepAliveLayer`）按登记渲染 `PluginEditorBody`，登记项被移除即走原来的卸载
 *   流程（关会话、解绑实例、忘记磁盘指纹）。
 * - 每次显示 / 隐藏都刷新序号，回收按「最久未显示」排序。
 * - 「可见」以占位槽登记为准（`pluginEditorSlotRegistry`）；「隐藏」= 在保活登记里但没有槽位。
 *
 * 只依赖 zustand 与槽位登记表，stores 经 leave guard / tab actions 引用它不成环。
 */
import { create } from "zustand";
import { isPluginEditorTabVisible } from "./pluginEditorSlotRegistry";

interface PluginEditorKeepAliveState {
  /** tabId → 最近一次显示或隐藏的序号（越大越新）。 */
  entries: Record<string, number>;
}

export const usePluginEditorKeepAliveStore = create<PluginEditorKeepAliveState>(() => ({
  entries: {},
}));

let seq = 0;

/** 标签被显示：进入（或刷新）保活登记。 */
export function showPluginEditorKeepAlive(tabId: string): void {
  seq += 1;
  const next = seq;
  usePluginEditorKeepAliveStore.setState((s) => ({ entries: { ...s.entries, [tabId]: next } }));
}

/** 标签被切走：只刷新序号（不新建登记），它从这一刻起开始「未显示」。 */
export function hidePluginEditorKeepAlive(tabId: string): void {
  if (!isPluginEditorKeptAlive(tabId)) return;
  showPluginEditorKeepAlive(tabId);
}

/** 移除登记：对应实例随即卸载、会话关闭。 */
export function releasePluginEditorKeepAlive(tabIds: readonly string[]): void {
  if (tabIds.length === 0) return;
  usePluginEditorKeepAliveStore.setState((s) => {
    const entries = { ...s.entries };
    for (const id of tabIds) delete entries[id];
    return { entries };
  });
}

/** 保活层卸载（账号切换整体重挂）时清空，重挂后按可见槽位重新登记。 */
export function resetPluginEditorKeepAlive(): void {
  usePluginEditorKeepAliveStore.setState({ entries: {} });
}

export function isPluginEditorKeptAlive(tabId: string): boolean {
  return tabId in usePluginEditorKeepAliveStore.getState().entries;
}

/**
 * 标签的插件实例还活着但当前没被显示。不在保活登记里的标签返回 false
 * （没有常驻实例，按改动前的「挂载即活跃」处理）。
 */
export function isPluginEditorHidden(tabId: string): boolean {
  return isPluginEditorKeptAlive(tabId) && !isPluginEditorTabVisible(tabId);
}

/** 回收规划的输入：一个保活项的序号、可见与未保存状态。 */
export interface KeepAliveItem {
  tabId: string;
  seq: number;
  visible: boolean;
  dirty: boolean;
}

/**
 * 超过上限时该回收哪些：只回收隐藏且没有未保存修改的，按最久未显示优先；脏的跳过、
 * 取下一个最旧的。`overBy` 为回收后仍超出的个数（全是脏 / 可见时允许超限，由调用方记 warn）。
 */
export function planKeepAliveEviction(
  items: readonly KeepAliveItem[],
  max: number,
): { evict: string[]; overBy: number } {
  const excess = items.length - max;
  if (excess <= 0) return { evict: [], overBy: 0 };
  const evict = items
    .filter((item) => !item.visible && !item.dirty)
    .sort((a, b) => a.seq - b.seq)
    .slice(0, excess)
    .map((item) => item.tabId);
  return { evict, overBy: excess - evict.length };
}
