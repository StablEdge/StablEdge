/**
 * 工作区布局树的持久化解析、序列化与旧偏好迁移（无 React 依赖，可单测）。
 *
 * 读取一律经 `readWorkspaceLayout`：新键缺失时从旧版「三栏顺序 + 逐栏像素宽」换算出
 * 等价的横排树，因此升级后用户看到的排布与升级前一致。编辑器旧的内部分屏树是另一条
 * 迁移线（见 `parseLegacyEditorSplitRoot`）——它落在编辑器自己的快照里、异步读回，
 * 拿到后再嫁接到布局树上，用户原来拆好的分屏不会因为升级而合并回一块。
 */
import {
  PREF_KEY_CHAT_WORKSPACE_LAYOUT,
  PREF_KEY_CHAT_WORKSPACE_ORDER,
  PREF_KEY_CONVERSATION_HIDDEN,
  PREF_KEY_EDITOR_PANEL_HIDDEN,
  PREF_KEY_FILE_PANEL_HIDDEN,
  PREF_KEY_TERMINAL_PANEL_HIDDEN,
} from "../components/Layout/layoutPrefs";
import {
  CONVERSATION_MIN_WIDTH,
  PANEL_DEFAULT_WIDTH,
  PANEL_MIN_WIDTH,
} from "../components/Layout/projectFiles/constants";
import {
  EDITOR_DEFAULT_PANE_ID,
  EDITOR_DEFAULT_WIDTH,
  EDITOR_MAX_PANES,
  EDITOR_MIN_WIDTH,
  EDITOR_TERMINAL_PANE_ID,
} from "../components/editor/constants";
import {
  WORKSPACE_PANE_KIND,
  WORKSPACE_SPLIT_DIRECTION,
  WORKSPACE_SPLIT_DEFAULT_RATIO,
  clampWorkspaceRatio,
  collectEditorPaneIds,
  collectLeafIds,
  createEditorPaneId,
  defaultWorkspaceLayout,
  editorLeafId,
  ensureRequiredLeaves,
  leafKindOf,
  makeWorkspaceLeaf,
  rowLayoutFromWeights,
  type WorkspaceLeafId,
  type WorkspaceNode,
  type WorkspaceSplitDirection,
} from "./workspaceLayoutTree";

/** 布局树偏好的 schema 版本号；将来格式变更时据此迁移。 */
export const CHAT_WORKSPACE_LAYOUT_SCHEMA_VERSION = 3;

export type PrefValues = Readonly<Record<string, string | undefined>>;

/**
 * 从未写过布局树、旧顺序和任一栏显隐：视为全新用户。
 * 已有树或旧顺序的老用户即使四个 hidden 键都缺，也不走办公显隐缺省。
 */
export function isFreshChatWorkspacePrefs(values: PrefValues): boolean {
  return (
    !values[PREF_KEY_CHAT_WORKSPACE_LAYOUT] &&
    !values[PREF_KEY_CHAT_WORKSPACE_ORDER] &&
    values[PREF_KEY_FILE_PANEL_HIDDEN] == null &&
    values[PREF_KEY_CONVERSATION_HIDDEN] == null &&
    values[PREF_KEY_EDITOR_PANEL_HIDDEN] == null &&
    values[PREF_KEY_TERMINAL_PANEL_HIDDEN] == null
  );
}

/**
 * 读出当前布局树。
 *
 * 优先解析新键；缺失或非法时回退到旧偏好迁移，仍拿不到就用默认布局。无论走哪条路，
 * 结果都保证含文件区、对话区与至少一个编辑器分屏（缺的补在最右侧）。
 */
export function readWorkspaceLayout(values: PrefValues): WorkspaceNode {
  const parsed = parseStoredLayout(values[PREF_KEY_CHAT_WORKSPACE_LAYOUT]);
  return normalizeWorkspaceLayout(parsed ?? migrateFromLegacyPrefs(values));
}

/** 统一升级并补齐任意来源的布局树（当前偏好、自定义预设均必须走此入口）。 */
export function normalizeWorkspaceLayout(root: WorkspaceNode): WorkspaceNode {
  return ensureRequiredLeaves(migrateTerminalWorkspace(root), EDITOR_DEFAULT_PANE_ID);
}

/** v2 的代码布局用第二个 editor leaf 承载终端；v3 将它原位升级为独立终端工作区。 */
function migrateTerminalWorkspace(root: WorkspaceNode): WorkspaceNode {
  const legacyTerminalLeaf = editorLeafId(EDITOR_TERMINAL_PANE_ID);
  const leaves = collectLeafIds(root);
  if (leaves.includes(WORKSPACE_PANE_KIND.TERMINAL) || !leaves.includes(legacyTerminalLeaf)) {
    return root;
  }
  const replace = (node: WorkspaceNode): WorkspaceNode => {
    if (node.type === "leaf") {
      return node.leafId === legacyTerminalLeaf
        ? makeWorkspaceLeaf(WORKSPACE_PANE_KIND.TERMINAL)
        : node;
    }
    return { ...node, children: [replace(node.children[0]), replace(node.children[1])] };
  };
  return replace(root);
}

/**
 * 插件 leaf 与常驻工作区一同落库。
 *
 * 存的是「插件 + 工作区」而非会话 id，所以下次启动照样认得出该在哪儿开哪个插件；开不
 * 起来（插件被删 / 被禁用）时由恢复流程把这块剪掉，见 `restorePluginLeaves`。
 */
export function serializeWorkspaceLayout(root: WorkspaceNode): string {
  return JSON.stringify({ version: CHAT_WORKSPACE_LAYOUT_SCHEMA_VERSION, root });
}

function parseStoredLayout(raw: string | undefined): WorkspaceNode | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  return parseWorkspaceLayout((parsed as { root?: unknown }).root);
}

/**
 * 解析并校验一棵布局树：leaf id 必须可识别且不重复，编辑器分屏数不得超过上限。
 * 任何一处不合法都整棵拒绝（返回 null），由调用方回退迁移 / 默认布局。
 */
export function parseWorkspaceLayout(value: unknown): WorkspaceNode | null {
  const seen = new Set<WorkspaceLeafId>();
  const node = parseNode(value, seen);
  if (!node) return null;
  if (collectEditorPaneIds(node).length > EDITOR_MAX_PANES) return null;
  return node;
}

function parseNode(value: unknown, seen: Set<WorkspaceLeafId>): WorkspaceNode | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj.type === "leaf") {
    // v1 的字段名是 `paneId`（那时 leaf 只可能是三栏之一）；这里同时接受，让老快照
    // 原地升级而不是被判非法后整棵重置。
    const raw = typeof obj.leafId === "string" ? obj.leafId : obj.paneId;
    if (typeof raw !== "string" || !leafKindOf(raw) || seen.has(raw)) return null;
    seen.add(raw);
    return makeWorkspaceLeaf(raw);
  }
  if (obj.type !== "split") return null;
  const direction = parseDirection(obj.direction);
  if (!direction) return null;
  if (!Array.isArray(obj.children) || obj.children.length !== 2) return null;
  const first = parseNode(obj.children[0], seen);
  const second = parseNode(obj.children[1], seen);
  if (!first || !second) return null;
  return {
    type: "split",
    direction,
    ratio: clampWorkspaceRatio(
      typeof obj.ratio === "number" ? obj.ratio : WORKSPACE_SPLIT_DEFAULT_RATIO,
    ),
    children: [first, second],
  };
}

function parseDirection(value: unknown): WorkspaceSplitDirection | null {
  if (value === WORKSPACE_SPLIT_DIRECTION.ROW) return WORKSPACE_SPLIT_DIRECTION.ROW;
  if (value === WORKSPACE_SPLIT_DIRECTION.COLUMN) return WORKSPACE_SPLIT_DIRECTION.COLUMN;
  return null;
}

/* ------------------------------------------------------------------ *
 * 旧偏好迁移（迁移窗口过去后可整体删除）
 * ------------------------------------------------------------------ */

/**
 * 旧版「三栏顺序 + 各栏像素宽」→ 等价的横排布局树。
 *
 * 旧模型里对话区是 flex 填充栏、宽度随窗口变，所以它存的像素值只是个起点；这里直接
 * 拿三个像素值当相对权重换算比例，视觉上与升级前基本一致。
 */
function migrateFromLegacyPrefs(values: PrefValues): WorkspaceNode {
  const order = parseLegacyPaneOrder(values[PREF_KEY_CHAT_WORKSPACE_ORDER]);
  if (!order) return defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID);
  const widths = readLegacyPaneWidths(values);
  return rowLayoutFromWeights(order, (leafId) => {
    if (leafId === WORKSPACE_PANE_KIND.FILE) return widths.file;
    if (leafId === WORKSPACE_PANE_KIND.CONVERSATION) return widths.conversation;
    return widths.editor;
  });
}

/** 旧顺序键存的是 `{ version, order: ["file","conversation","editor"] }`。 */
function parseLegacyPaneOrder(raw: string | undefined): WorkspaceLeafId[] | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const order = (parsed as { order?: unknown } | null)?.order;
  if (!Array.isArray(order)) return null;
  const seen = new Set<string>();
  const out: WorkspaceLeafId[] = [];
  for (const item of order) {
    if (typeof item !== "string" || seen.has(item)) continue;
    if (item === WORKSPACE_PANE_KIND.FILE || item === WORKSPACE_PANE_KIND.CONVERSATION) {
      seen.add(item);
      out.push(item);
    } else if (item === WORKSPACE_PANE_KIND.EDITOR) {
      seen.add(item);
      out.push(editorLeafId(EDITOR_DEFAULT_PANE_ID));
    }
  }
  return out.length > 0 ? out : null;
}

/** 旧键只有窗口化 / 最大化两套；比例是尺度无关的，取窗口化那套换算即可。 */
const LEGACY_WIDTH_KEYS = {
  file: "layout.chatPane.windowed.projectFiles",
  conversation: "layout.chatPane.windowed.conversation",
  editor: "layout.chatPane.windowed.editor",
} as const;

function readLegacyPaneWidths(values: PrefValues) {
  const parse = (raw: string | undefined, fallback: number, min: number) => {
    const n = raw ? parseInt(raw, 10) : NaN;
    return Number.isFinite(n) ? Math.max(min, n) : fallback;
  };
  return {
    file: parse(values[LEGACY_WIDTH_KEYS.file], PANEL_DEFAULT_WIDTH, PANEL_MIN_WIDTH),
    conversation: parse(
      values[LEGACY_WIDTH_KEYS.conversation],
      CONVERSATION_MIN_WIDTH,
      CONVERSATION_MIN_WIDTH,
    ),
    editor: parse(values[LEGACY_WIDTH_KEYS.editor], EDITOR_DEFAULT_WIDTH, EDITOR_MIN_WIDTH),
  };
}

/**
 * 旧版编辑器**内部**分屏树 → 由编辑器 leaf 组成的布局子树。
 *
 * 结构与方向完全同构，差别只在 leaf 从「裸 paneId」变成「`editor:<paneId>`」，所以逐
 * 节点换个壳即可。只有一个 leaf 的旧树没有信息量（等于没拆分），返回 null 让调用方
 * 保持现状。
 */
export function parseLegacyEditorSplitRoot(value: unknown): WorkspaceNode | null {
  const seen = new Set<string>();
  const node = parseLegacyEditorNode(value, seen);
  if (!node || seen.size <= 1 || seen.size > EDITOR_MAX_PANES) return null;
  return node;
}

function parseLegacyEditorNode(value: unknown, seen: Set<string>): WorkspaceNode | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  if (obj.type === "leaf") {
    const paneId = typeof obj.paneId === "string" && obj.paneId ? obj.paneId : createEditorPaneId();
    if (seen.has(paneId)) return null;
    seen.add(paneId);
    return makeWorkspaceLeaf(editorLeafId(paneId));
  }
  if (obj.type !== "split") return null;
  const direction = parseDirection(obj.direction);
  if (!direction) return null;
  if (!Array.isArray(obj.children) || obj.children.length !== 2) return null;
  const first = parseLegacyEditorNode(obj.children[0], seen);
  const second = parseLegacyEditorNode(obj.children[1], seen);
  if (!first || !second) return null;
  return {
    type: "split",
    direction,
    ratio: clampWorkspaceRatio(
      typeof obj.ratio === "number" ? obj.ratio : WORKSPACE_SPLIT_DEFAULT_RATIO,
    ),
    children: [first, second],
  };
}
