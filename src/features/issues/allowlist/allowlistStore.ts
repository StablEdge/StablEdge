/**
 * 派发白名单的前端缓存：设置页的名单与任务详情「运行命令」下拉里的「加入白名单」共用。
 *
 * - 真相在宿主（同步域 `dispatch_prefs`）。加入、续期、移出都由宿主在线执行并返回写后的名单，这里直接采用，
 *   不自己推算；写操作不进离线队列，连不上后端就失败，把错误交给界面；
 * - 用到时才读：没有人读过名单，收到域更新也不读；读过（或读失败过）之后，域更新就重读；
 * - 读名单的请求发出之后又写成功了，那次读到的是写之前的名单，作废；
 * - 同一时间只写一条；账号作用域代号变了，迟到的结果直接丢弃；登出时由 `resetUserStores` 重置。
 */
import { create } from "zustand";
import type { DispatchAllowlistView } from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
  type AccountScopeToken,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { normalizeUserUuid } from "./allowlistLogic";
import { subscribeDispatchPrefsChanges } from "./dispatchPrefsEvents";

interface DispatchAllowlistState {
  /** 宿主最近一次返回的名单；还没读到为 null。 */
  view: DispatchAllowlistView | null;
  loading: boolean;
  /** 最近一次读名单的错误；没有为 null。 */
  loadError: unknown;
  /** 正在加入、续期或移出的同事（归一后的标识）；没有为 null。 */
  pendingUserUuid: string | null;
  /** 最近一次写操作的错误；没有为 null。 */
  actionError: unknown;
  refresh: () => Promise<void>;
  /** 加入或续期：`expiresAt` 为到期时刻（毫秒），`null` 表示不限期。成功返回 true。 */
  save: (userUuid: string, expiresAt: number | null) => Promise<boolean>;
  /** 移出；对方本来就不在名单也算成功。成功返回 true。 */
  remove: (userUuid: string) => Promise<boolean>;
  clearActionError: () => void;
}

const INITIAL = {
  view: null as DispatchAllowlistView | null,
  loading: false,
  loadError: null as unknown,
  pendingUserUuid: null as string | null,
  actionError: null as unknown,
};

/** 请求序号：读名单只在它之后没有别的读、也没有写成功时才采用结果。 */
let latest = 0;

export const useDispatchAllowlistStore = create<DispatchAllowlistState>()((set, get) => {
  /** 有写操作在进行时不发请求，返回 false（界面在此期间应禁用按钮）。 */
  const write = async (
    userUuid: string,
    run: (scopeToken: AccountScopeToken) => Promise<DispatchAllowlistView>,
  ): Promise<boolean> => {
    if (get().pendingUserUuid !== null) return false;
    const generation = currentAccountScopeGeneration();
    set({ pendingUserUuid: normalizeUserUuid(userUuid), actionError: null });
    try {
      const view = await run(requireAccountScopeToken());
      if (isCurrentAccountScopeGeneration(generation)) {
        latest += 1;
        set({ view, loading: false, loadError: null, pendingUserUuid: null });
      }
      return true;
    } catch (error) {
      if (isCurrentAccountScopeGeneration(generation)) {
        set({ actionError: error, pendingUserUuid: null });
      }
      return false;
    }
  };

  return {
    ...INITIAL,
    refresh: async () => {
      const generation = currentAccountScopeGeneration();
      const mine = ++latest;
      const current = () => isCurrentAccountScopeGeneration(generation) && mine === latest;
      set({ loading: true });
      try {
        const view = await invokeCmd(CMD.DISPATCH_ALLOWLIST_LIST);
        if (current()) set({ view, loading: false, loadError: null });
      } catch (error) {
        if (!current()) return;
        logger.warn("[issues] dispatch allowlist unavailable", error);
        set({ loading: false, loadError: error });
      }
    },
    save: (userUuid, expiresAt) =>
      write(userUuid, (scopeToken) =>
        invokeCmd(CMD.DISPATCH_ALLOWLIST_SET, { userUuid, expiresAt, scopeToken }),
      ),
    remove: (userUuid) =>
      write(userUuid, (scopeToken) =>
        invokeCmd(CMD.DISPATCH_ALLOWLIST_REMOVE, { userUuid, scopeToken }),
      ),
    clearActionError: () => set({ actionError: null }),
  };
});

/**
 * 名单有变化时重读（别的设备改了、本机刚写完）。只在有人读过名单之后才读；`ready` 为 false
 * （未登录、退出途中）时不读。全局挂载在 `useIssueHostEvents`。返回取消订阅函数。
 */
export function subscribeAllowlistUpdates(ready: () => boolean): () => void {
  return subscribeDispatchPrefsChanges(() => {
    const state = useDispatchAllowlistStore.getState();
    const wanted = state.view !== null || state.loading || state.loadError !== null;
    if (wanted && ready()) void state.refresh();
  });
}
