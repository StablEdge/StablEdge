/**
 * 待接入（外部任务准入）前端状态：列表、当前选中、回执、准入设置。
 *
 * 真相在宿主 `issues.db`；宿主写完广播 `ISSUE_INTAKE_CHANGED`，由 `useIssueHostEvents`
 * 重读。账号作用域代号变了，迟到的结果直接丢弃；登出时由 `resetUserStores` 重置。
 * 凭据只进不出：这里拿不到任何令牌，只知道「是否已填写」。
 *
 * Q332：详情里「提醒此人 / 不再提醒」走 `setNotifyWatch`；refresh 时把新出现的待处理单交给提醒
 * （见 `intakeNotify.ts`，0.4.6 起不只外部单）。
 */
import { create } from "zustand";
import type {
  IntakeAcceptInput,
  IntakeConnectionCheck,
  IntakeItem,
  IntakeListing,
  IntakeSettings,
  IntakeSettingsView,
  IntakeSource,
  SideEffectReceipt,
} from "../../../generated/commands";
import {
  currentAccountScopeGeneration,
  isCurrentAccountScopeGeneration,
  requireAccountScopeToken,
} from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { isAutoAccepted } from "../pending/autoAccepted";
import { INTAKE_DEFAULT_PENDING_ONLY } from "./constants";
import {
  emitFreshPending,
  freshAutoAccepted,
  freshPendingItems,
  notifyAutoAccepted,
  pendingIds,
} from "./intakeNotify";

interface SeenPending {
  generation: number;
  ids: Set<string>;
}

interface IntakeState {
  listing: IntakeListing | null;
  pendingOnly: boolean;
  /**
   * 「只看待处理」时被藏起来的条数（已接入 / 已拒绝）；`null` = 不知道（还没读到或多查失败），
   * 这时组头不显示「显示全部」。
   */
  hiddenCount: number | null;
  /**
   * 命中待接入规则、宿主已自动建成任务的单，不管「只看待处理」开没开都留着：待办页的「已自动接收」
   * 子段用。和 `hiddenCount` 同一次读取里算出来，不另发命令；多查失败时保留上一次的。
   */
  autoAccepted: IntakeItem[];
  selectedId: string | null;
  /** 选中那条的回执（按 effectId 缓存）。 */
  receipts: Record<string, SideEffectReceipt[]>;
  loadError: unknown;
  view: IntakeSettingsView | null;
  checks: Partial<Record<IntakeSource, IntakeConnectionCheck>>;
  /** 上次见过的待处理 id（Q332 新单通知用，按账号作用域代号）；null = 还没读到过。 */
  seenPending: SeenPending | null;
  /** 上次见过的自动接收的单（「已自动接收」通知用）；null = 还没读到过。 */
  seenAuto: SeenPending | null;

  refresh: () => Promise<void>;
  setPendingOnly: (pendingOnly: boolean) => Promise<void>;
  select: (id: string | null) => void;
  accept: (id: string, input: IntakeAcceptInput) => Promise<IntakeItem>;
  reject: (id: string, reason: string) => Promise<IntakeItem>;
  retryReply: (effectId: string) => Promise<void>;
  /** 研判失败后「重新研判」；宿主拒绝时（不是待处理且研判失败）抛 `CommandError`。 */
  retryJudge: (id: string) => Promise<IntakeItem>;
  /** Q332：把这条单的发起人加进 / 移出提醒名单（数字 id 由宿主从记录里取）。 */
  setNotifyWatch: (id: string, watch: boolean) => Promise<IntakeItem>;
  loadReceipts: (effectId: string) => Promise<void>;
  pollNow: () => Promise<void>;
  loadSettings: () => Promise<void>;
  saveSettings: (settings: IntakeSettings) => Promise<void>;
  check: (source: IntakeSource) => Promise<IntakeConnectionCheck>;
}

const INITIAL = {
  listing: null as IntakeListing | null,
  pendingOnly: INTAKE_DEFAULT_PENDING_ONLY,
  hiddenCount: null as number | null,
  autoAccepted: [] as IntakeItem[],
  selectedId: null as string | null,
  receipts: {} as Record<string, SideEffectReceipt[]>,
  loadError: null as unknown,
  view: null as IntakeSettingsView | null,
  checks: {} as Partial<Record<IntakeSource, IntakeConnectionCheck>>,
  seenPending: null as SeenPending | null,
  seenAuto: null as SeenPending | null,
};

const GITHUB_SOURCE: IntakeSource = "github";

/** 只把宿主新记下的 GitHub login 合进当前 `view`，其余设置保持原样。 */
function withLogin(view: IntakeSettingsView, fresh: IntakeSettingsView): IntakeSettingsView {
  const login = fresh.settings.github.login;
  if (login === view.settings.github.login) return view;
  const github = { ...view.settings.github, login };
  return { ...view, settings: { ...view.settings, github } };
}

const notPendingCount = (listing: IntakeListing) =>
  listing.items.filter((item) => item.state !== "pending").length;

/** 含已处理的那份列表里能看出来的两样：藏起来的条数、自动接收的单。 */
const fullListingFacts = (listing: IntakeListing) => ({
  hiddenCount: notPendingCount(listing),
  autoAccepted: listing.items.filter(isAutoAccepted),
});

export const useIntakeStore = create<IntakeState>()((set, get) => {
  /** 对新自动接收的单弹一条后台通知并记下 id；换了账号或第一次读到时只记不弹。 */
  const notifyAuto = (generation: number) => {
    try {
      const prev = get().seenAuto;
      const seen = prev?.generation === generation ? prev.ids : null;
      const items = get().autoAccepted;
      notifyAutoAccepted(freshAutoAccepted(seen, items, Date.now()));
      set({ seenAuto: { generation, ids: new Set(items.map((item) => item.id)) } });
    } catch (error) {
      logger.warn("[issues] intake auto-accepted notify failed", error);
    }
  };

  /**
   * 「只看待处理」时补查一次全部，算出被藏起来的条数。与主列表在同一次 refresh 里串行：主列表
   * 先落地，这一步失败只把条数记成未知，不影响主列表。
   */
  const refreshHidden = async (generation: number) => {
    try {
      const all = await invokeCmd(CMD.ISSUE_INTAKE_LIST, { pendingOnly: false });
      if (!isCurrentAccountScopeGeneration(generation) || !get().pendingOnly) return;
      set(fullListingFacts(all));
      notifyAuto(generation);
    } catch (error) {
      if (!isCurrentAccountScopeGeneration(generation)) return;
      logger.warn("[issues] intake hidden count failed", error);
      set({ hiddenCount: null });
    }
  };

  /** 写命令返回新的一条：先就地替换，再重读（事件也会触发，重读是幂等的）。 */
  const applyItem = async (item: IntakeItem) => {
    set((state) =>
      state.listing
        ? {
            listing: {
              ...state.listing,
              items: state.listing.items.map((row) => (row.id === item.id ? item : row)),
            },
          }
        : {},
    );
    await get().refresh();
  };

  /** 正在重试的回复（拒绝通知或接单回执）。 */
  const retryingReplies = new Set<string>();

  /** 提醒新单并记下这次的待处理 id；换了账号或第一次读到时只记不提醒。 */
  const notifyFresh = (generation: number, listing: IntakeListing | null | undefined) => {
    if (!Array.isArray(listing?.items)) return;
    try {
      const prev = get().seenPending;
      const seen = prev?.generation === generation ? prev.ids : null;
      emitFreshPending(freshPendingItems(seen, listing));
      set({ seenPending: { generation, ids: pendingIds(listing) } });
    } catch (error) {
      // 通知只是附带的，出错不影响列表。
      logger.warn("[issues] intake notify failed", error);
    }
  };

  return {
    ...INITIAL,

    refresh: async () => {
      const generation = currentAccountScopeGeneration();
      const pendingOnly = get().pendingOnly;
      try {
        const listing = await invokeCmd(CMD.ISSUE_INTAKE_LIST, { pendingOnly });
        if (!isCurrentAccountScopeGeneration(generation)) return;
        // 列的是全部时什么都没藏，条数和自动接收的单直接从这次结果里算，不必再查。
        set({ listing, loadError: null, ...(pendingOnly ? {} : fullListingFacts(listing)) });
        notifyFresh(generation, listing);
        if (!pendingOnly) notifyAuto(generation);
      } catch (error) {
        if (!isCurrentAccountScopeGeneration(generation)) return;
        logger.warn("[issues] intake refresh failed", error);
        set({ loadError: error });
        return;
      }
      if (pendingOnly) await refreshHidden(generation);
    },

    setPendingOnly: async (pendingOnly) => {
      set({ pendingOnly });
      await get().refresh();
    },

    select: (id) => set({ selectedId: id }),

    accept: async (id, input) => {
      const scopeToken = requireAccountScopeToken();
      const item = await invokeCmd(CMD.ISSUE_INTAKE_ACCEPT, { id, input, scopeToken });
      await applyItem(item);
      return item;
    },

    reject: async (id, reason) => {
      const scopeToken = requireAccountScopeToken();
      const item = await invokeCmd(CMD.ISSUE_INTAKE_REJECT, { id, reason, scopeToken });
      await applyItem(item);
      return item;
    },

    retryReply: async (effectId) => {
      // 同一条正在重试时再点不再发命令（宿主也只认 failed，这里免得连点冒出一条状态错误）。
      if (retryingReplies.has(effectId)) return;
      retryingReplies.add(effectId);
      try {
        const scopeToken = requireAccountScopeToken();
        await applyItem(await invokeCmd(CMD.ISSUE_INTAKE_REPLY_RETRY, { effectId, scopeToken }));
        await get().loadReceipts(effectId);
      } finally {
        retryingReplies.delete(effectId);
      }
    },

    retryJudge: async (id) => {
      const scopeToken = requireAccountScopeToken();
      const item = await invokeCmd(CMD.ISSUE_INTAKE_JUDGE_RETRY, { id, scopeToken });
      await applyItem(item);
      return item;
    },

    setNotifyWatch: async (id, watch) => {
      const scopeToken = requireAccountScopeToken();
      const item = await invokeCmd(CMD.ISSUE_INTAKE_NOTIFY_WATCH_SET, {
        intakeId: id,
        watch,
        scopeToken,
      });
      await applyItem(item);
      return item;
    },

    loadReceipts: async (effectId) => {
      const generation = currentAccountScopeGeneration();
      const receipts = await invokeCmd(CMD.ISSUE_INTAKE_RECEIPTS, { effectId });
      if (!isCurrentAccountScopeGeneration(generation)) return;
      set((state) => ({ receipts: { ...state.receipts, [effectId]: receipts } }));
    },

    pollNow: async () => {
      await invokeCmd(CMD.ISSUE_INTAKE_POLL_NOW);
    },

    loadSettings: async () => {
      const generation = currentAccountScopeGeneration();
      const view = await invokeCmd(CMD.ISSUE_INTAKE_SETTINGS_GET);
      if (isCurrentAccountScopeGeneration(generation)) set({ view });
    },

    saveSettings: async (settings) => {
      const scopeToken = requireAccountScopeToken();
      const view = await invokeCmd(CMD.ISSUE_INTAKE_SETTINGS_SAVE, { settings, scopeToken });
      set({ view });
    },

    check: async (source) => {
      const generation = currentAccountScopeGeneration();
      const scopeToken = requireAccountScopeToken();
      const result = await invokeCmd(CMD.ISSUE_INTAKE_CHECK, { source, scopeToken });
      if (!isCurrentAccountScopeGeneration(generation)) return result;
      set((state) => ({ checks: { ...state.checks, [source]: result } }));
      // GitHub 校验通过时宿主会记下 login：重读后只合并 login（Q300），不整体替换 `view`，
      // 免得表单里没保存的修改被已保存的设置盖掉。
      if (result.ok && source === GITHUB_SOURCE) {
        const fresh = await invokeCmd(CMD.ISSUE_INTAKE_SETTINGS_GET);
        if (!isCurrentAccountScopeGeneration(generation)) return result;
        set((state) => ({ view: state.view ? withLogin(state.view, fresh) : fresh }));
      }
      return result;
    },
  };
});
