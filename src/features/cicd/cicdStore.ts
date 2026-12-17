/**
 * CI/CD 前端状态（方案 §4）：项目对齐结果、当前提交的运行、本地 CI 配置、运行详情 / 日志、产物下载。
 *
 * - 运行跟踪在宿主（`cicd/tracker.rs`）：推送 / 手动运行后由宿主轮询并广播 `cicd_run_updated`，
 *   前端不再自己定时轮询；收到事件只重拉已缓存的提交状态与运行详情（见 `applyUpdate`）。
 * - 所有缓存按仓库根（`rootKey`）分区，属于当前账号作用域：作用域代号变了整体作废，
 *   迟到的结果直接丢弃；登出 / 切换账号时另由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import type {
  CicdCommitStatus,
  CicdLogExcerpt,
  CicdProject,
  CicdRun,
  CicdRunDetail,
  CicdRunOpKind,
  CicdRunUpdate,
  CicdWorkflow,
} from "../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { rootKey, type GitNotice } from "../git-actions/gitActionsNotice";
import { cicdErrorNotice, commitKey, logKey, runKey, without } from "./cicdLogic";

export interface CicdDownload {
  receivedBytes: number;
  totalBytes: number | null;
  /** 完成后的本地目录。 */
  path: string | null;
  done: boolean;
  error: GitNotice | null;
}

export interface CicdRecentRuns {
  branch: string | null;
  runs: CicdRun[];
}

export interface CicdRunDialog {
  root: string;
  workflow: CicdWorkflow;
  branch: string | null;
}

interface CicdState {
  scopeGeneration: number;
  /** rootKey → 对齐结果；读取失败时为错误提示。 */
  projects: Record<string, CicdProject>;
  projectErrors: Record<string, GitNotice>;
  /** `rootKey|commit` → 该提交的运行与汇总状态。 */
  commits: Record<string, CicdCommitStatus>;
  workflows: Record<string, CicdWorkflow[]>;
  workflowErrors: Record<string, GitNotice>;
  /** rootKey → 最近的运行（CI/CD 页面）；记下分支过滤，宿主推送变化时按同一过滤重拉。 */
  recent: Record<string, CicdRecentRuns>;
  recentErrors: Record<string, GitNotice>;
  /** `rootKey|runId` → 运行详情。 */
  details: Record<string, CicdRunDetail>;
  detailErrors: Record<string, GitNotice>;
  /** `rootKey|runId|jobId` → 日志片段。 */
  logs: Record<string, CicdLogExcerpt>;
  logErrors: Record<string, GitNotice>;
  /** artifactId → 下载进度。 */
  downloads: Record<string, CicdDownload>;
  runDialog: CicdRunDialog | null;
  /** 运行详情页上的操作结果（取消 / 重跑等）。 */
  opNotice: GitNotice | null;

  loadProject: (root: string) => Promise<CicdProject | null>;
  setProject: (root: string, remote: string | null, accountKey: string | null) => Promise<void>;
  loadCommit: (root: string, commit: string) => Promise<void>;
  loadWorkflows: (root: string) => Promise<void>;
  pinWorkflow: (root: string, workflowId: string, pinned: boolean) => Promise<void>;
  /** 最近的运行；`branch=null` 为全部分支。 */
  loadRecent: (root: string, branch: string | null) => Promise<void>;
  loadDetail: (root: string, runId: string) => Promise<void>;
  loadLog: (root: string, runId: string, jobId: string) => Promise<void>;
  runOp: (
    root: string,
    runId: string,
    op: CicdRunOpKind,
    jobId?: string | null,
  ) => Promise<boolean>;
  download: (root: string, runId: string, artifactId: string) => Promise<string | null>;
  setDownloadProgress: (artifactId: string, patch: Partial<CicdDownload>) => void;
  /** 推送成功后登记跟踪；返回宿主是否接手（未对齐 CI 或失败时为 false）。 */
  trackPush: (root: string, branch: string, commit: string | null) => Promise<boolean>;
  /** 宿主广播的运行变化：重拉已缓存的提交状态与该运行的详情。 */
  applyUpdate: (update: CicdRunUpdate) => void;
  openRunDialog: (dialog: CicdRunDialog) => void;
  closeRunDialog: () => void;
}

const EMPTY_CACHE = {
  projects: {},
  projectErrors: {},
  commits: {},
  workflows: {},
  workflowErrors: {},
  recent: {},
  recentErrors: {},
  details: {},
  detailErrors: {},
  logs: {},
  logErrors: {},
  downloads: {},
  runDialog: null,
  opNotice: null,
} satisfies Partial<CicdState>;

const DOWNLOAD_START: CicdDownload = {
  receivedBytes: 0,
  totalBytes: null,
  path: null,
  done: false,
  error: null,
};

/** rootKey → 界面传入的原始根路径（缓存键是比较键，重拉要用原始路径）。 */
const originalRoots = new Map<string, string>();

export const useCicdStore = create<CicdState>((set, get) => {
  /** 账号作用域变了就丢掉旧缓存；返回当前代号。 */
  function syncScope(): number {
    const generation = currentAccountScopeGeneration();
    if (get().scopeGeneration !== generation) set({ ...EMPTY_CACHE, scopeGeneration: generation });
    return generation;
  }

  /** 事件里的仓库根对应的已缓存项目根（按调用根或宿主解析出的仓库根匹配）。 */
  function knownRoots(repoRoot: string): string[] {
    const key = rootKey(repoRoot);
    return Object.entries(get().projects)
      .filter(([root, project]) => root === key || rootKey(project.repoRoot) === key)
      .map(([root]) => root);
  }

  return {
    scopeGeneration: currentAccountScopeGeneration(),
    ...EMPTY_CACHE,

    loadProject: async (root) => {
      const generation = syncScope();
      const key = rootKey(root);
      originalRoots.set(key, root);
      try {
        const project = await invokeCmd(CMD.CICD_PROJECT, { rootPath: root });
        if (!isCurrentAccountScopeGeneration(generation)) return null;
        set((s) => ({
          projects: { ...s.projects, [key]: project },
          projectErrors: without(s.projectErrors, key),
        }));
        return project;
      } catch (error) {
        logger.warn(`[cicd] 读取项目对齐失败 (${root}):`, error);
        if (isCurrentAccountScopeGeneration(generation)) {
          set((s) => ({ projectErrors: { ...s.projectErrors, [key]: cicdErrorNotice(error) } }));
        }
        return null;
      }
    },

    setProject: async (root, remote, accountKey) => {
      const generation = syncScope();
      const key = rootKey(root);
      try {
        const project = await invokeCmd(CMD.CICD_PROJECT_SET, {
          rootPath: root,
          remote,
          accountKey,
          scopeToken: requireAccountScopeToken(),
        });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({
          projects: { ...s.projects, [key]: project },
          projectErrors: without(s.projectErrors, key),
          workflows: without(s.workflows, key),
        }));
      } catch (error) {
        set((s) => ({ projectErrors: { ...s.projectErrors, [key]: cicdErrorNotice(error) } }));
      }
    },

    loadCommit: async (root, commit) => {
      const generation = syncScope();
      try {
        const status = await invokeCmd(CMD.CICD_COMMIT_RUNS, { rootPath: root, commit });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ commits: { ...s.commits, [commitKey(root, commit)]: status } }));
      } catch (error) {
        logger.warn(`[cicd] 查提交运行失败 (${root} ${commit}):`, error);
      }
    },

    loadWorkflows: async (root) => {
      const generation = syncScope();
      const key = rootKey(root);
      try {
        const list = await invokeCmd(CMD.CICD_WORKFLOWS, { rootPath: root });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({
          workflows: { ...s.workflows, [key]: list },
          workflowErrors: without(s.workflowErrors, key),
        }));
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ workflowErrors: { ...s.workflowErrors, [key]: cicdErrorNotice(error) } }));
      }
    },

    pinWorkflow: async (root, workflowId, pinned) => {
      const alias = get().workflows[rootKey(root)]?.find((w) => w.id === workflowId)?.alias ?? null;
      try {
        await invokeCmd(CMD.CICD_WORKFLOW_PIN, {
          rootPath: root,
          workflowId,
          pinned,
          alias,
          scopeToken: requireAccountScopeToken(),
        });
        await get().loadWorkflows(root);
      } catch (error) {
        set((s) => ({
          workflowErrors: { ...s.workflowErrors, [rootKey(root)]: cicdErrorNotice(error) },
        }));
      }
    },

    loadRecent: async (root, branch) => {
      const generation = syncScope();
      const key = rootKey(root);
      originalRoots.set(key, root);
      try {
        const runs = await invokeCmd(CMD.CICD_RECENT_RUNS, { rootPath: root, branch });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({
          recent: { ...s.recent, [key]: { branch, runs } },
          recentErrors: without(s.recentErrors, key),
        }));
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ recentErrors: { ...s.recentErrors, [key]: cicdErrorNotice(error) } }));
      }
    },

    loadDetail: async (root, runId) => {
      const generation = syncScope();
      const key = runKey(root, runId);
      try {
        const detail = await invokeCmd(CMD.CICD_RUN_DETAIL, { rootPath: root, runId });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({
          details: { ...s.details, [key]: detail },
          detailErrors: without(s.detailErrors, key),
        }));
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ detailErrors: { ...s.detailErrors, [key]: cicdErrorNotice(error) } }));
      }
    },

    loadLog: async (root, runId, jobId) => {
      const generation = syncScope();
      const key = logKey(root, runId, jobId);
      try {
        const excerpt = await invokeCmd(CMD.CICD_LOG_EXCERPT, { rootPath: root, runId, jobId });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ logs: { ...s.logs, [key]: excerpt }, logErrors: without(s.logErrors, key) }));
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ logErrors: { ...s.logErrors, [key]: cicdErrorNotice(error) } }));
      }
    },

    runOp: async (root, runId, op, jobId = null) => {
      set({ opNotice: null });
      try {
        await invokeCmd(CMD.CICD_RUN_OP, { rootPath: root, runId, op, jobId });
        await get().loadDetail(root, runId);
        return true;
      } catch (error) {
        set({ opNotice: cicdErrorNotice(error) });
        return false;
      }
    },

    download: async (root, runId, artifactId) => {
      get().setDownloadProgress(artifactId, DOWNLOAD_START);
      try {
        const path = await invokeCmd(CMD.CICD_ARTIFACT_DOWNLOAD, {
          rootPath: root,
          runId,
          artifactId,
        });
        get().setDownloadProgress(artifactId, { path, done: true });
        return path;
      } catch (error) {
        get().setDownloadProgress(artifactId, { done: true, error: cicdErrorNotice(error) });
        return null;
      }
    },

    setDownloadProgress: (artifactId, patch) =>
      set((s) => {
        const prev = s.downloads[artifactId] ?? DOWNLOAD_START;
        return { downloads: { ...s.downloads, [artifactId]: { ...prev, ...patch } } };
      }),

    trackPush: async (root, branch, commit) => {
      if (!commit) return false;
      syncScope();
      try {
        const tracked = await invokeCmd(CMD.CICD_TRACK_PUSH, { rootPath: root, branch, commit });
        if (tracked) void get().loadCommit(root, commit);
        return tracked;
      } catch (error) {
        logger.warn(`[cicd] 登记推送跟踪失败 (${root} ${branch}):`, error);
        return false;
      }
    },

    applyUpdate: (update) => {
      syncScope();
      const roots = knownRoots(update.repoRoot);
      if (roots.length === 0) roots.push(rootKey(update.repoRoot));
      const state = get();
      for (const root of roots) {
        // 用界面当初传入的根重拉，缓存键才与界面读取的一致。
        const original = originalRoots.get(root) ?? update.repoRoot;
        if (commitKey(root, update.commit) in state.commits) {
          void get().loadCommit(original, update.commit);
        }
        const runId = update.run?.id;
        if (runId && state.details[runKey(root, runId)]) void get().loadDetail(original, runId);
        const recent = state.recent[root];
        if (recent) void get().loadRecent(original, recent.branch);
      }
    },

    openRunDialog: (dialog) => set({ runDialog: dialog }),
    closeRunDialog: () => set({ runDialog: null }),
  };
});
