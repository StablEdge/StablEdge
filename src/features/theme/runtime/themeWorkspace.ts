/**
 * 把主题带的面板摆放（`layout.workspace`）换算成本机可直接还原的布局快照（方案 2.8）。
 *
 * 宿主导入时已把摆放规范化：叶子是 `{ type: "leaf", kind, leafId }`，编辑器叶子的 id 是
 * 宿主随机生成的 `editor:pane-theme-<hex>`，插件位是 `pluginSlot`（最多一个）。这里：
 * - 编辑器叶子按视觉顺序换成用户当前的分屏组 id（多出来的保留主题的 id），已开的标签和
 *   「某类标签固定在某组」的设置尽量不动；
 * - 插件位放用户已经开着的第一个插件，没有就去掉；其余开着的插件叠成一列挂在第一个编辑器
 *   右侧——应用主题不会关掉任何插件；
 * - 显隐只覆盖主题明确给了布尔值的那几项，其余沿用当前。
 *
 * 还原应用前备份时同样要保住「当前开着的插件」，见 `withOpenPlugins`。
 */
import type { JsonValue } from "../../../generated/commands";
import type { ChatPaneHiddenFlags } from "../../chat-workspace/chatPaneVisibility";
import { usePluginWorkspaceStore } from "../../plugin-workspace/pluginWorkspaceStore";
import type { TabKindPaneBinding } from "../../../stores/editorSplitLayout";
import { createEditorPaneId, editorLeafId, editorPaneIdOf } from "../../../stores/workspaceLeafIds";
import {
  normalizeWorkspaceLayout,
  parseWorkspaceLayout,
} from "../../../stores/workspaceLayoutPrefs";
import {
  WORKSPACE_SPLIT_DIRECTION,
  collectEditorPaneIds,
  collectLeafIds,
  collectPluginLeafIds,
  isWorkspaceLeaf,
  makeWorkspaceLeaf,
  removeLeaf,
  type WorkspaceLeafId,
  type WorkspaceNode,
} from "../../../stores/workspaceLayoutTree";
import { parseTabKindPane, type ThemeLayoutSnapshot } from "./themeLayout";

/** 主题里插件位的叶子 kind / id（与 `src-tauri/src/theme/layout.rs` 一致）。 */
export const THEME_PLUGIN_SLOT_KIND = "pluginSlot";
/** 解析期间插件位的占位叶子：长得像插件叶子才能过 `parseWorkspaceLayout`，铺之前一定换掉。 */
const SLOT_SENTINEL: WorkspaceLeafId = "plugin:__theme-slot__::slot";
const HIDDEN_KEYS = ["file", "conversation", "editor", "terminal"] as const;

type RawNode = Record<string, unknown>;

function asObject(value: unknown): RawNode | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as RawNode) : null;
}

/** 当前开着的插件叶子：先按树上的视觉顺序，再补只有会话、不在树上的。 */
export function openPluginLeafIds(root: WorkspaceNode): WorkspaceLeafId[] {
  const out = collectPluginLeafIds(root);
  for (const leafId of Object.keys(usePluginWorkspaceStore.getState().sessions)) {
    if (!out.includes(leafId)) out.push(leafId);
  }
  return out;
}

function replaceLeaf(
  node: WorkspaceNode,
  from: WorkspaceLeafId,
  to: WorkspaceLeafId,
): WorkspaceNode {
  if (isWorkspaceLeaf(node)) return node.leafId === from ? makeWorkspaceLeaf(to) : node;
  return {
    ...node,
    children: [replaceLeaf(node.children[0], from, to), replaceLeaf(node.children[1], from, to)],
  };
}

function stackColumn(leafIds: WorkspaceLeafId[]): WorkspaceNode {
  const [head, ...rest] = leafIds;
  if (rest.length === 0) return makeWorkspaceLeaf(head);
  return {
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.COLUMN,
    ratio: 1 / leafIds.length,
    children: [makeWorkspaceLeaf(head), stackColumn(rest)],
  };
}

/** 在 `target` 叶子右侧挂一棵子树；找不到目标就挂在整棵树右侧。 */
function attachRight(root: WorkspaceNode, target: WorkspaceLeafId | null, extra: WorkspaceNode) {
  const graft = (node: WorkspaceNode): WorkspaceNode => ({
    type: "split",
    direction: WORKSPACE_SPLIT_DIRECTION.ROW,
    ratio: 0.5,
    children: [node, extra],
  });
  if (!target || !collectLeafIds(root).includes(target)) return graft(root);
  const walk = (node: WorkspaceNode): WorkspaceNode => {
    if (isWorkspaceLeaf(node)) return node.leafId === target ? graft(node) : node;
    return { ...node, children: [walk(node.children[0]), walk(node.children[1])] };
  };
  return walk(root);
}

/**
 * 让一棵树里的插件叶子正好是 `open`：树上有但已经关掉的摘掉；树上的插件位（`slot`）放第一个
 * 还没位置的插件，没有就去掉；剩下的叠成一列挂在第一个编辑器右侧。
 */
export function withOpenPlugins(
  root: WorkspaceNode,
  open: readonly WorkspaceLeafId[],
  slot: WorkspaceLeafId | null = null,
): WorkspaceNode {
  const keep = new Set(open);
  let next = root;
  for (const leafId of collectPluginLeafIds(root)) {
    if (leafId !== slot && !keep.has(leafId)) next = removeLeaf(next, leafId);
  }
  const present = new Set(collectLeafIds(next));
  const pending = open.filter((leafId) => !present.has(leafId));
  if (slot && present.has(slot)) {
    const first = pending.shift();
    next = first ? replaceLeaf(next, slot, first) : removeLeaf(next, slot);
  }
  if (pending.length === 0) return next;
  const firstEditor = collectEditorPaneIds(next)[0];
  return attachRight(next, firstEditor ? editorLeafId(firstEditor) : null, stackColumn(pending));
}

/** 主题叶子 → 本机叶子 id；编辑器按顺序借用当前分屏组 id。 */
function mapThemeTree(raw: unknown, editorIds: Map<string, string>): unknown {
  const node = asObject(raw);
  if (!node) return raw;
  if (node.type === "split") {
    const children = Array.isArray(node.children)
      ? node.children.map((child) => mapThemeTree(child, editorIds))
      : node.children;
    return { ...node, children };
  }
  const kind = typeof node.kind === "string" ? node.kind : null;
  const leafId = typeof node.leafId === "string" ? node.leafId : null;
  if (kind === THEME_PLUGIN_SLOT_KIND || leafId === THEME_PLUGIN_SLOT_KIND) {
    return { type: "leaf", leafId: SLOT_SENTINEL };
  }
  const themePane = leafId ? editorPaneIdOf(leafId) : null;
  if (themePane)
    return { type: "leaf", leafId: editorLeafId(editorIds.get(themePane) ?? themePane) };
  return { type: "leaf", leafId: leafId ?? kind };
}

function collectRawEditorPanes(raw: unknown, out: string[]): string[] {
  const node = asObject(raw);
  if (!node) return out;
  if (Array.isArray(node.children))
    node.children.forEach((child) => collectRawEditorPanes(child, out));
  const paneId = typeof node.leafId === "string" ? editorPaneIdOf(node.leafId) : null;
  if (paneId) out.push(paneId);
  return out;
}

function editorIdMap(raw: unknown, current: readonly string[]): Map<string, string> {
  const themePanes = collectRawEditorPanes(raw, []);
  const used = new Set<string>();
  const map = new Map<string, string>();
  themePanes.forEach((themePane, index) => {
    let target = current[index] ?? themePane;
    if (used.has(target)) target = createEditorPaneId();
    used.add(target);
    map.set(themePane, target);
  });
  return map;
}

function mergeHidden(current: ChatPaneHiddenFlags, raw: unknown): ChatPaneHiddenFlags {
  const theme = asObject(raw) ?? {};
  const out = { ...current };
  for (const key of HIDDEN_KEYS) {
    if (typeof theme[key] === "boolean") out[key] = theme[key] as boolean;
  }
  return out;
}

function mergeTabKindPane(
  current: TabKindPaneBinding,
  raw: unknown,
  editorIds: Map<string, string>,
  root: WorkspaceNode,
): TabKindPaneBinding {
  const theme: Record<string, string> = {};
  for (const [kind, paneId] of Object.entries(asObject(raw) ?? {})) {
    if (typeof paneId === "string") theme[kind] = editorIds.get(paneId) ?? paneId;
  }
  return parseTabKindPane({ ...current, ...theme }, root);
}

/** 主题摆放 → 可直接还原的快照；摆放不合法返回 null（不动当前布局）。 */
export function buildThemeWorkspaceSnapshot(
  workspace: JsonValue | null | undefined,
  current: ThemeLayoutSnapshot,
): ThemeLayoutSnapshot | null {
  const theme = asObject(workspace);
  if (!theme) return null;
  const editorIds = editorIdMap(theme.root, collectEditorPaneIds(current.root));
  const parsed = parseWorkspaceLayout(mapThemeTree(theme.root, editorIds));
  if (!parsed) return null;
  const root = withOpenPlugins(
    normalizeWorkspaceLayout(parsed),
    openPluginLeafIds(current.root),
    SLOT_SENTINEL,
  );
  return {
    root,
    tabKindPane: mergeTabKindPane(current.tabKindPane, theme.tabKindPane, editorIds, root),
    hidden: mergeHidden(current.hidden, theme.hidden),
  };
}
