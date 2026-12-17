import { create } from "zustand";
import type { PluginWorkspacePlacement } from "../../generated/commands";
import {
  closePluginWorkspace,
  listPluginRecords,
  openPluginWorkspace,
} from "../../platform/pluginWorkspace";
import { useWorkspaceLayoutStore, type PluginLeafAnchor } from "../../stores/workspaceLayoutStore";
import { slidePaneClosed } from "../../stores/paneCloseSlideStore";
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_PANE_KIND,
  editorLeafId,
  pluginLeafId,
  pluginLeafRefOf,
  type WorkspaceLeafId,
} from "../../stores/workspaceLayoutTree";
import {
  mapAvailablePluginWorkspaces,
  type AvailablePluginWorkspace,
} from "./pluginWorkspaceCatalog";
import { logger } from "../../platform/log";
import { mapActivatablePlugins, usePluginActivationStore } from "./pluginActivationStore";
import { isLaunchWindowWorkspace } from "./pluginLaunchWindow";
import {
  errorMessage,
  failedRecovery,
  newEntry,
  omitEntry,
  omitLeaf as omitRecovery,
  patchEntry,
  type PluginWorkspaceEntry,
  type PluginWorkspaceRecovery,
  type PluginWorkspaceRecoveryReason,
} from "./pluginWorkspaceEntries";
import { isPluginFilesMissing, openFailureReason } from "./pluginFilesMissing";

export { mapAvailablePluginWorkspaces };
export type { AvailablePluginWorkspace, PluginWorkspaceEntry, PluginWorkspaceRecovery };
export type { PluginWorkspaceRecoveryReason };

/**
 * launch=window 的 workspace 没有面板（用户拍板 Q93）。入口层已经改为开窗，这里是最后一道
 * 窄守卫：只拦这类 workspace 并记日志，其它 workspace（含插件编辑器、open-with）行为不变。
 */
function refuseLaunchWindowPanel(definition: AvailablePluginWorkspace, path: string): boolean {
  if (!isLaunchWindowWorkspace(definition)) return false;
  logger.warn("[plugin-workspace] launch=window workspace has no panel; not rendered", {
    pluginId: definition.pluginId,
    workspaceId: definition.workspace.id,
    path,
  });
  return true;
}

/**
 * manifest 的 placement → 插件那一块**头一回**挂在布局树的哪儿。
 *
 * placement 原本是「接管哪一栏」的开关。插件成为布局树的一块之后它降级成开局锚点：
 * 插件在锚点旁边新开一块，谁也不顶掉，之后用户想摆哪儿摆哪儿——位置会被记住，所以
 * 这个锚点只在第一次打开时起作用。manifest 与 Agent 调用因此一行都不用改。
 */
function pluginLeafAnchor(placement: PluginWorkspacePlacement): PluginLeafAnchor {
  const { editorPaneIds } = useWorkspaceLayoutStore.getState();
  if (placement === "replace_files") return { anchorLeafId: WORKSPACE_PANE_KIND.FILE };
  if (placement === "replace_editor") {
    const primary = editorPaneIds[0];
    if (primary) return { anchorLeafId: editorLeafId(primary) };
  }
  return { anchorLeafId: WORKSPACE_PANE_KIND.CONVERSATION };
}

export interface PluginWorkspaceState {
  available: AvailablePluginWorkspace[];
  /** 按 leafId 索引的已打开插件；一个插件工作区最多一块，故 leafId 即身份。 */
  sessions: Record<WorkspaceLeafId, PluginWorkspaceEntry>;
  /** 布局叶子仍在、但 Host 会话已失效或暂时无法重建的可见恢复状态。 */
  recoveries: Partial<Record<WorkspaceLeafId, PluginWorkspaceRecovery>>;
  /** 最近交互过的插件块——Agent 多绑定时它是 primary（缺省操作目标）。 */
  focusedLeafId: WorkspaceLeafId | null;
  /**
   * 用户在输入框绑定芯片上手动解绑的插件块；解绑后发送消息不再携带该绑定，
   * 但工作区本身照常打开。随对应会话关闭一并清理。
   */
  bindingDisabled: Record<WorkspaceLeafId, boolean>;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /**
   * 打开（或聚焦到已打开的）插件工作区，返回它的 leafId。`threadKey` 是发起打开的对话：
   * 插件只签给它；在另一个对话里再打开同一插件，锚点就转到那个对话。
   */
  open: (
    definition: AvailablePluginWorkspace,
    placement?: PluginWorkspacePlacement,
    threadKey?: string,
  ) => Promise<WorkspaceLeafId | null>;
  close: (leafId: WorkspaceLeafId) => Promise<void>;
  closeAll: () => Promise<void>;
  retry: (leafId: WorkspaceLeafId) => Promise<boolean>;
  markUnavailable: (
    leafId: WorkspaceLeafId,
    reason: PluginWorkspaceRecoveryReason,
    error: unknown,
  ) => void;
  focus: (leafId: WorkspaceLeafId) => void;
  /** 切换某个插件块是否随消息绑定给 Agent（芯片点击）。 */
  toggleAgentBinding: (leafId: WorkspaceLeafId) => void;
  /** 插件自己请求换个位置：把它那块挪到新锚点旁边。 */
  requestPlacement: (leafId: WorkspaceLeafId, placement: PluginWorkspacePlacement) => void;
  setTitle: (leafId: WorkspaceLeafId, title: string | null) => void;
  setDirty: (leafId: WorkspaceLeafId, dirty: boolean) => void;
  setSnapshotVersion: (leafId: WorkspaceLeafId, version: number) => void;
  /** 按布局树里记着的位置，把上次开着的插件重新连上会话。 */
  restoreFromLayout: () => Promise<void>;
}

const NO_SESSIONS: Record<WorkspaceLeafId, PluginWorkspaceEntry> = {};

export const usePluginWorkspaceStore = create<PluginWorkspaceState>((set, get) => ({
  available: [],
  sessions: NO_SESSIONS,
  recoveries: {},
  focusedLeafId: null,
  bindingDisabled: {},
  loading: false,
  error: null,

  refresh: async () => {
    set({ loading: true, error: null });
    try {
      const records = await listPluginRecords();
      set({ available: mapAvailablePluginWorkspaces(records), loading: false });
      usePluginActivationStore.getState().setCatalog(mapActivatablePlugins(records));
      await usePluginActivationStore
        .getState()
        .loadResident()
        .catch((error: unknown) =>
          logger.warn("resident plugins could not be loaded", { error: String(error) }),
        );
      _catalogReady = true;
      await get().restoreFromLayout();
    } catch (error) {
      set({ loading: false, error: errorMessage(error) });
    }
  },

  open: async (definition, placement = definition.workspace.default_placement, threadKey) => {
    if (refuseLaunchWindowPanel(definition, "store.open")) return null;
    const leafId = pluginLeafId(definition.pluginId, definition.workspace.id);
    if (threadKey) usePluginActivationStore.getState().anchorSurface(leafId, threadKey);
    // 同一个插件工作区只占一块：再点一次「打开」是回到它那儿，而不是并排开出第二个
    // 一模一样的它。
    if (get().sessions[leafId]) {
      set({ focusedLeafId: leafId });
      return leafId;
    }
    if (get().recoveries[leafId]) {
      set({ focusedLeafId: leafId });
      await get().retry(leafId);
      return leafId;
    }
    set({ loading: true, error: null });
    try {
      const session = await openPluginWorkspace({
        plugin_id: definition.pluginId,
        workspace_id: definition.workspace.id,
        placement,
      });
      // 先登记会话再改布局。attachPluginLeaf 会同步触发布局 store 的订阅；若顺序反过来，
      // restoreFromLayout 会把刚出现但尚未登记 session 的 leaf 当成待恢复项，再开第二个
      // instance。后开的 instance 覆盖前者后，iframe 与 context snapshot 会发生竞态。
      set((s) => ({
        sessions: { ...s.sessions, [leafId]: newEntry(session, definition) },
        recoveries: omitRecovery(s.recoveries, leafId),
        focusedLeafId: leafId,
        loading: false,
      }));
      useWorkspaceLayoutStore.getState().attachPluginLeaf(leafId, pluginLeafAnchor(placement));
      return leafId;
    } catch (error) {
      if (!isPluginFilesMissing(error)) {
        set({ loading: false, error: errorMessage(error) });
        return null;
      }
      // 包文件缺失：照样占一块，讲清楚原因并给出重新安装 / 卸载，而不是什么都不出。
      // 同样先登记再改布局：有 recovery 的 leaf 不会被 restoreFromLayout 再开一次。
      const recovery = failedRecovery(definition, "files_missing", error);
      set((s) => ({
        recoveries: { ...s.recoveries, [leafId]: recovery },
        focusedLeafId: leafId,
        loading: false,
      }));
      useWorkspaceLayoutStore.getState().attachPluginLeaf(leafId, pluginLeafAnchor(placement));
      return leafId;
    }
  },

  // 先滑出再摘叶子、收会话；不在屏幕上时 slidePaneClosed 会同步直接执行。
  close: (leafId) =>
    new Promise<void>((resolve, reject) => {
      const accepted = slidePaneClosed(leafId, () => {
        closeNow(leafId).then(resolve, reject);
      });
      if (!accepted) resolve();
    }),

  closeAll: async () => {
    const entries = Object.values(get().sessions);
    usePluginActivationStore.getState().releaseSurfaces();
    useWorkspaceLayoutStore.getState().detachAllPluginLeaves();
    set({
      sessions: NO_SESSIONS,
      recoveries: {},
      focusedLeafId: null,
      bindingDisabled: {},
      error: null,
    });
    await Promise.all(
      entries.map((entry) => closePluginWorkspace(entry.session.instance_id).catch(() => null)),
    );
  },

  retry: async (leafId) => {
    const recovery = get().recoveries[leafId];
    if (!recovery || recovery.state === "retrying") return false;
    set((s) => ({
      recoveries: {
        ...s.recoveries,
        [leafId]: { ...recovery, state: "retrying", attempts: recovery.attempts + 1 },
      },
    }));
    try {
      const session = await openPluginWorkspace({
        plugin_id: recovery.definition.pluginId,
        workspace_id: recovery.definition.workspace.id,
        placement: recovery.definition.workspace.default_placement,
      });
      // 用户可能在等待期间关闭了叶子；绝不能让迟到的 open 结果把它复活。
      if (!get().recoveries[leafId]) {
        await closePluginWorkspace(session.instance_id).catch(() => null);
        return false;
      }
      set((s) => ({
        sessions: { ...s.sessions, [leafId]: newEntry(session, recovery.definition) },
        recoveries: omitRecovery(s.recoveries, leafId),
        focusedLeafId: leafId,
        error: null,
      }));
      return true;
    } catch (error) {
      set((s) => {
        const current = s.recoveries[leafId];
        if (!current) return {};
        return {
          recoveries: {
            ...s.recoveries,
            [leafId]: {
              ...current,
              state: "failed",
              reason: isPluginFilesMissing(error) ? "files_missing" : current.reason,
              message: errorMessage(error),
              failedAt: Date.now(),
            },
          },
        };
      });
      return false;
    }
  },

  markUnavailable: (leafId, reason, error) => {
    const entry = get().sessions[leafId];
    if (!entry) return;
    set((s) => {
      const sessions = omitEntry(s.sessions, leafId);
      const bindingDisabled = { ...s.bindingDisabled };
      delete bindingDisabled[leafId];
      return {
        sessions,
        bindingDisabled,
        recoveries: { ...s.recoveries, [leafId]: failedRecovery(entry.definition, reason, error) },
      };
    });
    void closePluginWorkspace(entry.session.instance_id).catch(() => null);
  },

  focus: (leafId) => {
    if (get().sessions[leafId]) set({ focusedLeafId: leafId });
  },

  toggleAgentBinding: (leafId) => {
    if (!get().sessions[leafId]) return;
    set((s) => ({
      bindingDisabled: { ...s.bindingDisabled, [leafId]: !s.bindingDisabled[leafId] },
    }));
  },

  requestPlacement: (leafId, placement) => {
    const entry = get().sessions[leafId];
    if (!entry?.definition.workspace.allowed_placements.includes(placement)) return;
    const { anchorLeafId, newFirst } = pluginLeafAnchor(placement);
    useWorkspaceLayoutStore
      .getState()
      .moveLeaf(
        leafId,
        anchorLeafId,
        newFirst ? WORKSPACE_DROP_EDGE.LEFT : WORKSPACE_DROP_EDGE.RIGHT,
      );
  },

  setTitle: (leafId, titleOverride) => {
    set((s) => ({ sessions: patchEntry(s.sessions, leafId, { titleOverride }) }));
  },
  setDirty: (leafId, dirty) => {
    set((s) => ({ sessions: patchEntry(s.sessions, leafId, { dirty }) }));
  },
  setSnapshotVersion: (leafId, snapshotVersion) => {
    set((s) => ({ sessions: patchEntry(s.sessions, leafId, { snapshotVersion }) }));
  },

  restoreFromLayout: async () => {
    // 可用列表还没拉过时别动手——否则偏好里记着的位置会被当成「插件不存在」全剪掉。
    if (!_catalogReady || _restoring) return;
    const layout = useWorkspaceLayoutStore.getState();
    const pending = layout.pluginLeafIds.filter(
      (leafId) => !get().sessions[leafId] && !get().recoveries[leafId],
    );
    if (pending.length === 0) return;
    _restoring = true;
    try {
      for (const leafId of pending) {
        const ref = pluginLeafRefOf(leafId);
        const definition = ref
          ? get().available.find(
              (item) => item.pluginId === ref.pluginId && item.workspace.id === ref.workspaceId,
            )
          : undefined;
        // 插件被卸载 / 被禁用 / manifest 里删了这个工作区：位置留着也打不开，剪掉。
        // launch=window 的 workspace 没有面板：旧版本记下的位置同样剪掉，不恢复。
        if (!definition || refuseLaunchWindowPanel(definition, "restoreFromLayout")) {
          usePluginActivationStore.getState().releaseSurfaces([leafId]);
          useWorkspaceLayoutStore.getState().detachPluginLeaf(leafId);
          continue;
        }
        await reopenAt(leafId, definition, set);
      }
    } finally {
      _restoring = false;
    }
  },
}));

async function closeNow(leafId: WorkspaceLeafId): Promise<void> {
  const entry = usePluginWorkspaceStore.getState().sessions[leafId];
  usePluginActivationStore.getState().releaseSurfaces([leafId]);
  useWorkspaceLayoutStore.getState().detachPluginLeaf(leafId);
  usePluginWorkspaceStore.setState((s) => {
    const sessions = omitEntry(s.sessions, leafId);
    const bindingDisabled = { ...s.bindingDisabled };
    delete bindingDisabled[leafId];
    return {
      sessions,
      recoveries: omitRecovery(s.recoveries, leafId),
      bindingDisabled,
      focusedLeafId:
        s.focusedLeafId === leafId ? (Object.keys(sessions)[0] ?? null) : s.focusedLeafId,
      error: null,
    };
  });
  if (entry) await closePluginWorkspace(entry.session.instance_id).catch(() => null);
}

let _restoring = false;
/** 至少成功拉过一次可用列表之后，才允许按「目录里没有」剪掉布局树上的孤儿插件。 */
let _catalogReady = false;

/**
 * 就地恢复一块插件：位置已经在树上了，只需补一个会话。
 *
 * 暂时开不起来时保留布局；网络抖动或宿主尚未就绪不等于插件已卸载，
 * 后续 refresh / restore 可以在原位置重试。
 */
async function reopenAt(
  leafId: WorkspaceLeafId,
  definition: AvailablePluginWorkspace,
  set: (fn: (s: PluginWorkspaceState) => Partial<PluginWorkspaceState>) => void,
): Promise<void> {
  try {
    const session = await openPluginWorkspace({
      plugin_id: definition.pluginId,
      workspace_id: definition.workspace.id,
      placement: definition.workspace.default_placement,
    });
    set((s) => ({
      sessions: { ...s.sessions, [leafId]: newEntry(session, definition) },
      focusedLeafId: s.focusedLeafId ?? leafId,
    }));
  } catch (error) {
    const recovery = failedRecovery(definition, openFailureReason(error), error);
    set((s) => ({
      recoveries: { ...s.recoveries, [leafId]: recovery },
      error: errorMessage(error),
    }));
  }
}

/**
 * 布局树装载好之后才知道上次开着哪些插件，所以恢复要等它。
 *
 * 订阅而不是在 hydrate 里直接调用：那样 `workspaceLayoutStore` 就得反过来认识插件，
 * 两个 store 互相 import。
 */
useWorkspaceLayoutStore.subscribe((state) => {
  if (state.pluginLeafIds.length > 0) void usePluginWorkspaceStore.getState().restoreFromLayout();
});
