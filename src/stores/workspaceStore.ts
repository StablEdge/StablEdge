import { create } from "zustand";
import { invokeCmd } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { applyUuidOrder } from "../features/workspace-order/sortDropModel";
import type {
  CompositeMemberInfo,
  CompositeMemberInput,
  ConvertMemberInput,
  NestedGitDetectionInfo,
  WorkspaceIntegrityReport,
  WorkspaceInfo,
  WorkspaceReconcileApplyResult,
  WorkspaceStateResponse,
} from "../generated/commands";
import {
  captureAccountScopeToken,
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  type AccountScopeToken,
} from "../platform/accountScope";
import {
  invalidateThreadWorkspaceSync,
  requestThreadWorkspaceSync,
  type ThreadSyncTarget,
} from "./workspaceThreadSync";
import { forgetWorkspaceCaches, retainWorkspaceCaches } from "../features/workspace-cache";
import {
  confirmReconcilePlan,
  previewReconcilePlan,
  previewRelocatePlan,
  type ConfirmReconcileOptions,
  type ScopedWorkspaceReconcilePlan,
} from "./workspaceReconcileActions";

export type { ScopedWorkspaceReconcilePlan } from "./workspaceReconcileActions";

/** 工作区列表刷新后，不在列表里的工作区（别的窗口删掉的）不再占着文件树 / git 缓存。 */
function pruneWorkspaceCaches(resp: WorkspaceStateResponse): void {
  // 列表缺失（异常响应）时宁可不剪，也不能把全部缓存当成「已删除」清掉。
  if (!Array.isArray(resp?.workspaces)) return;
  const uuids = resp.workspaces.map((workspace) => workspace.uuid);
  if (resp.active_workspace) uuids.push(resp.active_workspace.uuid);
  retainWorkspaceCaches(uuids);
}

function requireWorkspaceScopeToken(): AccountScopeToken {
  const token = captureAccountScopeToken();
  if (!token) throw new Error("ACCOUNT_SCOPE_TOKEN_UNAVAILABLE");
  return token;
}

async function pushActiveWorkspace(target: ThreadSyncTarget): Promise<void> {
  const scopeToken = requireWorkspaceScopeToken();
  if (target) await invokeCmd(CMD.WORKSPACE_SET_ACTIVE, { uuid: target, scopeToken });
  else await invokeCmd(CMD.WORKSPACE_SET_GLOBAL, { scopeToken });
}

interface WorkspaceStore {
  state: WorkspaceStateResponse | null;
  loading: boolean;
  error: string | null;
  /**
   * 文件树外部刷新信号：每次自增触发 `ProjectFilePanel` 重拉可见树。
   * 用于面板外部写入文件（如浏览器下载落盘）后让新文件即时可见，
   * 而不必等到窗口重新聚焦。
   */
  fileTreeNonce: number;
  /** 已确认文件变更的路径级失效信号；面板仅重拉相关已展开目录。 */
  fileTreeInvalidation: { paths: string[]; nonce: number } | null;
  /** 触发一次项目文件树刷新。 */
  bumpFileTree: () => void;
  invalidateFileTreePaths: (paths: string[]) => void;
  load: () => Promise<void>;
  integrityReport: WorkspaceIntegrityReport | null;
  integrityError: string | null;
  loadIntegrityReport: () => Promise<void>;
  previewReconcile: (path: string, name: string) => Promise<ScopedWorkspaceReconcilePlan>;
  /** 重定位：把找不到目录的项目 `uuid` 对齐到 `path`，确认同样走 `confirmReconcile`。 */
  previewRelocate: (uuid: string, path: string) => Promise<ScopedWorkspaceReconcilePlan>;
  confirmReconcile: (
    scopedPlan: ScopedWorkspaceReconcilePlan,
    confirmed: boolean,
    options?: ConfirmReconcileOptions,
  ) => Promise<WorkspaceReconcileApplyResult>;
  setGlobal: () => Promise<void>;
  setHome: (path: string) => Promise<void>;
  setActive: (uuid: string) => Promise<void>;
  openWorkspace: (path: string, name: string) => Promise<void>;
  /** 仅登记项目目录，不切换活动工作区（侧栏「新建项目」）；返回新项目供调用方续用。 */
  registerProject: (path: string, name: string) => Promise<WorkspaceInfo>;
  /** 登记 SSH 远程项目（远端 `.sd` 标记经 SFTP 写入）并刷新状态。 */
  registerRemoteProject: (
    profileId: string,
    remotePath: string,
    name: string,
  ) => Promise<WorkspaceInfo>;
  /** 联调组成员缓存（key = 联调组 uuid）。 */
  compositeMembers: Record<string, CompositeMemberInfo[]>;
  /** 创建多项目联调组并刷新状态；返回新联调组供调用方选中。 */
  createCompositeProject: (name: string, members: CompositeMemberInput[]) => Promise<WorkspaceInfo>;
  /** 拉取联调组成员并缓存（侧栏展开 / 文件树多根用）。 */
  loadCompositeMembers: (uuid: string) => Promise<void>;
  /**
   * 整体替换联调组成员（增删改与重排同一条路径），成功后重新拉取该组成员。
   *
   * 传入清单即最终顺序；宿主会一并重排 position、同步组路径与运行时 scope。
   */
  updateCompositeMembers: (uuid: string, members: CompositeMemberInput[]) => Promise<void>;
  /** 检测 local 工作区根与直接子目录中的独立 Git 仓库。 */
  detectNestedGit: (uuid: string) => Promise<NestedGitDetectionInfo>;
  /** 把 local 工作区原地转换为联调组（uuid 不变）。 */
  convertToComposite: (uuid: string, members: ConvertMemberInput[]) => Promise<void>;
  /** 重命名项目。 */
  renameProject: (uuid: string, name: string) => Promise<void>;
  /** 置顶 / 取消置顶项目。 */
  setProjectPinned: (uuid: string, pinned: boolean) => Promise<void>;
  /**
   * 侧栏拖动排序：传入全部可见项目的新完整顺序（置顶段在前）。本地先乐观重排，
   * 写入失败则回滚并重拉权威顺序，再把错误抛给调用方。
   */
  setOrder: (uuids: string[]) => Promise<void>;
  /** 删除项目目录、workspace 记录及其绑定对话。 */
  deleteProject: (uuid: string) => Promise<void>;
  /** 按对话绑定同步 fs_guard + sidecar scope（切换/新建对话时调用）。 */
  syncForThread: (workspaceUuid: string | null | undefined) => Promise<void>;
}

export const useWorkspaceStore = create<WorkspaceStore>((set, get) => ({
  state: null,
  loading: false,
  error: null,
  integrityReport: null,
  integrityError: null,
  fileTreeNonce: 0,
  fileTreeInvalidation: null,
  bumpFileTree: () => set((s) => ({ fileTreeNonce: s.fileTreeNonce + 1 })),
  invalidateFileTreePaths: (paths) =>
    set((s) => ({
      fileTreeInvalidation: {
        paths: [...new Set(paths.map((path) => path.trim()).filter(Boolean))],
        nonce: (s.fileTreeInvalidation?.nonce ?? 0) + 1,
      },
    })),
  load: async () => {
    const generation = currentAccountScopeGeneration();
    set({ loading: true, error: null });
    try {
      const resp = await invokeCmd(CMD.WORKSPACE_GET_STATE);
      if (!isCurrentAccountScopeGeneration(generation)) return;
      pruneWorkspaceCaches(resp);
      set({ state: resp });
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set({ error: error instanceof Error ? error.message : String(error) });
    } finally {
      if (isCurrentAccountScopeGeneration(generation)) set({ loading: false });
    }
  },
  loadIntegrityReport: async () => {
    const generation = currentAccountScopeGeneration();
    try {
      const report = await invokeCmd(CMD.WORKSPACE_INTEGRITY_REPORT);
      if (isCurrentAccountScopeGeneration(generation)) {
        set({ integrityReport: report, integrityError: null });
      }
    } catch (error) {
      if (isCurrentAccountScopeGeneration(generation)) {
        set({ integrityError: error instanceof Error ? error.message : String(error) });
      }
    }
  },
  previewReconcile: previewReconcilePlan,
  previewRelocate: previewRelocatePlan,
  confirmReconcile: (scopedPlan, confirmed, options) =>
    confirmReconcilePlan(get(), scopedPlan, confirmed, options),
  setGlobal: async () => {
    invalidateThreadWorkspaceSync();
    await pushActiveWorkspace(null);
    await get().load();
  },
  setHome: async (path: string) => {
    invalidateThreadWorkspaceSync();
    await invokeCmd(CMD.WORKSPACE_SET_HOME, { path, scopeToken: requireWorkspaceScopeToken() });
    await get().load();
    get().bumpFileTree();
  },
  setActive: async (uuid: string) => {
    invalidateThreadWorkspaceSync();
    await pushActiveWorkspace(uuid);
    await get().load();
  },
  openWorkspace: async (path: string, name: string) => {
    invalidateThreadWorkspaceSync();
    await invokeCmd(CMD.WORKSPACE_OPEN, {
      path,
      name,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
  },
  registerProject: async (path: string, name: string) => {
    const created = await invokeCmd(CMD.WORKSPACE_REGISTER_EXISTING, {
      path,
      name,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
    return created;
  },
  registerRemoteProject: async (profileId: string, remotePath: string, name: string) => {
    const created = await invokeCmd(CMD.WORKSPACE_REGISTER_REMOTE, {
      profileId,
      remotePath,
      name,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
    return created;
  },
  compositeMembers: {},
  createCompositeProject: async (name: string, members: CompositeMemberInput[]) => {
    const created = await invokeCmd(CMD.WORKSPACE_CREATE_COMPOSITE, {
      name,
      members,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
    return created;
  },
  loadCompositeMembers: async (uuid: string) => {
    const generation = currentAccountScopeGeneration();
    const members = await invokeCmd(CMD.WORKSPACE_COMPOSITE_LIST_MEMBERS, { uuid });
    if (!isCurrentAccountScopeGeneration(generation)) return;
    set((s) => ({ compositeMembers: { ...s.compositeMembers, [uuid]: members } }));
  },
  updateCompositeMembers: async (uuid: string, members: CompositeMemberInput[]) => {
    invalidateThreadWorkspaceSync();
    await invokeCmd(CMD.WORKSPACE_COMPOSITE_REPLACE_MEMBERS, {
      uuid,
      members,
      scopeToken: requireWorkspaceScopeToken(),
    });
    // 成员缓存原本按「一次加载后不再变」的假设长驻，改完必须现拉一遍：侧栏成员清单、
    // 文件树的多根分区、新建终端的成员选单都读它。
    await get().loadCompositeMembers(uuid);
    // 组路径可能跟着排序第一项变了，workspace 列表也要跟上。
    await get().load();
    get().bumpFileTree();
  },
  detectNestedGit: async (uuid) => invokeCmd(CMD.WORKSPACE_DETECT_NESTED_GIT, { uuid }),
  convertToComposite: async (uuid, members) => {
    invalidateThreadWorkspaceSync();
    await invokeCmd(CMD.WORKSPACE_CONVERT_TO_COMPOSITE, {
      uuid,
      members,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().loadCompositeMembers(uuid);
    await get().load();
    get().bumpFileTree();
  },
  renameProject: async (uuid: string, name: string) => {
    await invokeCmd(CMD.WORKSPACE_RENAME, {
      uuid,
      name,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
  },
  setProjectPinned: async (uuid: string, pinned: boolean) => {
    await invokeCmd(CMD.WORKSPACE_SET_PINNED, {
      uuid,
      pinned,
      scopeToken: requireWorkspaceScopeToken(),
    });
    await get().load();
  },
  setOrder: async (uuids: string[]) => {
    const scopeToken = requireWorkspaceScopeToken();
    const previous = get().state;
    if (previous) {
      set({ state: { ...previous, workspaces: applyUuidOrder(previous.workspaces, uuids) } });
    }
    try {
      await invokeCmd(CMD.WORKSPACE_SET_ORDER, { uuids, scopeToken });
    } catch (error) {
      if (previous) set({ state: previous });
      await get().load();
      throw error;
    }
  },
  deleteProject: async (uuid: string) => {
    invalidateThreadWorkspaceSync();
    await invokeCmd(CMD.WORKSPACE_DELETE, {
      uuid,
      scopeToken: requireWorkspaceScopeToken(),
    });
    forgetWorkspaceCaches(uuid);
    await get().load();
  },
  syncForThread: async (workspaceUuid: string | null | undefined) => {
    // 同一项目内切对话不重推；连续切换去抖后只推最后一个，失败或换账号后会重推。
    await requestThreadWorkspaceSync(workspaceUuid || null, async (target) => {
      await pushActiveWorkspace(target);
      await get().load();
    });
  },
}));
