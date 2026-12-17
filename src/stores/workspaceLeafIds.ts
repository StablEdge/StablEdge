/** 工作区布局树的 pane 种类与 leaf id 编解码；布局算法见 `workspaceLayoutTree`。 */

export const WORKSPACE_PANE_KIND = {
  FILE: "file",
  CONVERSATION: "conversation",
  EDITOR: "editor",
  TERMINAL: "terminal",
  PLUGIN: "plugin",
} as const;

/**
 * 常驻工作区：树上必定存在、有显隐开关。
 *
 * 插件不在其列——它可开可关，关掉就是从树上摘掉，因此没有显隐开关（那个开关的语义
 * 是「暂时藏起来，位置留着」）。位置本身照样落库，见 `PLUGIN_LEAF_PREFIX`。
 */
export const WORKSPACE_PANE_KIND_ORDER = [
  WORKSPACE_PANE_KIND.FILE,
  WORKSPACE_PANE_KIND.CONVERSATION,
  WORKSPACE_PANE_KIND.EDITOR,
  WORKSPACE_PANE_KIND.TERMINAL,
] as const;

export type WorkspacePaneKind = (typeof WORKSPACE_PANE_KIND)[keyof typeof WORKSPACE_PANE_KIND];

export type WorkspaceResidentPaneKind = (typeof WORKSPACE_PANE_KIND_ORDER)[number];

export function isResidentPaneKind(
  kind: WorkspacePaneKind | null,
): kind is WorkspaceResidentPaneKind {
  return kind !== null && (WORKSPACE_PANE_KIND_ORDER as readonly string[]).includes(kind);
}

/**
 * 编辑器 leaf 的 id 前缀。
 *
 * 文件区与对话区各只有一块，leaf id 就是种类名本身；编辑器可以有任意多个分屏组，
 * 于是用 `editor:<paneId>` 把分屏组的身份编进 leaf id。这样整棵树的 leaf 仍是扁平
 * 的字符串，移动 / 交换 / 剪枝等算法完全不必区分种类。
 */
export const EDITOR_LEAF_PREFIX = "editor:";

/**
 * 插件 leaf 的 id 前缀（`plugin:<pluginId>::<workspaceId>`）。
 *
 * 插件曾经是「盖在某一栏上的接管层」，摆放方式由 manifest 的 placement 说了算；现在
 * 它就是树上的一块，因而能和编辑器分屏一样被拖到任意位置。
 *
 * 身份取「插件 + 工作区」而非会话 id：会话每次打开都换一个 uuid，用它做 leaf id 的话
 * 位置一关就丢、更不可能跨重启记住。用稳定标识则位置能落库，且同一个插件工作区天然
 * 只占一块——再点一次「打开」是聚焦到原处，而不是并排开出第二个一模一样的它。
 */
export const PLUGIN_LEAF_PREFIX = "plugin:";

/** 插件 id 与工作区 id 在 leaf id 中的分隔符（两者本身都不含它）。 */
const PLUGIN_LEAF_SEPARATOR = "::";

/** `file` | `conversation` | `editor:<paneId>` | `plugin:<pluginId>::<workspaceId>`。 */
export type WorkspaceLeafId = string;

/** 插件 leaf 背后指向的那个「插件的某个工作区」。 */
export interface PluginLeafRef {
  pluginId: string;
  workspaceId: string;
}

export function editorLeafId(paneId: string): WorkspaceLeafId {
  return `${EDITOR_LEAF_PREFIX}${paneId}`;
}

export function pluginLeafId(pluginId: string, workspaceId: string): WorkspaceLeafId {
  return `${PLUGIN_LEAF_PREFIX}${pluginId}${PLUGIN_LEAF_SEPARATOR}${workspaceId}`;
}

/** 生成新的编辑器分屏组 id；`crypto.randomUUID` 在非安全上下文不可用时回退。 */
export function createEditorPaneId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c?.randomUUID) return `pane-${c.randomUUID()}`;
  return `pane-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** 取出编辑器 leaf 背后的分屏组 id；非编辑器 leaf 返回 null。 */
export function editorPaneIdOf(leafId: WorkspaceLeafId): string | null {
  if (!leafId.startsWith(EDITOR_LEAF_PREFIX)) return null;
  const paneId = leafId.slice(EDITOR_LEAF_PREFIX.length);
  return paneId || null;
}

/** 取出插件 leaf 指向的插件与工作区；非插件 leaf、或两段缺一则返回 null。 */
export function pluginLeafRefOf(leafId: WorkspaceLeafId): PluginLeafRef | null {
  if (!leafId.startsWith(PLUGIN_LEAF_PREFIX)) return null;
  const body = leafId.slice(PLUGIN_LEAF_PREFIX.length);
  const at = body.indexOf(PLUGIN_LEAF_SEPARATOR);
  if (at <= 0) return null;
  const pluginId = body.slice(0, at);
  const workspaceId = body.slice(at + PLUGIN_LEAF_SEPARATOR.length);
  return workspaceId ? { pluginId, workspaceId } : null;
}

/** 判定 leaf 属于哪个工作区；无法识别返回 null（供持久化解析拒绝脏数据）。 */
export function leafKindOf(leafId: WorkspaceLeafId): WorkspacePaneKind | null {
  if (leafId === WORKSPACE_PANE_KIND.FILE) return WORKSPACE_PANE_KIND.FILE;
  if (leafId === WORKSPACE_PANE_KIND.CONVERSATION) return WORKSPACE_PANE_KIND.CONVERSATION;
  if (leafId === WORKSPACE_PANE_KIND.TERMINAL) return WORKSPACE_PANE_KIND.TERMINAL;
  if (pluginLeafRefOf(leafId)) return WORKSPACE_PANE_KIND.PLUGIN;
  return editorPaneIdOf(leafId) ? WORKSPACE_PANE_KIND.EDITOR : null;
}
