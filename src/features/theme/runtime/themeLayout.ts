/**
 * 主题带的面板摆放（`layout.workspace`）与应用前的布局备份。
 *
 * 备份与主题里的摆放同形：`{ root, tabKindPane, hidden }`，与布局预设用的是同一套还原入口
 * （`applyWorkspaceLayoutSnapshot`）。应用主题时把备份连同 `layoutRevision` 交给宿主保存，
 * 撤回 / 重置 / 删除时宿主把备份还回来，这里再还原。
 *
 * `layoutRevision` 是铺完主题摆放之后布局快照的 FNV-1a 32 位哈希（布局没有自增修订号）；
 * 主题摆放怎么换算成本机树见 `themeWorkspace`。
 */
import type { JsonValue } from "../../../generated/commands";
import { applyWorkspaceLayoutSnapshot } from "../../chat-workspace/applyWorkspaceLayoutSnapshot";
import {
  readChatPaneHiddenFlags,
  type ChatPaneHiddenFlags,
} from "../../chat-workspace/chatPaneVisibility";
import { useEditorStore } from "../../../stores/editorStore";
import type { TabKindPaneBinding } from "../../../stores/editorSplitLayout";
import { BINDABLE_TAB_KINDS } from "../../../stores/editorTabs";
import { useWorkspaceLayoutStore } from "../../../stores/workspaceLayoutStore";
import {
  normalizeWorkspaceLayout,
  parseWorkspaceLayout,
} from "../../../stores/workspaceLayoutPrefs";
import { collectEditorPaneIds, type WorkspaceNode } from "../../../stores/workspaceLayoutTree";

export interface ThemeLayoutSnapshot {
  root: WorkspaceNode;
  tabKindPane: TabKindPaneBinding;
  hidden: ChatPaneHiddenFlags;
}

export function captureLayoutSnapshot(): ThemeLayoutSnapshot {
  return {
    root: useWorkspaceLayoutStore.getState().root,
    tabKindPane: { ...useEditorStore.getState().tabKindPane },
    hidden: readChatPaneHiddenFlags(),
  };
}

/** 键按字典序排好的 JSON：同一份布局不因对象字段顺序不同而哈希不同。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * FNV-1a 32 位；只用来认出「应用之后用户有没有动过布局」，不做安全用途。
 * 取的是铺完主题布局之后的快照；退回前再拍一次，哈希不同就问用户要不要恢复。
 */
export function layoutRevisionOf(snapshot: unknown): number {
  const text = stableStringify(snapshot);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

export function snapshotToJson(snapshot: ThemeLayoutSnapshot): JsonValue {
  return JSON.parse(JSON.stringify(snapshot)) as JsonValue;
}

function parseHidden(value: unknown): ChatPaneHiddenFlags | undefined {
  if (!value || typeof value !== "object") return undefined;
  const flags = value as Record<string, unknown>;
  const keys = ["file", "conversation", "editor"] as const;
  if (!keys.every((key) => typeof flags[key] === "boolean")) return undefined;
  return {
    file: flags.file as boolean,
    conversation: flags.conversation as boolean,
    editor: flags.editor as boolean,
    terminal: typeof flags.terminal === "boolean" ? flags.terminal : false,
  };
}

/** 只留可固定的标签种类、且指向 `root` 里确有的编辑器分屏组的项。 */
export function parseTabKindPane(value: unknown, root: WorkspaceNode): TabKindPaneBinding {
  if (!value || typeof value !== "object") return {};
  const allowed = new Set(collectEditorPaneIds(root));
  const bindable = new Set<string>(BINDABLE_TAB_KINDS);
  const out: TabKindPaneBinding = {};
  for (const [kind, paneId] of Object.entries(value as Record<string, unknown>)) {
    if (bindable.has(kind) && typeof paneId === "string" && allowed.has(paneId)) {
      out[kind as keyof TabKindPaneBinding] = paneId;
    }
  }
  return out;
}

/** 解析 `{ root, tabKindPane, hidden }`；树不合法返回 null（不动当前布局）。 */
export function parseLayoutSnapshot(
  value: JsonValue | null | undefined,
): ThemeLayoutSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  const parsed = parseWorkspaceLayout(obj.root);
  if (!parsed) return null;
  const root = normalizeWorkspaceLayout(parsed);
  const hidden = parseHidden(obj.hidden) ?? readChatPaneHiddenFlags();
  return { root, tabKindPane: parseTabKindPane(obj.tabKindPane, root), hidden };
}

/** 铺一份已解析的快照（树、标签固定、显隐）。 */
export function applyLayoutSnapshot(snapshot: ThemeLayoutSnapshot): void {
  applyWorkspaceLayoutSnapshot(snapshot.root, snapshot.tabKindPane, { hidden: snapshot.hidden });
}

/** 还原一份快照 JSON；解析失败返回 false。 */
export function applyLayoutSnapshotJson(value: JsonValue | null | undefined): boolean {
  const snapshot = parseLayoutSnapshot(value);
  if (!snapshot) return false;
  applyLayoutSnapshot(snapshot);
  return true;
}
