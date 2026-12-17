import { create } from "zustand";
import { sidecarFetch } from "../platform/sidecar";
import {
  normalizeUntimedCategories,
  type CardTimeoutCategory,
} from "../entities/chat/cardTimeouts";

const ENDPOINT = "/api/v1/settings/general";
/** 卡片开关切换前读不到服务端设置时抛出，开关据此显示保存失败。 */
export const CARD_TIMEOUT_NOT_LOADED = "CARD_TIMEOUT_NOT_LOADED";

interface GeneralSnapshotSlice {
  untimed_card_categories?: unknown[];
}

interface CardTimeoutState {
  /** 当前设为不限时的卡片类别（保存途中是乐观值，开关显示用）。 */
  untimed: CardTimeoutCategory[];
  /** sidecar 回包确认过的不限时类别：只在 `syncFromSnapshot` 写，判卡片过期只认它。 */
  confirmedUntimed: CardTimeoutCategory[];
  /** 各类别被 sidecar 确认改成不限时的时刻（本次运行内）：那时还在等的卡已被撤掉截止时间。 */
  releasedAt: Partial<Record<CardTimeoutCategory, number[]>>;
  /** 已从 sidecar 读到设置；没读到时不判卡片过期（见 `approvalOverdue`）。 */
  loaded: boolean;
  saving: boolean;
  /** 首次需要时拉一次 sidecar 设置；失败按"全部限时"处理，下次再试。 */
  ensureLoaded: () => Promise<void>;
  /** 设置页拿到完整快照后同步过来，避免两处各存一份。 */
  syncFromSnapshot: (values: readonly unknown[] | undefined) => void;
  /** 整表替换；sidecar 会同时撤掉同类正在等待的卡片的倒计时。 */
  setUntimed: (next: readonly CardTimeoutCategory[]) => Promise<void>;
  toggle: (category: CardTimeoutCategory, untimed: boolean) => Promise<void>;
}

let loading: Promise<void> | null = null;

/**
 * 卡片限时设置的前端单一来源：设置页的穿梭框与卡片底部的"此类不限时"开关共用，
 * 任一处修改后另一处即时反映。持久化与生效都在 sidecar（`untimed_card_categories`）。
 */
export const useCardTimeoutStore = create<CardTimeoutState>((set, get) => ({
  untimed: [],
  confirmedUntimed: [],
  releasedAt: {},
  loaded: false,
  saving: false,
  ensureLoaded: () => {
    if (get().loaded) return Promise.resolve();
    loading ??= sidecarFetch<GeneralSnapshotSlice>(ENDPOINT)
      .then((snapshot) => get().syncFromSnapshot(snapshot.untimed_card_categories))
      .catch(() => undefined)
      .finally(() => {
        loading = null;
      });
    return loading;
  },
  syncFromSnapshot: (values) => {
    const next = normalizeUntimedCategories(values ?? []);
    const { confirmedUntimed, releasedAt } = get();
    const at = Date.now();
    const released = { ...releasedAt };
    for (const category of next) {
      if (!confirmedUntimed.includes(category)) {
        released[category] = [...(released[category] ?? []), at];
      }
    }
    set({ untimed: next, confirmedUntimed: next, releasedAt: released, loaded: true });
  },
  setUntimed: async (next) => {
    const previous = get().untimed;
    set({ untimed: normalizeUntimedCategories(next), saving: true });
    try {
      const snapshot = await sidecarFetch<GeneralSnapshotSlice>(ENDPOINT, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ untimed_card_categories: normalizeUntimedCategories(next) }),
      });
      get().syncFromSnapshot(snapshot.untimed_card_categories);
    } catch (error) {
      set({ untimed: previous });
      throw error;
    } finally {
      set({ saving: false });
    }
  },
  toggle: async (category, untimed) => {
    // 整表替换：缓存还是启动时的空表就写回去，会把已开的其他类别全部清掉。
    await get().ensureLoaded();
    if (!get().loaded) throw new Error(CARD_TIMEOUT_NOT_LOADED);
    const current = get().untimed.filter((item) => item !== category);
    return get().setUntimed(untimed ? [...current, category] : current);
  },
}));
