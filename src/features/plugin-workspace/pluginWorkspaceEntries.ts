import type { PluginWorkspaceSession } from "../../generated/commands";
import type { WorkspaceLeafId } from "../../stores/workspaceLayoutTree";
import type { AvailablePluginWorkspace } from "./pluginWorkspaceCatalog";

/** 一个已打开的插件工作区：会话本身，加上它在宿主这边的那点 UI 状态。 */
export interface PluginWorkspaceEntry {
  session: PluginWorkspaceSession;
  definition: AvailablePluginWorkspace;
  /** 插件通过 `ui.setTitle` 改过的标题；没改过时用 manifest 里的。 */
  titleOverride: string | null;
  dirty: boolean;
  snapshotVersion: number | null;
}

export type PluginWorkspaceSessions = Record<WorkspaceLeafId, PluginWorkspaceEntry>;

/** 改写单个 entry 的辅助：leaf 不在场时原样返回，避免复活已关掉的插件。 */
export function patchEntry(
  sessions: PluginWorkspaceSessions,
  leafId: WorkspaceLeafId,
  patch: Partial<PluginWorkspaceEntry>,
): PluginWorkspaceSessions {
  const entry = sessions[leafId];
  if (!entry) return sessions;
  return { ...sessions, [leafId]: { ...entry, ...patch } };
}

export function omitEntry(
  sessions: PluginWorkspaceSessions,
  leafId: WorkspaceLeafId,
): PluginWorkspaceSessions {
  if (!sessions[leafId]) return sessions;
  const next = { ...sessions };
  delete next[leafId];
  return next;
}

/** 按 leafId 删掉一项（恢复状态等同构映射共用）；不在场时原样返回。 */
export function omitLeaf<T>(
  map: Partial<Record<WorkspaceLeafId, T>>,
  leafId: WorkspaceLeafId,
): Partial<Record<WorkspaceLeafId, T>> {
  if (!map[leafId]) return map;
  const next = { ...map };
  delete next[leafId];
  return next;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** `files_missing`：宿主核对包文件没过，重试不会好，面板改给「重新安装 / 卸载」。 */
export type PluginWorkspaceRecoveryReason =
  | "session_expired"
  | "open_failed"
  | "render_failed"
  | "files_missing";

export interface PluginWorkspaceRecovery {
  definition: AvailablePluginWorkspace;
  state: "failed" | "retrying";
  reason: PluginWorkspaceRecoveryReason;
  message: string;
  attempts: number;
  failedAt: number;
}

export function failedRecovery(
  definition: AvailablePluginWorkspace,
  reason: PluginWorkspaceRecoveryReason,
  error: unknown,
): PluginWorkspaceRecovery {
  const message = errorMessage(error);
  return { definition, state: "failed", reason, message, attempts: 0, failedAt: Date.now() };
}

export function newEntry(
  session: PluginWorkspaceSession,
  definition: AvailablePluginWorkspace,
): PluginWorkspaceEntry {
  return { session, definition, titleOverride: null, dirty: false, snapshotVersion: null };
}
