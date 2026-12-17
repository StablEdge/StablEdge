/**
 * 主题操作里和面板布局有关的部分（方案 2.8）：
 * - 应用：先在本地铺主题摆放，拍快照算 `layoutRevision`，再交给宿主；宿主失败就还原。
 * - 退回 / 恢复官方 / 删除当前主题：调宿主之前先决定布局怎么处理——应用时没铺布局就不动；
 *   15 秒自动退回直接恢复；手动退回时布局和应用时一样也直接恢复，用户改过才问。
 * - 导出时可带上当前布局：插件叶子换成插件位（最多一个）。
 */
import type { JsonValue, ThemeActiveState } from "../../../generated/commands";
import { logger } from "../../../platform/log";
import { themeApi } from "../api/themeApi";
import {
  applyLayoutSnapshot,
  captureLayoutSnapshot,
  layoutRevisionOf,
  parseLayoutSnapshot,
  snapshotToJson,
  type ThemeLayoutSnapshot,
} from "../runtime/themeLayout";
import {
  THEME_PLUGIN_SLOT_KIND,
  buildThemeWorkspaceSnapshot,
  openPluginLeafIds,
  withOpenPlugins,
} from "../runtime/themeWorkspace";
import {
  requestLayoutChoice,
  type ThemeLayoutChoice,
  type ThemeLayoutPromptKind,
} from "../store/themeLayoutPromptStore";
import { useUserThemeStore } from "../store/userThemeStore";
import type { WorkspaceNode } from "../../../stores/workspaceLayoutTree";
import { pluginLeafRefOf } from "../../../stores/workspaceLeafIds";

/** 交给 `ui_theme_apply` 的布局参数。 */
export interface ThemeApplyLayout {
  applied: boolean;
  backup: JsonValue | null;
  revision: number | null;
  /** 宿主拒绝时把本地布局还原回去。 */
  rollback: () => void;
}

const NO_LAYOUT: ThemeApplyLayout = {
  applied: false,
  backup: null,
  revision: null,
  rollback: () => {},
};

/** 在本地铺主题摆放；主题没带摆放或摆放不合法时什么都不动。 */
export async function applyThemeWorkspace(themeId: string): Promise<ThemeApplyLayout> {
  const payload = await themeApi.load(themeId);
  const workspace = payload?.manifest.layout?.workspace;
  if (!workspace) return NO_LAYOUT;
  const before = captureLayoutSnapshot();
  const next = buildThemeWorkspaceSnapshot(workspace, before);
  if (!next) {
    logger.warn("theme workspace layout could not be applied", { themeId });
    return NO_LAYOUT;
  }
  applyLayoutSnapshot(next);
  return {
    applied: true,
    backup: snapshotToJson(before),
    revision: layoutRevisionOf(captureLayoutSnapshot()),
    rollback: () => applyLayoutSnapshot(before),
  };
}

interface LayoutApplyRecord {
  layoutApplied: boolean;
  layoutRevisionAtApply: number | null;
  revision: number;
}

/** 当前主题的布局应用记录：payload（load 回来的）和 active（操作返回的）里取较新的那份。 */
function currentLayoutRecord(): LayoutApplyRecord | null {
  const { payload, active } = useUserThemeStore.getState();
  const candidates: LayoutApplyRecord[] = [];
  if (payload) candidates.push(payload);
  if (active) candidates.push(active);
  return candidates.sort((a, b) => b.revision - a.revision)[0] ?? null;
}

/**
 * 退回前决定布局怎么处理；返回 null 表示用户取消，整个操作中止。
 * `auto` 是 15 秒试用到期的自动退回：不问，直接恢复。
 */
export async function decideLayoutRestore(
  kind: ThemeLayoutPromptKind,
  auto = false,
): Promise<ThemeLayoutChoice | null> {
  const record = currentLayoutRecord();
  if (!record?.layoutApplied) return "keep";
  if (auto) return "restore";
  const expected = record.layoutRevisionAtApply;
  if (expected === null || layoutRevisionOf(captureLayoutSnapshot()) === expected) {
    return "restore";
  }
  return requestLayoutChoice(kind);
}

/** 宿主带回的应用前备份：选了「恢复」才还原；还原时保住当前开着的插件。 */
export function restoreLayoutBackup(
  state: ThemeActiveState | null,
  choice: ThemeLayoutChoice,
): void {
  if (choice !== "restore" || !state?.layoutBackup) return;
  const backup = parseLayoutSnapshot(state.layoutBackup);
  if (!backup) {
    logger.warn("theme layout backup could not be restored");
    return;
  }
  const open = openPluginLeafIds(captureLayoutSnapshot().root);
  applyLayoutSnapshot({ ...backup, root: withOpenPlugins(backup.root, open) });
}

/** 主题摆放允许的分割比例（`src-tauri/src/theme/constants.rs` 的 WORKSPACE_RATIO_*）。 */
const EXPORT_RATIO_MIN = 0.1;
const EXPORT_RATIO_MAX = 0.9;

/** 导出用：插件叶子换成插件位（只留第一个），比例夹进主题允许的 0.1～0.9。 */
function toExportNode(node: WorkspaceNode, slot: { used: boolean }): unknown | null {
  if (node.type === "leaf") {
    if (!pluginLeafRefOf(node.leafId)) return { type: "leaf", leafId: node.leafId };
    if (slot.used) return null;
    slot.used = true;
    return { type: "leaf", kind: THEME_PLUGIN_SLOT_KIND };
  }
  const first = toExportNode(node.children[0], slot);
  const second = toExportNode(node.children[1], slot);
  if (!first || !second) return first ?? second;
  const ratio = Math.min(EXPORT_RATIO_MAX, Math.max(EXPORT_RATIO_MIN, node.ratio));
  return { type: "split", direction: node.direction, ratio, children: [first, second] };
}

/** 当前布局 → 导出包里的 `layout.workspace`。 */
export function exportWorkspaceJson(
  snapshot: ThemeLayoutSnapshot = captureLayoutSnapshot(),
): JsonValue {
  return {
    root: toExportNode(snapshot.root, { used: false }),
    tabKindPane: { ...snapshot.tabKindPane },
    hidden: { ...snapshot.hidden },
  } as JsonValue;
}
