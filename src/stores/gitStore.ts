/**
 * Git 工作区改动状态：为文件树 diff 徽标提供"哪些文件相对仓库有改动"。
 *
 * 数据经 Tauri `git_status` 命令（宿主 `git_status` 域服务）获取，前端不直接
 * 执行 git（B1/SEC1）。联调组按成员根分区保存快照，禁止用外层仓库覆盖内层 diff。
 */
import { create } from "zustand";
import { invokeCmd, CommandError } from "../platform/invoke";
import { CMD } from "../platform/commands";
import { ERROR_CODE } from "../platform/errorCodes";
import { logger } from "../platform/log";
import type { GitChangeKind } from "../generated/commands";
import { type MemberGitSnapshot, snapshotFromStatus } from "./gitStatusSnapshot";
import { useWorkspaceStore } from "./workspaceStore";
import { localGitMembers, resolveMemberForPath } from "./compositeGitRouting";
import { GIT_REFRESH_MIN_INTERVAL_MS } from "./gitRefreshConstants";
import { refreshEach } from "./gitRefreshLimit";
import { gitSnapshotCache } from "../features/workspace-cache";
import {
  activeLocalRoots,
  isRemoteGitRoot,
  normalizeRoot,
  workspaceCacheKey,
  workspaceSignature,
} from "./gitWorkspaceContext";
import {
  WORKSPACE_KIND_COMPOSITE,
  WORKSPACE_KIND_SSH,
} from "../components/Layout/workspaceSidebar/constants";

function errMsg(e: unknown): string {
  return CommandError.is(e) ? e.message : String(e);
}

/**
 * 这个根已经不该再刷：目录被删或移走、或切换工作区后落到了允许范围之外。这两类失败重试也不会好，
 * 留着快照会让写盘刷新（`repoRootForPath`）反复打过来刷出一串错误日志。
 */
function isGoneRootError(e: unknown): boolean {
  return (
    CommandError.is(e) &&
    (e.code === ERROR_CODE.GIT_STATUS_PATH_NOT_ALLOWED ||
      e.code === ERROR_CODE.GIT_STATUS_INVALID_ROOT)
  );
}

/**
 * 视为"新建文件、无 HEAD 基线"的 git 改动类别：编辑器据此以空基线对照，
 * 让整文件显示为全绿新增。其余类别（modified/deleted/renamed）仍走 HEAD 基线。
 */
const NEW_FILE_CHANGE_KINDS: readonly GitChangeKind[] = ["added", "untracked"];

/** 判定某改动类别是否应以空基线（整文全绿）对照。 */
export function isNewFileChangeKind(kind: GitChangeKind | undefined): boolean {
  return kind !== undefined && NEW_FILE_CHANGE_KINDS.includes(kind);
}

export type { MemberGitSnapshot } from "./gitStatusSnapshot";

interface GitState {
  /** 绝对路径 → 变更类别（所有已加载成员的合并视图）。 */
  changedByPath: Record<string, GitChangeKind>;
  /** 按归一化成员根分区的快照。 */
  byMember: Record<string, MemberGitSnapshot>;
  /** 最近一次成功 refresh 的工作区根；供保存后无参刷新复用。 */
  lastRoot: string | null;
  /** 当前仓库是否存在：单仓直接取值；联调组只要任一成员是仓库即为 true。 */
  isRepo: boolean;
  branch: string | null;
  userName: string | null;
  hasRemote: boolean;
  unavailableReason: string | null;
  version: number;
  refresh: (root?: string) => Promise<void>;
  refreshForPath: (path: string) => Promise<void>;
  snapshotForPath: (path: string | null | undefined) => MemberGitSnapshot | null;
  repoRootForPath: (path: string) => string | null;
}

function mergeChangedByPath(
  byMember: Record<string, MemberGitSnapshot>,
): Record<string, GitChangeKind> {
  const merged: Record<string, GitChangeKind> = {};
  for (const snapshot of Object.values(byMember)) {
    Object.assign(merged, snapshot.changedByPath);
  }
  return merged;
}

function applySnapshot(
  byMember: Record<string, MemberGitSnapshot>,
  lastRoot: string | null,
): Pick<
  GitState,
  | "byMember"
  | "changedByPath"
  | "lastRoot"
  | "isRepo"
  | "branch"
  | "userName"
  | "hasRemote"
  | "unavailableReason"
> {
  const snapshots = Object.values(byMember);
  const focus = (lastRoot ? byMember[normalizeRoot(lastRoot)] : undefined) ?? snapshots[0] ?? null;
  return {
    byMember,
    changedByPath: mergeChangedByPath(byMember),
    lastRoot,
    isRepo: snapshots.some((snapshot) => snapshot.isRepo),
    branch: focus?.branch ?? null,
    userName: focus?.userName ?? null,
    hasRemote: focus?.hasRemote ?? false,
    unavailableReason: focus?.unavailableReason ?? null,
  };
}

function isStrictlyInside(path: string, root: string): boolean {
  return normalizeRoot(path).startsWith(`${normalizeRoot(root)}/`);
}

/** 项目根下的子仓库：它们的刷新不改焦点根，也不清理别的快照。 */
function isInsideKnownRoot(target: string, byMember: Record<string, MemberGitSnapshot>): boolean {
  return Object.values(byMember).some((snapshot) => isStrictlyInside(target, snapshot.memberRoot));
}

/** 去掉项目根下已不存在的子仓库快照（仓库被删除或移走）。 */
function withoutStaleNested(
  byMember: Record<string, MemberGitSnapshot>,
  root: string,
  nestedRoots: readonly string[],
): Record<string, MemberGitSnapshot> {
  const keep = new Set([...nestedRoots, ...activeLocalRoots()].map(normalizeRoot));
  const next: Record<string, MemberGitSnapshot> = {};
  for (const [key, snapshot] of Object.entries(byMember)) {
    if (isStrictlyInside(snapshot.memberRoot, root) && !keep.has(key)) continue;
    next[key] = snapshot;
  }
  return next;
}

/** 每个根最近一次发起的刷新序号：较早发起、较晚返回的响应直接丢弃。 */
const refreshSeq = new Map<string, number>();
/** 每个根在途的刷新（含完成后的补刷）：在途期间的新请求不再发命令，只等它。 */
const inFlight = new Map<string, Promise<void>>();
/** 在途期间又被请求过的根 → 最近一次请求的原始写法；在途结束后再刷一次。 */
const rerunRequested = new Map<string, string>();

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 跑一次加载；期间有新请求就在结束后补刷一次（距上次开始至少间隔最小间隔）。 */
async function drainRefresh(
  key: string,
  target: string,
  load: (target: string) => Promise<void>,
): Promise<void> {
  let startedAt = Date.now();
  await load(target);
  let next = rerunRequested.get(key);
  while (next !== undefined) {
    rerunRequested.delete(key);
    const wait = GIT_REFRESH_MIN_INTERVAL_MS - (Date.now() - startedAt);
    if (wait > 0) await delay(wait);
    startedAt = Date.now();
    await load(next);
    next = rerunRequested.get(key);
  }
}
/** byMember 所属的工作区（签名 + 缓存键）；null 表示还没归属过。 */
let snapshotsWorkspace: { signature: string; key: string } | null = null;

/**
 * 发现工作区变了：把离开的工作区快照存进 LRU，换上新工作区的缓存（没有就清空）。
 * 上一个工作区的状态不会留在界面上；缓存签名对不上（如项目转成联调组）只作废那一份。
 */
function ensureSnapshotsWorkspace(): void {
  const signature = workspaceSignature();
  if (snapshotsWorkspace?.signature === signature) return;
  const previous = snapshotsWorkspace;
  const key = workspaceCacheKey();
  snapshotsWorkspace = { signature, key };
  // 启动后第一次归属：没有「上一个工作区」可存，也不动已有状态。
  if (!previous) return;
  const current = useGitStore.getState();
  gitSnapshotCache.save(previous.key, {
    signature: previous.signature,
    byMember: current.byMember,
    lastRoot: current.lastRoot,
  });
  const cached = gitSnapshotCache.restore(key, signature);
  useGitStore.setState((s) => ({
    ...applySnapshot(cached?.byMember ?? {}, cached?.lastRoot ?? null),
    version: s.version + 1,
  }));
}

/** 登出 / 切换账号：忘掉快照归属，下一个账号不会把空状态当成「上一个工作区」存起来。 */
export function resetGitWorkspaceTracking(): void {
  snapshotsWorkspace = null;
}

export const useGitStore = create<GitState>()((_set, get) => ({
  changedByPath: {},
  byMember: {},
  lastRoot: null,
  isRepo: false,
  branch: null,
  userName: null,
  hasRemote: false,
  unavailableReason: null,
  version: 0,

  snapshotForPath: (path) => {
    if (!path) return null;
    const { byMember } = get();
    const members = Object.values(byMember).map((snapshot) => ({
      path: snapshot.memberRoot,
    }));
    const matched = resolveMemberForPath(path, members);
    if (!matched) return null;
    return byMember[normalizeRoot(matched.path)] ?? null;
  },

  repoRootForPath: (path) => {
    const snapshot = get().snapshotForPath(path);
    if (snapshot?.repoRoot) return snapshot.repoRoot;
    if (snapshot?.memberRoot) return snapshot.memberRoot;
    const workspace = useWorkspaceStore.getState();
    const active = workspace.state?.active_workspace ?? null;
    if (active?.kind === WORKSPACE_KIND_COMPOSITE) {
      const members = workspace.compositeMembers[active.uuid] ?? [];
      return resolveMemberForPath(path, localGitMembers(members))?.path ?? null;
    }
    return get().lastRoot ?? active?.path ?? workspace.state?.projects_home ?? null;
  },

  refreshForPath: async (path) => {
    const root = get().repoRootForPath(path);
    if (root) {
      await get().refresh(root);
      return;
    }
    await get().refresh();
  },

  refresh: async (root) => {
    // 切回某个工作区后的第一次刷新请求：先同步换上它的缓存，再去后台刷新。
    ensureSnapshotsWorkspace();
    if (!root) {
      const roots = activeLocalRoots();
      const lastRoot = get().lastRoot;
      const active = useWorkspaceStore.getState().state?.active_workspace;
      const targets =
        roots.length > 0
          ? roots
          : active?.kind === WORKSPACE_KIND_SSH
            ? []
            : lastRoot && !isRemoteGitRoot(lastRoot)
              ? [lastRoot]
              : [];
      if (targets.length === 0) return;
      if (targets.length > 1) {
        await refreshEach(targets, (memberRoot) => get().refresh(memberRoot));
        return;
      }
      return get().refresh(targets[0]);
    }
    if (isRemoteGitRoot(root)) {
      return;
    }
    const key = normalizeRoot(root);
    const running = inFlight.get(key);
    if (running) {
      rerunRequested.set(key, root);
      return running;
    }
    const run = drainRefresh(key, root, (target) => loadRoot(target, key)).finally(() => {
      inFlight.delete(key);
    });
    inFlight.set(key, run);
    return run;
  },
}));

// 工作区一变就同步换上对应缓存：赶在界面按新工作区渲染之前，不等面板 effect 发起刷新。
// 只暴露 getState 的替身（单测）没有 subscribe，这时只靠刷新入口里的同一检查。
if (typeof useWorkspaceStore.subscribe === "function") {
  useWorkspaceStore.subscribe((next, prev) => {
    if (next.state !== prev.state || next.compositeMembers !== prev.compositeMembers) {
      ensureSnapshotsWorkspace();
    }
  });
}

/** 对一个根真正发一次 `git_status` 并写入快照；只由 `drainRefresh` 调用，同一根不会并发。 */
async function loadRoot(target: string, key: string): Promise<void> {
  let nestedRoots: string[] = [];
  const seq = (refreshSeq.get(key) ?? 0) + 1;
  refreshSeq.set(key, seq);
  const workspace = workspaceSignature();
  try {
    const resp = await invokeCmd(CMD.GIT_STATUS, { root: target });
    // 更新的一次刷新已发出，或请求期间工作区已切走：丢弃这次响应，不改焦点根。
    if (refreshSeq.get(key) !== seq || workspaceSignature() !== workspace) return;
    ensureSnapshotsWorkspace();
    useGitStore.setState((s) => {
      const base = s.byMember;
      const snapshot = snapshotFromStatus(target, resp, (base[key]?.version ?? 0) + 1);
      const nested = isInsideKnownRoot(target, base);
      if (!nested) nestedRoots = resp.nested_repo_roots ?? [];
      const byMember = nested ? { ...base } : withoutStaleNested(base, target, nestedRoots);
      byMember[key] = snapshot;
      return {
        ...applySnapshot(byMember, nested ? s.lastRoot : target),
        version: s.version + 1,
      };
    });
  } catch (e) {
    if (!isGoneRootError(e)) {
      logger.error(`git_status 刷新失败 (${target}): ${errMsg(e)}`);
    } else if (refreshSeq.get(key) === seq && workspaceSignature() === workspace) {
      logger.warn(`git_status 跳过已失效的仓库根 (${target}): ${errMsg(e)}`);
      useGitStore.setState((s) => {
        if (!s.byMember[key]) return s;
        const { [key]: _gone, ...rest } = s.byMember;
        const lastRoot = s.lastRoot && normalizeRoot(s.lastRoot) === key ? null : s.lastRoot;
        return { ...applySnapshot(rest, lastRoot), version: s.version + 1 };
      });
    }
  }
  await refreshEach(nestedRoots, (nestedRoot) => useGitStore.getState().refresh(nestedRoot));
}
