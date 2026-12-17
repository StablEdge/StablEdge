/**
 * 编辑工作区分屏「归属关系」的纯数据模型与算法（无 React / IO 依赖，可单测）。
 *
 * 分屏组怎么排、各占多少，由工作区布局树持有（见 `workspaceLayoutTree`）——每个分屏
 * 组就是那棵树上的一个叶子，因此一个终端分屏可以单独摆到文件树下方。本模块只回答
 * 另一半问题：**哪个标签属于哪个分屏组**。
 *
 * 编辑器共享一份全局 `tabs`：`tabPaneId` 记录每个 tab 归属哪个 pane，每个 pane 维护
 * 自己的 `activeTabId`，保证同一 tab（尤其 browser / terminal）只在一个 pane 渲染，
 * 不重复挂载原生 WebView / xterm。
 *
 * `reconcileEditorPaneLayout` 是幂等的归一函数：给定 tabs / activeKey / 布局树给出的
 * pane 集合，产出自洽的 panes / 归属 / 激活态——新 tab 落到当前 active pane、失效归属
 * 回收、各 pane 激活 tab 校正、全局 `activeKey` 与 active pane 同步。store 在订阅里
 * 调用它，既有的 open/close/setActive 等动作因此无需感知分屏。
 */
import { BINDABLE_TAB_KINDS, isEditorTabKind, type EditorTabKind } from "./editorTabs";

/** 单个 pane 的运行态：身份 + 当前激活 tab（归属关系存在 `tabPaneId`）。 */
export interface EditorPaneState {
  id: string;
  activeTabId: string | null;
}

/**
 * 「标签种类 → pane」路由表：把某个种类固定到某个分屏后，该种类**新打开**的标签
 * 一律落到这个 pane，而不是当前聚焦的 pane（例如把 terminal 固定到下方分屏，此后
 * 所有终端都在下面开）。
 *
 * 只影响落点，不锁死归属：用户仍可把单个标签拖到别的分屏，只有下一个新标签才会
 * 再按表落回。
 */
export type TabKindPaneBinding = Partial<Record<EditorTabKind, string>>;

/** 归一算法只关心标签的身份与种类，不关心其余字段。 */
export interface TabIdentity {
  id: string;
  kind: EditorTabKind;
}

export interface PaneLayoutInput {
  tabs: readonly TabIdentity[];
  activeKey: string | null;
  panes: readonly EditorPaneState[];
  tabPaneId: Readonly<Record<string, string>>;
  /** 种类固定表；未固定的种类落到 active pane。 */
  tabKindPane: TabKindPaneBinding;
  /** 布局树当前给出的分屏组集合（视觉顺序）。 */
  paneIds: readonly string[];
  activePaneId: string;
}

export interface PaneLayoutResult {
  panes: EditorPaneState[];
  tabPaneId: Record<string, string>;
  activePaneId: string;
  activeKey: string | null;
}

/**
 * 归一化分屏归属到自洽状态（幂等）：
 * 1. 按布局树给出的 pane 集合重建 panes（保留已有 activeTabId，丢弃已消失的 pane）。
 * 2. 回收失效归属（tab 不存在 / pane 不存在），未归属的 tab 按 `tabKindPane` 落到其
 *    种类固定的 pane，没有固定则落到 active pane。
 *    所有 open* 动作都不设置归属，因此这里是新标签落点的唯一决策处；关掉一个分屏后
 *    它名下的标签也走这条路回到仍在的分屏。
 * 3. 校正每个 pane 的 activeTabId 为其名下存在的 tab（缺省取最后一个，空则 null）。
 * 4. 以全局 `activeKey` 为焦点真相：其归属 pane 成为 active pane 并激活该 tab；
 *    `activeKey` 失效时反过来跟随 active pane 的 activeTabId。
 */
export function reconcileEditorPaneLayout(input: PaneLayoutInput): PaneLayoutResult {
  const leafIds = input.paneIds;
  const leafSet = new Set(leafIds);

  let activePaneId = leafSet.has(input.activePaneId) ? input.activePaneId : leafIds[0];

  const prevById = new Map(input.panes.map((p) => [p.id, p]));
  const panes: EditorPaneState[] = leafIds.map((id) => ({
    id,
    activeTabId: prevById.get(id)?.activeTabId ?? null,
  }));
  const paneIndex = new Map(panes.map((p, i) => [p.id, i]));

  const tabSet = new Set(input.tabs.map((t) => t.id));
  const tabPaneId: Record<string, string> = {};
  for (const [tabId, paneId] of Object.entries(input.tabPaneId)) {
    if (tabSet.has(tabId) && leafSet.has(paneId)) tabPaneId[tabId] = paneId;
  }
  for (const tab of input.tabs) {
    if (tabPaneId[tab.id]) continue;
    // 固定 pane 可能已随分屏关闭而失效，此时退回 active pane。
    const bound = input.tabKindPane[tab.kind];
    tabPaneId[tab.id] = bound && leafSet.has(bound) ? bound : activePaneId;
  }

  const ownedByPane = new Map<string, string[]>();
  for (const id of leafIds) ownedByPane.set(id, []);
  for (const tab of input.tabs) ownedByPane.get(tabPaneId[tab.id])?.push(tab.id);

  for (const pane of panes) {
    const owned = ownedByPane.get(pane.id) ?? [];
    if (pane.activeTabId && owned.includes(pane.activeTabId)) continue;
    pane.activeTabId = owned.length > 0 ? owned[owned.length - 1] : null;
  }

  let activeKey = input.activeKey;
  if (activeKey && tabSet.has(activeKey)) {
    const owner = tabPaneId[activeKey];
    activePaneId = owner;
    const idx = paneIndex.get(owner);
    if (idx !== undefined) panes[idx].activeTabId = activeKey;
  } else {
    const idx = paneIndex.get(activePaneId);
    activeKey = idx !== undefined ? panes[idx].activeTabId : null;
  }

  return { panes, tabPaneId, activePaneId, activeKey };
}

/** 从持久化的 `unknown` 解析校验 pane 数组（仅保留 id 为非空字符串的项）。 */
export function parsePaneStates(value: unknown): EditorPaneState[] {
  if (!Array.isArray(value)) return [];
  const panes: EditorPaneState[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const obj = raw as Record<string, unknown>;
    if (typeof obj.id !== "string" || !obj.id) continue;
    panes.push({
      id: obj.id,
      activeTabId: typeof obj.activeTabId === "string" ? obj.activeTabId : null,
    });
  }
  return panes;
}

/** 从持久化的 `unknown` 解析校验 tab→pane 归属表（仅保留 string→string 项）。 */
export function parseTabPaneId(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (typeof v === "string" && v) out[k] = v;
  }
  return out;
}

/** 从持久化的 `unknown` 解析校验种类固定表（仅保留合法种类 → 非空字符串的项）。 */
export function parseTabKindPane(value: unknown): TabKindPaneBinding {
  if (!value || typeof value !== "object") return {};
  const bindable = new Set<string>(BINDABLE_TAB_KINDS);
  const out: TabKindPaneBinding = {};
  for (const [kind, paneId] of Object.entries(value as Record<string, unknown>)) {
    if (bindable.has(kind) && isEditorTabKind(kind) && typeof paneId === "string" && paneId) {
      out[kind] = paneId;
    }
  }
  return out;
}

/**
 * 把指向已消失 pane 的固定项改指到 `fallbackPaneId`。
 *
 * 关掉一个分屏时，「这类东西归在一起」的意图应该跟着标签一起搬走，而不是直接失效；
 * 恢复快照时分屏树与固定表可能对不上，同一个函数顺带做自愈。
 */
export function repointTabKindPane(
  binding: TabKindPaneBinding,
  paneIds: readonly string[],
  fallbackPaneId: string,
): TabKindPaneBinding {
  const alive = new Set(paneIds);
  const out: TabKindPaneBinding = {};
  for (const [kind, paneId] of Object.entries(binding)) {
    if (!isEditorTabKind(kind) || !paneId) continue;
    out[kind] = alive.has(paneId) ? paneId : fallbackPaneId;
  }
  return out;
}

/** 两个布局结果是否等价（供订阅里判断是否需要 set，避免无谓写入 / 死循环）。 */
export function isSameLayoutResult(a: PaneLayoutResult, b: PaneLayoutResult): boolean {
  return (
    a.activePaneId === b.activePaneId &&
    a.activeKey === b.activeKey &&
    a.panes.length === b.panes.length &&
    a.panes.every((p, i) => p.id === b.panes[i].id && p.activeTabId === b.panes[i].activeTabId) &&
    sameRecord(a.tabPaneId, b.tabPaneId)
  );
}

function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a);
  if (ak.length !== Object.keys(b).length) return false;
  return ak.every((k) => a[k] === b[k]);
}
