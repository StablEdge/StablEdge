/**
 * 代码托管平台联动（§4.10）：已连接账号、当前分支的合并请求、当前提交的 CI 汇总。
 *
 * - 只有远端主机有已连接账号时才查平台，避免没连账号的仓库反复收到 `FORGE_ACCOUNT_REQUIRED`。
 * - CI 只在推送成功后按固定间隔查询，到出结果或到时长上限为止；窗口获得焦点时由状态栏再查一次。
 *   不做长期后台轮询。
 * - 令牌只在添加时交给宿主写入 Keyring，前端不保存、不回显，之后只拿到账号名和掩码。
 * - 账号、合并请求、CI 缓存都属于当前账号作用域：作用域代号变了就整体作废，
 *   请求返回时代号已变的结果直接丢弃；登出 / 切换账号时另由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import type {
  ForgeAccountInfo,
  ForgeCiStatus,
  ForgeMergeRequest,
  ForgePlatform,
  GitRemoteInfo,
} from "../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../platform/accountScope";
import { CMD } from "../../platform/commands";
import { invokeCmd } from "../../platform/invoke";
import { logger } from "../../platform/log";
import { openExternal } from "../../platform/shell";
import { useGitStore } from "../../stores/gitStore";
import { errorNotice, type GitNotice, rootKey } from "./gitActionsNotice";

/** 推送后查询 CI 的间隔与时长上限。 */
export const CI_POLL_INTERVAL_MS = 15_000;
export const CI_POLL_MAX_MS = 10 * 60_000;
/** 推送后平台可能还没建出运行：这段时间内「没有 CI」也继续等，过了就停。 */
export const CI_NONE_GRACE_MS = 60_000;

/** 宿主返回的账号列表不是数组（契约被破坏）：按读取失败处理，不当作「没有账号」。 */
export const FORGE_ACCOUNTS_NOT_ARRAY = "forge accounts list returned a non-array";

/** 有 API 能力的平台（首批）：其余平台只在网页中打开。 */
const API_PLATFORMS: ReadonlySet<string> = new Set<ForgePlatform>(["github", "gitlab", "gitee"]);

export interface MrDialog {
  root: string;
  source: string;
}

interface ForgeState {
  /** 缓存所属的账号作用域代号。 */
  scopeGeneration: number;
  accounts: ForgeAccountInfo[];
  accountsLoaded: boolean;
  /** 读取账号列表失败：设置页据此显示失败与重试，而不是「没有账号」。 */
  accountsError: GitNotice | null;
  /** `rootKey|branch` → 合并请求；null 表示查过、没有打开的合并请求。 */
  mrByBranch: Record<string, ForgeMergeRequest | null>;
  /** `rootKey|commit` → CI 汇总。 */
  ciByCommit: Record<string, ForgeCiStatus>;
  mrDialog: MrDialog | null;
  mrBusy: boolean;
  mrError: GitNotice | null;

  loadAccounts: () => Promise<void>;
  addAccount: (input: {
    platform: ForgePlatform;
    host: string;
    token: string;
    allowInsecureHttp: boolean;
  }) => Promise<GitNotice | null>;
  removeAccount: (key: string) => Promise<GitNotice | null>;
  findMergeRequest: (root: string, branch: string) => Promise<void>;
  loadCi: (root: string, commit: string) => Promise<ForgeCiStatus | null>;
  /** 推送成功后：查合并请求，并开始限时轮询 CI。 */
  afterPush: (root: string, branch: string, commit: string | null) => Promise<void>;
  openMrDialog: (root: string, source: string) => void;
  closeMrDialog: () => void;
  createMergeRequest: (input: {
    root: string;
    source: string;
    target: string;
    title: string;
    body: string;
    draft: boolean;
  }) => Promise<boolean>;
}

export function mrKey(root: string, branch: string): string {
  return `${rootKey(root)}|${branch}`;
}

export function ciKey(root: string, commit: string): string {
  return `${rootKey(root)}|${commit}`;
}

/** 仓库的某个远端主机是否有已连接账号（主机比较忽略大小写）。 */
export function hasAccountFor(
  accounts: readonly ForgeAccountInfo[],
  remotes: readonly GitRemoteInfo[],
): boolean {
  return remotes.some(
    (remote) =>
      API_PLATFORMS.has(remote.provider) &&
      !!remote.host &&
      accounts.some((account) => account.host.toLowerCase() === remote.host?.toLowerCase()),
  );
}

function notArrayNotice(): GitNotice {
  return errorNotice(new Error(FORGE_ACCOUNTS_NOT_ARRAY));
}

const pollTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** 每个仓库当前有效的轮询世代：停止或重新开始轮询都会加一，迟到的一轮据此自行结束。 */
const pollGeneration = new Map<string, number>();

function stopPolling(root: string): number {
  const key = rootKey(root);
  const timer = pollTimers.get(key);
  if (timer) clearTimeout(timer);
  pollTimers.delete(key);
  const generation = (pollGeneration.get(key) ?? 0) + 1;
  pollGeneration.set(key, generation);
  return generation;
}

const EMPTY_CACHE = {
  accounts: [],
  accountsLoaded: false,
  accountsError: null,
  mrByBranch: {},
  ciByCommit: {},
  mrDialog: null,
  mrError: null,
} satisfies Partial<ForgeState>;

export const useForgeStore = create<ForgeState>((set, get) => {
  /** 账号作用域变了就丢掉旧缓存并停掉轮询；返回当前代号。 */
  function syncScope(): number {
    const generation = currentAccountScopeGeneration();
    if (get().scopeGeneration !== generation) {
      stopAllCiPolling();
      set({ ...EMPTY_CACHE, scopeGeneration: generation });
    }
    return generation;
  }

  return {
    scopeGeneration: currentAccountScopeGeneration(),
    ...EMPTY_CACHE,
    mrBusy: false,

    loadAccounts: async () => {
      const generation = syncScope();
      try {
        const accounts: unknown = await invokeCmd(CMD.FORGE_ACCOUNTS_LIST, {});
        if (!isCurrentAccountScopeGeneration(generation)) return;
        if (!Array.isArray(accounts)) {
          logger.warn("[forge] 读取平台账号失败:", FORGE_ACCOUNTS_NOT_ARRAY);
          set({ accounts: [], accountsLoaded: true, accountsError: notArrayNotice() });
          return;
        }
        set({ accounts, accountsLoaded: true, accountsError: null });
      } catch (error) {
        logger.warn("[forge] 读取平台账号失败:", error);
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set({ accountsLoaded: true, accountsError: errorNotice(error) });
      }
    },

    addAccount: async ({ platform, host, token, allowInsecureHttp }) => {
      syncScope();
      try {
        const account = await invokeCmd(CMD.FORGE_ACCOUNT_ADD, {
          platform,
          host,
          token,
          allowInsecureHttp,
          scopeToken: requireAccountScopeToken(),
        });
        set((s) => ({ accounts: [...s.accounts.filter((a) => a.key !== account.key), account] }));
        return null;
      } catch (error) {
        return errorNotice(error);
      }
    },

    removeAccount: async (key) => {
      syncScope();
      try {
        const accounts: unknown = await invokeCmd(CMD.FORGE_ACCOUNT_REMOVE, {
          key,
          scopeToken: requireAccountScopeToken(),
        });
        if (!Array.isArray(accounts)) {
          logger.warn("[forge] 删除平台账号后的列表无效:", FORGE_ACCOUNTS_NOT_ARRAY);
          return notArrayNotice();
        }
        set({ accounts });
        return null;
      } catch (error) {
        return errorNotice(error);
      }
    },

    findMergeRequest: async (root, branch) => {
      const generation = syncScope();
      try {
        const found = await invokeCmd(CMD.FORGE_MERGE_REQUEST_FIND, { root, source: branch });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        set((s) => ({ mrByBranch: { ...s.mrByBranch, [mrKey(root, branch)]: found } }));
      } catch (error) {
        logger.warn(`[forge] 查合并请求失败 (${root} ${branch}):`, error);
      }
    },

    loadCi: async (root, commit) => {
      const generation = syncScope();
      try {
        const status = await invokeCmd(CMD.FORGE_CI_STATUS, { root, commit });
        if (!isCurrentAccountScopeGeneration(generation)) return null;
        set((s) => ({ ciByCommit: { ...s.ciByCommit, [ciKey(root, commit)]: status } }));
        return status;
      } catch (error) {
        logger.warn(`[forge] 查 CI 状态失败 (${root} ${commit}):`, error);
        return null;
      }
    },

    afterPush: async (root, branch, commit) => {
      syncScope();
      if (!get().accountsLoaded) await get().loadAccounts();
      const remotes = useGitStore.getState().snapshotForPath(root)?.remotes ?? [];
      if (!hasAccountFor(get().accounts, remotes)) return;
      void get().findMergeRequest(root, branch);
      const generation = stopPolling(root);
      if (!commit) return;
      const key = rootKey(root);
      const startedAt = Date.now();
      const tick = async () => {
        pollTimers.delete(key);
        const status = await get().loadCi(root, commit);
        // 等待期间轮询已被停止或重新开始：不再排下一轮。
        if (pollGeneration.get(key) !== generation) return;
        const elapsed = Date.now() - startedAt;
        const waiting =
          !!status &&
          status.supported &&
          (status.state === "pending" || (status.state === "none" && elapsed < CI_NONE_GRACE_MS));
        if (!waiting || elapsed >= CI_POLL_MAX_MS) return;
        pollTimers.set(
          key,
          setTimeout(() => void tick(), CI_POLL_INTERVAL_MS),
        );
      };
      await tick();
    },

    openMrDialog: (root, source) => set({ mrDialog: { root, source }, mrError: null }),
    closeMrDialog: () => set({ mrDialog: null, mrError: null }),

    createMergeRequest: async ({ root, source, target, title, body, draft }) => {
      if (get().mrBusy) return false;
      set({ mrBusy: true, mrError: null });
      try {
        const created = await invokeCmd(CMD.FORGE_MERGE_REQUEST_CREATE, {
          root,
          source,
          target: target.trim() || null,
          title,
          body,
          draft,
        });
        set((s) => ({
          mrByBranch: { ...s.mrByBranch, [mrKey(root, source)]: created },
          mrDialog: null,
        }));
        openUrl(created.url);
        return true;
      } catch (error) {
        set({ mrError: errorNotice(error) });
        return false;
      } finally {
        set({ mrBusy: false });
      }
    },
  };
});

/** 在系统浏览器里打开平台页面；失败只记日志（没有更好的兜底）。 */
export function openUrl(url: string): void {
  openExternal(url).catch((error: unknown) => logger.warn("[forge] 打开平台页面失败:", error));
}

/** 停掉全部 CI 轮询（账号作用域变化、登出、测试清理）；迟到的一轮也不会再排新计时器。 */
export function stopAllCiPolling(): void {
  for (const timer of pollTimers.values()) clearTimeout(timer);
  pollTimers.clear();
  for (const [key, generation] of pollGeneration) pollGeneration.set(key, generation + 1);
}
